import type {
  CharacterBondStage,
  RomanceHeatLevel,
  UnlockedMemoryCardSnapshot,
  WorldChapterConfig,
  WorldCharacterConfig,
  WorldConfig,
  WorldSecretEntry,
} from '@/db/schema';
import {
  getActiveCastIdsForChapter,
  isRevealConditionMet,
} from './knowledge';
import {
  normalizeRomanceHeatLevel,
  resolveClosenessPercent,
  resolveIntimacyProgressionStage,
  type IntimacyStage,
} from './romance-heat';
import {
  extractSpokenCharacterIdsFromProse,
  flagsMatchCondition,
  matchesRuleConditions,
  resolveInitialPresentCharacterIds,
} from './state';
export { resolveInitialPresentCharacterIds };
import { resolveSpeakerAvatar } from '@/lib/studio-helpers';

/**
 * Pure, zero-coupling helpers for multi-route romance worlds.
 * Never hardcodes any story, character, setting, or stat names.
 */

export function getRomanceableCharacters(config: Pick<WorldConfig, 'characters'>): WorldCharacterConfig[] {
  return (config.characters || []).filter((c) => Boolean(c.romanceable));
}

export function isMultiRouteWorld(config: Pick<WorldConfig, 'characters'>): boolean {
  return getRomanceableCharacters(config).length >= 2;
}

export function getInitialCharacterBonds(config: Pick<WorldConfig, 'characters'>): Record<string, number> {
  const bonds: Record<string, number> = {};
  for (const ch of config.characters || []) {
    if (ch.romanceable || ch.bondConfig) {
      bonds[ch.id] = ch.bondConfig?.initial ?? 0;
    }
  }
  return bonds;
}

export function resolveActiveBondStage(
  char: Pick<WorldCharacterConfig, 'bondConfig'>,
  level: number
): CharacterBondStage | null {
  const stages = char.bondConfig?.stages;
  if (!stages || stages.length === 0) return null;
  const exact = stages.find((s) => s.level === level);
  if (exact) return exact;
  // Fall back to the highest stage whose level <= current level (or lowest stage)
  const sorted = [...stages].sort((a, b) => a.level - b.level);
  let best = sorted[0];
  for (const s of sorted) {
    if (s.level <= level) best = s;
  }
  return best;
}

function stageGateSatisfied(
  stage: CharacterBondStage | undefined,
  flags: Record<string, string | boolean>
): boolean {
  if (!stage) return true;
  if (stage.requireFlags && !flagsMatchCondition(flags, stage.requireFlags)) {
    return false;
  }
  if (stage.requireAnyFlags && stage.requireAnyFlags.length > 0) {
    const anyHit = stage.requireAnyFlags.some((key) => {
      const v = flags[key];
      return v !== undefined && v !== false && v !== '';
    });
    if (!anyHit) return false;
  }
  return true;
}

/**
 * Deterministic multi-route bond resolver enforcing anti-farming laws:
 * 1. Positive gain per character per turn is capped at `maxPositiveStepPerTurn` (default +1),
 *    and optionally per chapter at `maxPositiveStepPerChapter`.
 *    When `allowCrossPhaseIcebreaker` is true, characters still in the icebreaker tier (`bond < 2`)
 *    may gain +1 in the daytime phase and +1 in the nighttime phase of the same chapter (never twice
 *    in the same phase); once `bond >= 2`, strictly capped at `maxPositiveStepPerChapter`.
 * 2. Every positive step must satisfy the target stage's `requireFlags` / `requireAnyFlags` gate.
 * 3. Characters absent from `activeCastIds` (when provided) cannot receive positive bond increases.
 * 4. Clamps cleanly within `[bondConfig.min, bondConfig.max]` (negative drops are always allowed).
 */
