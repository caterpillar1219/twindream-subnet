import type {
  SecretRevealCondition,
  SuggestedReplyItem,
  WorldChapterConfig,
  WorldCharacterConfig,
  WorldConfig,
  WorldSecretEntry,
} from '@/db/schema';
import { matchesRuleConditions } from './state';

export interface KnowledgeContext {
  chapterNumber: number;
  flags: Record<string, string | boolean>;
  stats: Record<string, number>;
  /** Optional multi-route per-character bonds for bond-gated secrets and name reveals. */
  bonds?: Record<string, number>;
  /** Active character IDs present in this chapter/scene (defaults to all characters in single-act). */
  activeCastIds: string[];
  /** Per-secret count of pre-authored `safeTruths` already revealed in this playthrough. */
  revealedSafeTruths?: Record<string, number>;
}

export interface UnrevealedCharacterName {
  characterId: string;
  trueName: string;
  alias: string;
}

export interface PartitionedSecrets {
  /** When `config.secrets` is non-empty, `secrets` takes over completely from legacy `backstageTruth`. */
  mode: 'secrets' | 'legacy_backstage' | 'none';
  revealed: WorldSecretEntry[];
  /** Secrets revealed with `revealScope: 'pair'` (known to `knownBy` + player, hidden from other present characters). */
  pairRevealed: Array<{
    secret: WorldSecretEntry;
    knownByPresent: WorldCharacterConfig[];
    unknownToPresent: WorldCharacterConfig[];
  }>;
  privatePresent: Array<{
    secret: WorldSecretEntry;
    knownByPresent: WorldCharacterConfig[];
    unknownToPresent: WorldCharacterConfig[];
  }>;
  withheld: WorldSecretEntry[];
  allUnrevealed: WorldSecretEntry[];
}

const COMMON_TITLE_TOKENS = new Set([
  'lord',
  'lady',
  'sir',
  'miss',
  'mrs',
  'mr',
  'dr',
  'doctor',
  'captain',
  'general',
  'chief',
  'director',
  'inspector',
  'detective',
  'sergeant',
  'professor',
  'brother',
  'sister',
  'father',
  'mother',
  'elder',
  'master',
  'the',
]);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildTermRegex(term: string): RegExp {
  const clean = term.trim();
  const escaped = escapeRegExp(clean);
  const startBoundary = /^[a-zA-Z0-9]/.test(clean) ? '\\b' : '';
  const endBoundary = /[a-zA-Z0-9]$/.test(clean) ? '\\b' : '';
  return new RegExp(`${startBoundary}${escaped}${endBoundary}`, 'gi');
}

/**
 * Evaluates a standard reveal condition (`whenFlags`, `forbidFlags`, `minChapter`, `requireStats`, `flagCount`).
 * If `cond` is omitted, the secret/name is NOT auto-revealed (remains private to `knownBy`).
 */
export function isRevealConditionMet(
  cond: SecretRevealCondition | undefined,
  ctx: Pick<KnowledgeContext, 'chapterNumber' | 'flags' | 'stats' | 'bonds'>
): boolean {
  if (!cond) return false;
  if (typeof cond.minChapter === 'number' && ctx.chapterNumber < cond.minChapter) {
    return false;
  }
  return matchesRuleConditions({
    flags: ctx.flags,
    stats: ctx.stats,
    bonds: ctx.bonds,
    whenFlags: cond.whenFlags,
    forbidFlags: cond.forbidFlags,
    requireStats: cond.requireStats,
    requireBonds: cond.requireBonds,
    flagCount: cond.flagCount,
  });
}

export function getUnrevealedCharacterNames(
  characters: WorldCharacterConfig[],
  ctx: Pick<KnowledgeContext, 'chapterNumber' | 'flags' | 'stats' | 'bonds'>
): UnrevealedCharacterName[] {
  const out: UnrevealedCharacterName[] = [];
  for (const ch of characters) {
    const alias = ch.hiddenNameAlias?.trim();
    if (!alias) continue;
    if (!isRevealConditionMet(ch.revealNameWhen, ctx)) {
      out.push({
        characterId: ch.id,
        trueName: ch.name.trim(),
        alias,
      });
    }
  }
  return out;
}