export function applyCharacterBondDeltas(params: {
  characters: WorldCharacterConfig[];
  currentBonds: Record<string, number>;
  proposedDeltas: Record<string, number>;
  storyFlags: Record<string, string | boolean>;
  activeCastIds?: string[];
  chapterPositiveGains?: Record<string, number>;
  chapterBondPhases?: Record<string, 'day' | 'night' | 'both'>;
  currentTimePhase?: 'day' | 'night';
}): {
  nextBonds: Record<string, number>;
  appliedDeltas: Record<string, number>;
  blockedReasons: Record<string, string>;
  nextChapterPositiveGains: Record<string, number>;
  nextChapterBondPhases: Record<string, 'day' | 'night' | 'both'>;
} {
  const nextBonds: Record<string, number> = { ...params.currentBonds };
  const appliedDeltas: Record<string, number> = {};
  const blockedReasons: Record<string, string> = {};
  const nextChapterPositiveGains: Record<string, number> = { ...(params.chapterPositiveGains || {}) };
  const nextChapterBondPhases: Record<string, 'day' | 'night' | 'both'> = {
    ...(params.chapterBondPhases || {}),
  };
  const activeSet = Array.isArray(params.activeCastIds) ? new Set(params.activeCastIds) : null;

  for (const ch of params.characters) {
    if (!ch.romanceable && !ch.bondConfig) continue;
    const rawDelta = params.proposedDeltas[ch.id];
    if (typeof rawDelta !== 'number' || rawDelta === 0) continue;

    const min = ch.bondConfig?.min ?? 0;
    const max = ch.bondConfig?.max ?? 4;
    const maxPosStep = Math.max(1, ch.bondConfig?.maxPositiveStepPerTurn ?? 1);
    const maxChapterStep = ch.bondConfig?.maxPositiveStepPerChapter;
    const allowCrossPhase = Boolean(ch.bondConfig?.allowCrossPhaseIcebreaker);
    const cur =
      typeof params.currentBonds[ch.id] === 'number'
        ? params.currentBonds[ch.id]
        : ch.bondConfig?.initial ?? 0;

    if (rawDelta > 0) {
      // Law 3: Off-stage character cannot gain bond
      if (activeSet && !activeSet.has(ch.id)) {
        blockedReasons[ch.id] = 'not_present';
        continue;
      }

      // Optional per-chapter positive bond cap (with optional cross-phase day/night icebreaker when bond < 2)
      let remainingChapterAllowance = Number.POSITIVE_INFINITY;
      if (typeof maxChapterStep === 'number' && maxChapterStep >= 1) {
        const usedInChapter = Math.max(0, nextChapterPositiveGains[ch.id] ?? 0);
        const prevPhase = nextChapterBondPhases[ch.id];
        const canUseCrossPhaseIcebreaker = Boolean(
          allowCrossPhase &&
            cur < 2 &&
            params.currentTimePhase &&
            prevPhase &&
            prevPhase !== 'both' &&
            prevPhase !== params.currentTimePhase
        );
        if (usedInChapter < maxChapterStep) {
          remainingChapterAllowance = Math.max(0, maxChapterStep - usedInChapter);
        } else if (canUseCrossPhaseIcebreaker) {
          remainingChapterAllowance = 1;
        } else {
          blockedReasons[ch.id] = 'chapter_cap';
          continue;
        }
      }

      // Law 1: Cap single-turn positive step (and remaining chapter allowance)
      const cappedStep = Math.min(maxPosStep, remainingChapterAllowance, Math.floor(rawDelta));
      let candidate = cur;
      for (let step = 1; step <= cappedStep; step++) {
        const nextLevel = Math.min(max, candidate + 1);
        if (nextLevel === candidate) break;
        const targetStage = ch.bondConfig?.stages?.find((s) => s.level === nextLevel);
        // Law 2: Milestone flag gate must be met
        if (!stageGateSatisfied(targetStage, params.storyFlags)) {
          blockedReasons[ch.id] = `stage_${nextLevel}_flag_locked`;
          break;
        }
        candidate = nextLevel;
      }

      const clamped = Math.max(min, Math.min(max, candidate));
      nextBonds[ch.id] = clamped;
      const actual = clamped - cur;
      if (actual !== 0) {
        appliedDeltas[ch.id] = actual;
        if (actual > 0) {
          nextChapterPositiveGains[ch.id] = (nextChapterPositiveGains[ch.id] ?? 0) + actual;
          if (params.currentTimePhase) {
            const prevPhase = nextChapterBondPhases[ch.id];
            nextChapterBondPhases[ch.id] =
              prevPhase && prevPhase !== params.currentTimePhase
                ? 'both'
                : params.currentTimePhase;
          }
        }
      }
    } else {
      // Negative drops (betrayal, jealousy, boundary violation) apply immediately within [min, max]
      const clamped = Math.max(min, Math.min(max, cur + Math.trunc(rawDelta)));
      nextBonds[ch.id] = clamped;
      const actual = clamped - cur;
      if (actual !== 0) appliedDeltas[ch.id] = actual;
    }
  }

  return {
    nextBonds,
    appliedDeltas,
    blockedReasons,
    nextChapterPositiveGains,
    nextChapterBondPhases,
  };
}