export function getDisplayCharacterName(
  character: WorldCharacterConfig,
  ctx: Pick<KnowledgeContext, 'chapterNumber' | 'flags' | 'stats' | 'bonds'>
): string {
  const alias = character.hiddenNameAlias?.trim();
  if (alias && !isRevealConditionMet(character.revealNameWhen, ctx)) {
    return alias;
  }
  return character.name;
}

/**
 * Returns a spoiler-safe public role string for UI surfaces (Detail page, Stage profile modal):
 * masks unrevealed true names and hides the role if it contains any unrevealed secret's spoilerTerm.
 */
export function getSafeCharacterRole(
  character: Pick<WorldCharacterConfig, 'role'>,
  unrevealedNames: UnrevealedCharacterName[],
  unrevealedSecrets: WorldSecretEntry[]
): string {
  const masked = maskUnrevealedNamesInText(character.role || '', unrevealedNames).trim();
  if (!masked) return '';
  if (findLeakedSpoilerTerms(masked, unrevealedSecrets).length > 0) {
    return 'Mysterious Figure';
  }
  return masked;
}

export function getActiveCastIdsForChapter(
  config: WorldConfig,
  currentChapter?: WorldChapterConfig,
  flags: Record<string, string | boolean> = {}
): string[] {
  const allowed = currentChapter?.castCharacterIds?.length
    ? new Set(currentChapter.castCharacterIds)
    : null;
  return config.characters
    .filter((c) => (!allowed || allowed.has(c.id)) && flags[`${c.id}_status`] !== 'dead')
    .map((c) => c.id);
}

/**
 * Partitions structured `config.secrets` into:
 * - `revealed`: revealWhen is met -> visible to everyone in scene
 * - `privatePresent`: not revealed yet, but >=1 character in `activeCastIds` knows it -> injected with strict per-character boundaries
 * - `withheld`: not revealed yet and NO character in `activeCastIds` knows it -> OMITTED from LLM prompt completely!
 */
export function partitionWorldSecrets(
  config: WorldConfig,
  ctx: KnowledgeContext
): PartitionedSecrets {
  const secrets = config.secrets;
  if (!secrets || secrets.length === 0) {
    return {
      mode: config.backstageTruth?.trim() ? 'legacy_backstage' : 'none',
      revealed: [],
      pairRevealed: [],
      privatePresent: [],
      withheld: [],
      allUnrevealed: [],
    };
  }

  const activeSet = new Set(ctx.activeCastIds);
  const presentChars = config.characters.filter((c) => activeSet.has(c.id));

  const revealed: WorldSecretEntry[] = [];
  const pairRevealed: PartitionedSecrets['pairRevealed'] = [];
  const privatePresent: PartitionedSecrets['privatePresent'] = [];
  const withheld: WorldSecretEntry[] = [];
  const allUnrevealed: WorldSecretEntry[] = [];

  for (const secret of secrets) {
    const knownSet = new Set(secret.knownBy || []);
    const knownByPresent = presentChars.filter((c) => knownSet.has(c.id));
    const unknownToPresent = presentChars.filter((c) => !knownSet.has(c.id));

    if (isRevealConditionMet(secret.revealWhen, ctx)) {
      if (secret.revealScope === 'pair') {
        pairRevealed.push({ secret, knownByPresent, unknownToPresent });
      } else {
        revealed.push(secret);
      }
      continue;
    }
    allUnrevealed.push(secret);
    if (knownByPresent.length > 0) {
      privatePresent.push({ secret, knownByPresent, unknownToPresent });
    } else {
      withheld.push(secret);
    }
  }

  return {
    mode: 'secrets',
    revealed,
    pairRevealed,
    privatePresent,
    withheld,
    allUnrevealed,
  };
}