/**
 * Resolves the next chapter index after `currentChapterIndex`, supporting:
 * - Sibling branching chapters sharing the same `chapter.number` with mutually exclusive `enterWhen`;
 * - Optional skippable side chapters whose `enterWhen` is not satisfied.
 * Returns `-1` when no subsequent chapter matches.
 */
export function resolveNextChapterIndex(params: {
  chapters: WorldChapterConfig[];
  currentChapterIndex: number;
  flags: Record<string, string | boolean>;
  stats: Record<string, number>;
  bonds?: Record<string, number>;
}): number {
  const { chapters, currentChapterIndex } = params;
  const current = chapters[currentChapterIndex];
  if (!current) return -1;

  for (let i = currentChapterIndex + 1; i < chapters.length; i++) {
    const candidate = chapters[i];
    // Skip sibling route chapters at the same chapter number
    if (candidate.number <= current.number) continue;
    if (!candidate.enterWhen) return i;
    const ok = matchesRuleConditions({
      flags: params.flags,
      stats: params.stats,
      bonds: params.bonds,
      whenFlags: candidate.enterWhen.whenFlags,
      forbidFlags: candidate.enterWhen.forbidFlags,
      requireStats: candidate.enterWhen.requireStats,
      requireBonds: candidate.enterWhen.requireBonds,
      flagCount: candidate.enterWhen.flagCount,
    });
    if (ok) return i;
  }

  return -1;
}

export interface ActiveRomanceContext {
  isMultiRoute: boolean;
  targetCharacter: WorldCharacterConfig | undefined;
  heatLevel: RomanceHeatLevel;
  closenessPercent: number;
  intimacyStage: IntimacyStage;
  multiRomanceablePresent: boolean;
  soloIntimateOnlyBlocked: boolean;
  boundaryCooldownActive: boolean;
  intimacyStyle?: string;
}

/**
 * Computes the active romance target, heat level, and intimacy progression stage.
 * - Single-lead stories behave 100% identically to legacy `resolveClosenessPercent` + `resolveIntimacyProgressionStage`.
 * - Multi-route stories compute heat & stage from the active target character's own bond & heatLevel,
 *   enforce `soloIntimateOnly` (clamping multi-heroine scenes to Stage 1), and honor per-character boundary cooldowns.
 */