/**
 * Builds the prompt section for character knowledge boundaries.
 * When `config.secrets` is non-empty, this COMPLETELY replaces legacy `backstageTruth` injection.
 */
export function buildKnowledgePromptSection(
  config: WorldConfig,
  ctx: KnowledgeContext,
  currentChapter?: WorldChapterConfig
): string {
  const blocks: string[] = [];
  const unrevealedNames = getUnrevealedCharacterNames(config.characters, ctx);

  if (unrevealedNames.length > 0) {
    blocks.push(
      `[UNREVEALED CHARACTER IDENTITIES — STRICT NAME MASKING]\n${unrevealedNames
        .map(
          (u) =>
            `- Refer to this character ONLY as "${u.alias}". Their true identity has NOT been revealed yet — NEVER write their true name in narration, dialogue headers, or suggested choices.`
        )
        .join('\n')}`
    );
  }

  const partitioned = partitionWorldSecrets(config, ctx);

  if (partitioned.mode === 'legacy_backstage') {
    if (currentChapter?.unlockBackstageTruth && config.backstageTruth?.trim()) {
      blocks.push(`[UNLOCKED BACKSTAGE TRUTH — NOW IN PLAY]\n${config.backstageTruth.trim()}`);
    }
    return blocks.length > 0 ? `\n${blocks.join('\n\n')}` : '';
  }

  if (partitioned.mode === 'secrets') {
    if (partitioned.revealed.length > 0) {
      blocks.push(
        `[REVEALED TRUTHS — NOW KNOWN IN SCENE]\n${partitioned.revealed
          .map((s) => `- ${s.fact}`)
          .join('\n')}`
      );
    }

    if (partitioned.pairRevealed.length > 0) {
      const pairLines = partitioned.pairRevealed.map(
        ({ secret, knownByPresent, unknownToPresent }) => {
          const knowers =
            knownByPresent.length > 0
              ? `${knownByPresent.map((c) => getDisplayCharacterName(c, ctx)).join(', ')} and the player`
              : 'the player (and the character(s) tied to this memory)';
          const outsiders =
            unknownToPresent.length > 0
              ? ` — STRICTLY UNKNOWN to ${unknownToPresent.map((c) => getDisplayCharacterName(c, ctx)).join(', ')} (they MUST NOT mention, guess, or react to it)`
              : '';
          const reciprocal = secret.memoryCard?.reciprocalPrompt?.trim()
            ? `\n  Reciprocal insight for ${knownByPresent.map((c) => getDisplayCharacterName(c, ctx)).join(', ') || 'them'}: ${secret.memoryCard.reciprocalPrompt.trim()}`
            : '';
          return `- Shared privately between ${knowers}${outsiders}: ${secret.fact}${reciprocal}`;
        }
      );
      blocks.push(
        `[PRIVATE SHARED MEMORIES — KNOWN ONLY BETWEEN THE TWO OF THEM]\n${pairLines.join('\n')}`
      );
    }

    if (partitioned.privatePresent.length > 0) {
      const lines = partitioned.privatePresent.map(({ secret, knownByPresent, unknownToPresent }) => {
        const knowers = knownByPresent.map((c) => getDisplayCharacterName(c, ctx)).join(', ');
        const nonKnowers = [
          ...unknownToPresent.map((c) => getDisplayCharacterName(c, ctx)),
          'the player',
        ].join(', ');
        const termRule =
          secret.spoilerTerms && secret.spoilerTerms.length > 0
            ? ` [DO NOT reveal or use these unrevealed terms yet: ${secret.spoilerTerms.join(', ')}]`
            : '';
        const safeTruths = (secret.safeTruths || []).map((t) => t.trim()).filter(Boolean);
        let safeTruthDirective = '';
        if (safeTruths.length > 0) {
          const usedCount = Math.max(0, Math.min(safeTruths.length, ctx.revealedSafeTruths?.[secret.id] ?? 0));
          const alreadyGiven =
            usedCount > 0
              ? ` (Already shared earlier: ${safeTruths
                  .slice(0, usedCount)
                  .map((t) => `"${t}"`)
                  .join('; ')})`
              : '';
          if (usedCount < safeTruths.length) {
            safeTruthDirective = `\n  → Approved canonical safe truth #${usedCount + 1}/${safeTruths.length} for "${secret.id}" (if the player presses on this topic, ${knowers} MAY share this exact canonical truth—NEVER invent unscripted clues—and include "${secret.id}" in "usedSafeTruths" inside [[meta]]): "${safeTruths[usedCount]}"${alreadyGiven}`;
          } else {
            safeTruthDirective = `\n  → All ${safeTruths.length} approved safe truths for "${secret.id}" have already been shared${alreadyGiven}. If pressed again before unlock, propose a concrete quid-pro-quo trade or pivot to an active scene action—NEVER invent unscripted clues or repeat empty riddles.`;
          }
        }
        return `- Known ONLY by ${knowers} (STRICTLY UNKNOWN to ${nonKnowers} — they must NOT hint at, guess, or mention it): ${secret.fact}${termRule}${safeTruthDirective}`;
      });
      blocks.push(
        `[PRIVATE CHARACTER KNOWLEDGE — STRICT INFORMATION BOUNDARIES]\n${lines.join('\n')}`
      );
    }

    if (partitioned.withheld.length > 0 || partitioned.allUnrevealed.length > 0) {
      blocks.push(
        `[WITHHELD SECRETS & EVASION DISCIPLINE]\nSome truths in this story are intentionally omitted from this scene because nobody present knows them yet or they have not been unlocked. NEVER invent, fabricate, or guess unestablished backstory. When the player presses on a guarded topic: (1) if an approved canonical safe truth is listed above for a character who knows the secret, share THAT exact safe truth in order; (2) otherwise, admit not knowing, propose a concrete quid-pro-quo trade, or pivot to an immediate action in the room instead of stalling behind vague riddles.`
      );
    }
  }

  return blocks.length > 0 ? `\n${blocks.join('\n\n')}` : '';
}