export function resolveActiveRomanceContext(params: {
  config: WorldConfig;
  currentStats: Record<string, number>;
  characterBonds?: Record<string, number>;
  activeCastIds?: string[];
  stageCharacterId?: string;
  lockedRouteCharacterId?: string;
  characterBoundaryCooldown?: Record<string, number>;
  chapterNumber?: number;
  totalChapters?: number;
  turnCount: number;
  allowIntimateClimax?: boolean;
}): ActiveRomanceContext {
  const { config } = params;
  const romanceables = getRomanceableCharacters(config);
  const multiRoute = romanceables.length >= 2;
  const fallbackHeat = normalizeRomanceHeatLevel(config.setting?.heatLevel);

  if (!multiRoute) {
    const lead = config.characters[0];
    const heatLevel = normalizeRomanceHeatLevel(lead?.heatLevel ?? config.setting?.heatLevel);
    const closenessPercent = resolveClosenessPercent(config, params.currentStats);
    const cooldown = lead ? params.characterBoundaryCooldown?.[lead.id] ?? 0 : 0;
    const rawStage = resolveIntimacyProgressionStage({
      heatLevel,
      chapterNumber: params.chapterNumber,
      totalChapters: params.totalChapters,
      closenessPercent,
      turnCount: params.turnCount,
    });
    return {
      isMultiRoute: false,
      targetCharacter: lead,
      heatLevel,
      closenessPercent,
      intimacyStage:
        cooldown > 0
          ? 1
          : params.allowIntimateClimax === false && rawStage === 3
            ? 2
            : rawStage,
      multiRomanceablePresent: false,
      soloIntimateOnlyBlocked: false,
      boundaryCooldownActive: cooldown > 0,
      intimacyStyle: lead?.intimacyStyle,
    };
  }

  const activeSet = Array.isArray(params.activeCastIds) ? new Set(params.activeCastIds) : null;
  const presentRomanceables = activeSet
    ? romanceables.filter((c) => activeSet.has(c.id))
    : romanceables;
  const noRomanceablePresent = activeSet !== null && presentRomanceables.length === 0;
  const multiRomanceablePresent = presentRomanceables.length >= 2;
  const soloIntimateOnly = config.setting?.soloIntimateOnly ?? true;
  const soloIntimateOnlyBlocked = Boolean(soloIntimateOnly && multiRomanceablePresent);

  // Pick focus target: locked route (if present or solo) > sole present romanceable > stage character (if romanceable) > first present
  const lockedChar = params.lockedRouteCharacterId
    ? romanceables.find((c) => c.id === params.lockedRouteCharacterId)
    : undefined;
  const stageChar = params.stageCharacterId
    ? romanceables.find((c) => c.id === params.stageCharacterId)
    : undefined;

  const targetCharacter =
    (lockedChar && (!activeSet || activeSet.has(lockedChar.id)) ? lockedChar : undefined) ||
    (presentRomanceables.length === 1 ? presentRomanceables[0] : undefined) ||
    (stageChar && (!activeSet || activeSet.has(stageChar.id)) ? stageChar : undefined) ||
    presentRomanceables[0] ||
    lockedChar ||
    romanceables[0];

  const heatLevel = normalizeRomanceHeatLevel(targetCharacter?.heatLevel ?? fallbackHeat);

  // Normalize target character's discrete bond over [0..max] (floor negative tiers at 0%)
  let closenessPercent = 20;
  let discreteBondVal: number | undefined;
  if (targetCharacter) {
    const maxBond = targetCharacter.bondConfig?.max ?? 4;
    const val =
      params.characterBonds?.[targetCharacter.id] ?? targetCharacter.bondConfig?.initial ?? 0;
    if (targetCharacter.bondConfig) {
      discreteBondVal = val;
    }
    const positiveSpan = Math.max(1, maxBond);
    closenessPercent = Math.max(0, Math.min(100, Math.round((Math.max(0, val) / positiveSpan) * 100)));
  }

  const cooldown = targetCharacter
    ? params.characterBoundaryCooldown?.[targetCharacter.id] ?? 0
    : 0;
  const boundaryCooldownActive = cooldown > 0;

  // For multi-route characters with explicit discrete bond tiers (0=Stranger, 1=Familiar, 2+=Intimate),
  // map bond tier directly to intimacy stage so Bond 1 unlocks inner-room closeness (Stage 2) and
  // Bond 2+ unlocks consensual PG-16 Fade-to-Black (Stage 3) once solo & chapter-permitted.
  const rawStage: IntimacyStage =
    discreteBondVal !== undefined
      ? discreteBondVal >= 2
        ? 3
        : discreteBondVal >= 1
          ? 2
          : 1
      : resolveIntimacyProgressionStage({
          heatLevel,
          chapterNumber: params.chapterNumber,
          totalChapters: params.totalChapters,
          closenessPercent,
          turnCount: params.turnCount,
        });

  const cappedStage: IntimacyStage =
    params.allowIntimateClimax === false && rawStage === 3 ? 2 : rawStage;

  const intimacyStage: IntimacyStage =
    soloIntimateOnlyBlocked || boundaryCooldownActive || noRomanceablePresent ? 1 : cappedStage;

  return {
    isMultiRoute: true,
    targetCharacter,
    heatLevel,
    closenessPercent,
    intimacyStage,
    multiRomanceablePresent,
    soloIntimateOnlyBlocked,
    boundaryCooldownActive,
    intimacyStyle: targetCharacter?.intimacyStyle,
  };
}

/**
 * Updates per-character boundary-stop cooldowns: decrements existing cooldowns by 1,
 * and if `boundaryStopTriggered`, sets a 2-turn cooldown strictly for `targetCharacterId`.
 */
export function advanceBoundaryCooldowns(params: {
  previousCooldowns?: Record<string, number>;
  boundaryStopTriggered: boolean;
  targetCharacterId?: string;
  cooldownTurns?: number;
}): Record<string, number> {
  const next: Record<string, number> = {};
  for (const [charId, remaining] of Object.entries(params.previousCooldowns || {})) {
    if (remaining > 1) {
      next[charId] = remaining - 1;
    }
  }
  if (params.boundaryStopTriggered && params.targetCharacterId) {
    next[params.targetCharacterId] = Math.max(1, params.cooldownTurns ?? 2);
  }
  return next;
}

/**
 * Evaluates all secrets carrying a `memoryCard` and returns any newly unlocked cards
 * (either via `revealWhen` becoming satisfied or via explicit `explicitUnlockIds`).
 */
export function collectNewlyUnlockedMemoryCards(params: {
  secrets?: WorldSecretEntry[];
  alreadyUnlockedIds: string[];
  explicitUnlockIds?: string[];
  chapterNumber: number;
  flags: Record<string, string | boolean>;
  stats: Record<string, number>;
  bonds?: Record<string, number>;
  /** True when a consensual solo PG-16 Fade-to-Black climax resolved on this turn. */
  isFadeToBlack?: boolean;
  /** The sole romanceable character present during a Fade-to-Black turn. */
  soloRomanceCharacterId?: string;
}): UnlockedMemoryCardSnapshot[] {
  const secrets = params.secrets || [];
  if (secrets.length === 0) return [];
  const seen = new Set(params.alreadyUnlockedIds);
  const explicitSet = new Set(params.explicitUnlockIds || []);
  const unlocked: UnlockedMemoryCardSnapshot[] = [];
  let fadeTriggeredCount = 0;

  for (const secret of secrets) {
    if (!secret.memoryCard || seen.has(secret.id)) continue;
    const triggeredExplicitly = explicitSet.has(secret.id);
    const condMet =
      !secret.revealWhen ||
      isRevealConditionMet(secret.revealWhen, {
        chapterNumber: params.chapterNumber,
        flags: params.flags,
        stats: params.stats,
        bonds: params.bonds,
      });

    let shouldUnlock = false;
    if (secret.memoryCard.triggerOnIntimateFade) {
      const fadeMatchesCharacter = Boolean(
        params.isFadeToBlack &&
          params.soloRomanceCharacterId &&
          (secret.knownBy || []).includes(params.soloRomanceCharacterId) &&
          condMet &&
          fadeTriggeredCount === 0
      );
      shouldUnlock = triggeredExplicitly || fadeMatchesCharacter;
      if (fadeMatchesCharacter && !triggeredExplicitly) {
        fadeTriggeredCount += 1;
      }
    } else {
      const revealedByCondition = Boolean(secret.revealWhen) && condMet;
      shouldUnlock = triggeredExplicitly || revealedByCondition;
    }

    if (!shouldUnlock) continue;

    seen.add(secret.id);
    unlocked.push({
      secretId: secret.id,
      badgeLabel: secret.memoryCard.badgeLabel?.trim() || 'Memory Fragment',
      title: secret.memoryCard.title,
      tagline: secret.memoryCard.tagline,
      prose: secret.memoryCard.prose,
      ...(secret.memoryCard.cgR2Key ? { cgR2Key: secret.memoryCard.cgR2Key } : {}),
      characterIds: [...(secret.knownBy || [])],
    });
  }

  return unlocked;
}

/**
 * Resolves a character token (character.id, name, alias, or masked hiddenNameAlias)
 * to a canonical `character.id` in `characters`.
 */