/**
 * Deterministic safety net: replaces any leaked unrevealed character true names with their `hiddenNameAlias`.
 */
export function maskUnrevealedNamesInText(
  text: string,
  unrevealedNames: UnrevealedCharacterName[]
): string {
  if (!text || unrevealedNames.length === 0) return text;

  const patterns: Array<{ from: string; to: string }> = [];
  for (const item of unrevealedNames) {
    const full = item.trueName.trim();
    const alias = item.alias.trim();
    if (!full || !alias || full.toLowerCase() === alias.toLowerCase()) continue;
    patterns.push({ from: full, to: alias });

    const parts = full.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      for (const part of parts) {
        const clean = part.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '');
        if (
          clean.length >= 4 &&
          !COMMON_TITLE_TOKENS.has(clean.toLowerCase()) &&
          clean.toLowerCase() !== alias.toLowerCase() &&
          !alias.toLowerCase().includes(clean.toLowerCase())
        ) {
          patterns.push({ from: clean, to: alias });
        }
      }
    }
  }

  patterns.sort((a, b) => b.from.length - a.from.length);

  let out = text;
  for (const { from, to } of patterns) {
    out = out.replace(buildTermRegex(from), to);
  }
  return out;
}

/**
 * Reconciles pre-turn streamed prose against post-turn name-reveal state:
 * - If any character's true name became revealed during THIS turn (`postUnrevealedNames`
 *   dropped one or more characters compared to `preUnrevealedNames`), re-masks `rawProse`
 *   using `postUnrevealedNames` so freshly revealed names are restored cleanly while
 *   still-hidden characters stay masked.
 * - Otherwise re-applies `postUnrevealedNames` to `emittedProse`.
 */