export function resolveCharacterIdByToken(
  token: string,
  characters: WorldCharacterConfig[]
): string | undefined {
  const clean = token.trim();
  if (!clean) return undefined;
  const lower = clean.toLowerCase();

  const byId = characters.find((c) => c.id.toLowerCase() === lower);
  if (byId) return byId.id;

  const resolved = resolveSpeakerAvatar({ displaySpeaker: clean, characters });
  return resolved.matchedCharacter?.id;
}

/**
 * Resolves the pre-turn scene-level present character IDs for prompt construction,
 * `soloIntimateOnly`, and `revealScope: 'pair'` third-party boundaries.
 * Respects an explicit `[]` (player alone in scene), intersects with living chapter cast,
 * and falls back cleanly to `resolveInitialPresentCharacterIds` for legacy saves without `presentCharacterIds`.
 */
export function resolvePreTurnPresentCharacterIds(params: {
  config: WorldConfig;
  chapter?: WorldChapterConfig;
  flags: Record<string, string | boolean>;
  scenePresentCharacterIds?: string[];
  openingProse?: string;
}): string[] {
  const allowedCastIds = getActiveCastIdsForChapter(params.config, params.chapter, params.flags);
  const allowedSet = new Set(allowedCastIds);

  if (Array.isArray(params.scenePresentCharacterIds)) {
    return Array.from(
      new Set(params.scenePresentCharacterIds.filter((id) => allowedSet.has(id)))
    );
  }

  return resolveInitialPresentCharacterIds({
    config: params.config,
    chapter: params.chapter,
    flags: params.flags,
    openingProse: params.openingProse,
  });
}

/**
 * Computes the post-turn scene-level present character IDs strictly bounded to the chapter's
 * living cast pool (`castCharacterIds` minus dead characters):
 * - If the model explicitly reported `metaPresentCharacters` (including `[]` for alone),
 *   resolves each token (`id`, `name`, `alias`, `hiddenNameAlias`) within chapter cast and unions
 *   any cast member who actually spoke dialogue in the turn prose.
 * - If the model omitted `metaPresentCharacters` (`undefined`), carries forward `previousPresentIds`
 *   (unless `placeChanged` AND new cast members spoke at the new location, in which case prefer
 *   the new location's speakers) unioned with spoken characters, falling back to chapter cast only
 *   when no prior scene presence existed.
 */
export function resolveScenePresentCharacterIds(params: {
  config: WorldConfig;
  chapter?: WorldChapterConfig;
  flags: Record<string, string | boolean>;
  previousPresentIds?: string[];
  metaPresentCharacters?: string[];
  prose: string;
  primarySpeakerCharacterId?: string;
  placeChanged?: boolean;
}): string[] {
  const allowedCastIds = getActiveCastIdsForChapter(params.config, params.chapter, params.flags);
  const allowedSet = new Set(allowedCastIds);

  const spokenIds = extractSpokenCharacterIdsFromProse(
    params.prose,
    params.config.characters
  ).filter((id) => allowedSet.has(id));
  if (
    params.primarySpeakerCharacterId &&
    allowedSet.has(params.primarySpeakerCharacterId) &&
    !spokenIds.includes(params.primarySpeakerCharacterId)
  ) {
    spokenIds.push(params.primarySpeakerCharacterId);
  }

  if (params.metaPresentCharacters !== undefined) {
    const out = new Set<string>(spokenIds);
    for (const token of params.metaPresentCharacters) {
      const resolvedId = resolveCharacterIdByToken(token, params.config.characters);
      if (resolvedId && allowedSet.has(resolvedId)) {
        out.add(resolvedId);
      }
    }
    return Array.from(out);
  }

  const prevValid = Array.isArray(params.previousPresentIds)
    ? params.previousPresentIds.filter((id) => allowedSet.has(id))
    : undefined;

  if (params.placeChanged && spokenIds.length > 0) {
    return Array.from(new Set(spokenIds));
  }

  if (prevValid !== undefined) {
    return Array.from(new Set([...prevValid, ...spokenIds]));
  }

  return spokenIds.length > 0 ? Array.from(new Set(spokenIds)) : allowedCastIds;
}