export function reconcilePostTurnMaskedProse(params: {
  rawProse: string;
  emittedProse: string;
  preUnrevealedNames: UnrevealedCharacterName[];
  postUnrevealedNames: UnrevealedCharacterName[];
}): { prose: string; namesRevealedThisTurn: boolean; changedFromEmitted: boolean } {
  const postIds = new Set(params.postUnrevealedNames.map((n) => n.characterId));
  const namesRevealedThisTurn = params.preUnrevealedNames.some(
    (n) => !postIds.has(n.characterId)
  );
  const base = namesRevealedThisTurn ? params.rawProse : params.emittedProse;
  const prose = maskUnrevealedNamesInText(base, params.postUnrevealedNames);
  return {
    prose,
    namesRevealedThisTurn,
    changedFromEmitted: prose !== params.emittedProse,
  };
}

export interface SpoilerLeakHit {
  secretId: string;
  term: string;
}

/**
 * Scans text for any `spoilerTerms` belonging to secrets that are NOT yet revealed.
 */
export function findLeakedSpoilerTerms(
  text: string,
  unrevealedSecrets: WorldSecretEntry[]
): SpoilerLeakHit[] {
  if (!text || unrevealedSecrets.length === 0) return [];
  const hits: SpoilerLeakHit[] = [];
  const seen = new Set<string>();
  for (const secret of unrevealedSecrets) {
    for (const rawTerm of secret.spoilerTerms || []) {
      const term = rawTerm.trim();
      if (term.length < 2) continue;
      const re = buildTermRegex(term);
      if (re.test(text)) {
        const key = `${secret.id}:${term.toLowerCase()}`;
        if (!seen.has(key)) {
          seen.add(key);
          hits.push({ secretId: secret.id, term });
        }
      }
    }
  }
  return hits;
}

/**
 * Builds a tight rewrite prompt when a model reply leaks unrevealed `spoilerTerms`.
 */
export function buildSpoilerRewritePrompt(params: {
  prose: string;
  leakedTerms: string[];
  unrevealedNames: UnrevealedCharacterName[];
  place: string;
  speakerName: string;
}): { systemPrompt: string; userPrompt: string } {
  const nameNote =
    params.unrevealedNames.length > 0
      ? `Also NEVER use these unrevealed true names (use their alias instead): ${params.unrevealedNames
          .map((u) => `"${u.trueName}" -> "${u.alias}"`)
          .join(', ')}.`
      : '';
  return {
    systemPrompt:
      'You are a careful narrative continuity editor. Rewrite the provided scene passage so that every leaked spoiler detail is removed while preserving tone, pacing, character voice, and non-spoiler actions. When the player asked about an unrevealed secret, have the character deflect or stay evasive without inventing new backstory. Output STRICT JSON: {"rewrittenProse": "..."}.',
    userPrompt: [
      `Location: ${params.place}`,
      `Primary speaker: ${params.speakerName}`,
      `FORBIDDEN UNREVEALED SPOILER TERMS (MUST NOT APPEAR OR BE PARAPHRASED AS REVEALED): ${params.leakedTerms.join(', ')}`,
      nameNote,
      '',
      'ORIGINAL PASSAGE TO REWRITE:',
      params.prose,
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

/**
 * Deterministic fallback scrubber: if even after an LLM rewrite (or in offline/demo mode) a
 * sentence still contains an unrevealed `spoilerTerm`, replace ONLY the leaking sentence(s)
 * with an in-character evasion line so zero spoilers ever slip through.
 */
export function scrubLeakedSpoilerSentences(
  text: string,
  unrevealedSecrets: WorldSecretEntry[],
  speakerName = 'They'
): string {
  if (!text || findLeakedSpoilerTerms(text, unrevealedSecrets).length === 0) {
    return text;
  }
  const paragraphs = text.split(/\n{2,}/);
  const cleanedParagraphs = paragraphs.map((para) => {
    if (findLeakedSpoilerTerms(para, unrevealedSecrets).length === 0) return para;
    // Split into sentences preserving punctuation
    const sentences = para.match(/[^.!?]+[.!?]*\s*/g) || [para];
    const kept: string[] = [];
    let replacedAny = false;
    for (const s of sentences) {
      if (findLeakedSpoilerTerms(s, unrevealedSecrets).length > 0) {
        if (!replacedAny) {
          kept.push(
            `${speakerName} hesitates, closing off the subject before another word slips out. "Not tonight. That isn't something I can put on the table yet." `
          );
          replacedAny = true;
        }
      } else {
        kept.push(s);
      }
    }
    return kept.join('').trim();
  });
  return cleanedParagraphs.filter(Boolean).join('\n\n');
}

/**
 * Masks unrevealed character names and drops/neutralizes spoiler-leaking suggestions.
 */
export function sanitizeSuggestionsForKnowledge(
  suggestions: SuggestedReplyItem[],
  unrevealedNames: UnrevealedCharacterName[],
  unrevealedSecrets: WorldSecretEntry[]
): SuggestedReplyItem[] {
  return suggestions
    .map((s) => ({
      ...s,
      tone: s.tone ? maskUnrevealedNamesInText(s.tone, unrevealedNames) : s.tone,
      text: maskUnrevealedNamesInText(s.text, unrevealedNames),
    }))
    .filter((s) => findLeakedSpoilerTerms(`${s.tone || ''} ${s.text}`, unrevealedSecrets).length === 0);
}

const SAFE_TRUTH_STOPWORDS = new Set([
  'that', 'this', 'with', 'from', 'they', 'them', 'their', 'have', 'been', 'were',
  'when', 'what', 'which', 'where', 'while', 'about', 'after', 'before', 'into',
  'over', 'under', 'only', 'never', 'ever', 'still', 'just', 'then', 'than', 'some',
  'more', 'most', 'very', 'also', 'even', 'back', 'down', 'here', 'there', 'your',
  'ours', 'hers', 'does', 'didn', 'cant', 'wont', 'could', 'would', 'should',
  'night', 'time', 'room', 'door', 'hand', 'hands', 'eyes', 'voice', 'name',
]);

function extractSafeTruthTokens(text: string): string[] {
  const words = text.toLowerCase().match(/[a-z0-9]{4,}/g) || [];
  const uniq = new Set<string>();
  for (const w of words) {
    if (!SAFE_TRUTH_STOPWORDS.has(w)) uniq.add(w);
  }
  return Array.from(uniq);
}

/**
 * Deterministic prose-overlap detector for pre-authored `safeTruths`:
 * Even if the model forgets to include a secret ID in `[[meta]].usedSafeTruths`,
 * detects when the emitted prose already delivered the next unused safeTruth so the
 * engine advances its counter and never repeats the same truth on subsequent turns.
 */
export function detectConsumedSafeTruthsInProse(params: {
  prose: string;
  privatePresentSecrets: WorldSecretEntry[];
  revealedSafeTruths?: Record<string, number>;
}): string[] {
  if (!params.prose.trim() || params.privatePresentSecrets.length === 0) return [];
  const proseTokens = new Set(extractSafeTruthTokens(params.prose));
  if (proseTokens.size === 0) return [];

  const matchedIds: string[] = [];
  for (const sec of params.privatePresentSecrets) {
    const safeTruths = (sec.safeTruths || []).map((t) => t.trim()).filter(Boolean);
    if (safeTruths.length === 0) continue;
    const idx = params.revealedSafeTruths?.[sec.id] ?? 0;
    if (idx < 0 || idx >= safeTruths.length) continue;

    const truthTokens = extractSafeTruthTokens(safeTruths[idx]);
    if (truthTokens.length === 0) continue;
    let hits = 0;
    for (const tok of truthTokens) {
      if (proseTokens.has(tok)) hits += 1;
    }
    const coverage = hits / truthTokens.length;
    const thresholdHits = Math.min(3, truthTokens.length);
    if ((hits >= thresholdHits && coverage >= 0.4) || hits >= 5) {
      matchedIds.push(sec.id);
    }
  }
  return matchedIds;
}
