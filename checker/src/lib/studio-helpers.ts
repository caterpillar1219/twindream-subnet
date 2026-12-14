import type {
  EndingStatBound,
  RomanceHeatLevel,
  StatLevelBracket,
  WorldCharacterConfig,
  WorldConfig,
  WorldEndingConfig,
  WorldStatConfig,
} from '@/db/schema';
import { buildCoverArtHeatDirective } from '@/lib/story/romance-heat';

export interface SpeakerAvatarCandidate {
  id?: string;
  name: string;
  alias?: string;
  hiddenNameAlias?: string;
  coverR2Key?: string;
  sprites?: Partial<Record<string, string>>;
}

const HONORIFIC_PREFIXES = new Set([
  'lord',
  'lady',
  'sir',
  'dame',
  'captain',
  'chancellor',
  'general',
  'commander',
  'admiral',
  'king',
  'queen',
  'prince',
  'princess',
  'duke',
  'duchess',
  'count',
  'countess',
  'baron',
  'baroness',
  'high',
  'mr',
  'mrs',
  'ms',
  'miss',
  'dr',
  'doctor',
  'prof',
  'professor',
  'detective',
  'inspector',
  'chief',
  'director',
  'agent',
  'officer',
  'clerk',
  'master',
  'mistress',
  'father',
  'mother',
  'brother',
  'sister',
  'elder',
  'saint',
]);

function tokenizeName(raw: string): string[] {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function significantNameTokens(raw: string): string[] {
  const tokens = tokenizeName(raw);
  const nonTitle = tokens.filter((t) => !HONORIFIC_PREFIXES.has(t));
  return nonTitle.length > 0 ? nonTitle : tokens;
}

/**
 * Resolves a dialogue speaker name against the world's `characters[]` by name or alias.
 * Never falls back to the lead character's avatar when another character (or unnamed NPC) speaks.
 */
export function resolveSpeakerAvatar(params: {
  displaySpeaker: string;
  characters?: SpeakerAvatarCandidate[];
  preferredEmotion?: string;
}): { avatarUrl?: string; matchedCharacter?: SpeakerAvatarCandidate; initial: string } {
  const trimmed = params.displaySpeaker.trim();
  const initial = (trimmed.replace(/^[^A-Za-z0-9\u4e00-\u9fff]+/, '').charAt(0) || '?').toUpperCase();
  const chars = params.characters || [];
  if (!trimmed || chars.length === 0) {
    return { avatarUrl: undefined, initial };
  }

  const lowerSpeaker = trimmed.toLowerCase();

  // 1. Exact name, alias, or hiddenNameAlias match
  let matched = chars.find(
    (c) =>
      c.name.trim().toLowerCase() === lowerSpeaker ||
      (c.alias && c.alias.trim().toLowerCase() === lowerSpeaker) ||
      (c.hiddenNameAlias && c.hiddenNameAlias.trim().toLowerCase() === lowerSpeaker)
  );

  // 2. Significant token containment match (e.g., "Cassian" -> "Lord Cassian Vance", "Captain Marr" -> "Captain Ysolde Marr")
  if (!matched) {
    const speakerTokens = significantNameTokens(trimmed);
    if (speakerTokens.length > 0) {
      const tokenMatches = chars.filter((c) => {
        const hayTokens = new Set([
          ...tokenizeName(c.name),
          ...(c.alias ? tokenizeName(c.alias) : []),
          ...(c.hiddenNameAlias ? tokenizeName(c.hiddenNameAlias) : []),
        ]);
        return speakerTokens.every((st) => hayTokens.has(st));
      });
      if (tokenMatches.length === 1) {
        matched = tokenMatches[0];
      }
    }
  }

  if (!matched) {
    return { avatarUrl: undefined, initial };
  }

  const preferred = params.preferredEmotion;
  const spriteUrl =
    (preferred ? matched.sprites?.[preferred] : undefined) ||
    matched.sprites?.neutral ||
    Object.values(matched.sprites || {}).find((v) => Boolean(v?.trim()));
  const avatarUrl = spriteUrl?.trim() || matched.coverR2Key?.trim() || undefined;

  return {
    avatarUrl,
    matchedCharacter: matched,
    initial,
  };
}

/**
 * Generates a stable unique character ID (never mutated when the character is renamed later).
 */
export function createStableCharacterId(name: string, existingIds: string[]): string {
  const existing = new Set(existingIds);
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20);
  const base = slug || 'character';
  if (!existing.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}_${i}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${base}_${Date.now().toString(36)}`;
}

/**
 * Generates a stable unique stat ID.
 */
export function createStableStatId(label: string, existingIds: string[]): string {
  const existing = new Set(existingIds);
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20);
  const base = slug || 'stat';
  if (!existing.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}_${i}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${base}_${Date.now().toString(36)}`;
}

/**
 * Lists any chapters that reference `characterId` in `castCharacterIds`.
 */
export function findCharacterChapterUsages(
  characterId: string,
  config: WorldConfig
): Array<{ number: number; title: string }> {
  return (config.chapters || [])
    .filter((ch) => (ch.castCharacterIds || []).includes(characterId))
    .map((ch) => ({ number: ch.number, title: ch.title }));
}

/**
 * Lists every ending and chapter that references `statId`.
 */
export function findStatUsages(
  statId: string,
  config: WorldConfig
): { endings: string[]; chapters: string[] } {
  const endings = (config.endings || [])
    .filter((e) => Boolean(e.trigger?.requireStats && statId in e.trigger.requireStats))
    .map((e) => `${e.rarity} · ${e.title}`);

  const chapterSet = new Set<string>();
  for (const ch of config.chapters || []) {
    const usedInDerived = (ch.derivedFlags || []).some(
      (d) => Boolean(d.requireStats && statId in d.requireStats)
    );
    const usedInBeats = (ch.beats || []).some(
      (b) => Boolean(b.requireStats && statId in b.requireStats)
    );
    const usedInEvents = (ch.events || []).some(
      (ev) =>
        Boolean(ev.deltas && statId in ev.deltas) ||
        Boolean(ev.requireStats && statId in ev.requireStats)
    );
    const usedInNotes = (ch.conditionalNotes || []).some(
      (n) => Boolean(n.requireStats && statId in n.requireStats)
    );
    if (usedInDerived || usedInBeats || usedInEvents || usedInNotes) {
      chapterSet.add(`Ch ${ch.number} · ${ch.title}`);
    }
  }
  for (const ev of config.globalEvents || []) {
    if (
      Boolean(ev.deltas && statId in ev.deltas) ||
      Boolean(ev.requireStats && statId in ev.requireStats)
    ) {
      chapterSet.add(`Global Event · ${ev.id}`);
    }
  }

  return { endings, chapters: Array.from(chapterSet) };
}

/**
 * Validates that a stat's brackets are strictly continuous with no gaps or overlaps
 * covering [stat.min, stat.max]. Returns an error message or null when valid.
 */
export function validateStatBrackets(stat: WorldStatConfig): string | null {
  const brackets = stat.brackets || [];
  if (brackets.length === 0) return null;

  for (let i = 0; i < brackets.length; i++) {
    const b = brackets[i];
    if (!Number.isFinite(b.min) || !Number.isFinite(b.max)) {
      return `Stage ${i + 1} needs valid numbers.`;
    }
    if (b.min > b.max) {
      return `Stage ${i + 1} (${b.label || 'Untitled'}): start (${b.min}) cannot exceed end (${b.max}).`;
    }
  }

  if (brackets[0].min !== stat.min) {
    return `First stage must start at ${stat.min} (currently ${brackets[0].min}).`;
  }

  for (let i = 1; i < brackets.length; i++) {
    const prev = brackets[i - 1];
    const curr = brackets[i];
    if (curr.min < prev.max + 1) {
      return `Overlap between stages ${i} and ${i + 1} (${prev.max} overlaps ${curr.min}).`;
    }
    if (curr.min > prev.max + 1) {
      return `Gap between stages ${i} and ${i + 1} (missing ${prev.max + 1}–${curr.min - 1}).`;
    }
  }

  const last = brackets[brackets.length - 1];
  if (last.max !== stat.max) {
    return `Last stage must end at ${stat.max} (currently ${last.max}).`;
  }

  return null;
}

/**
 * Re-aligns a stat's brackets so they cover [stat.min, stat.max] continuously without gaps or overlaps.
 */
export function autoHealStatBrackets(stat: WorldStatConfig): StatLevelBracket[] {
  const brackets = stat.brackets || [];
  if (brackets.length === 0) return [];

  const lo = Math.min(stat.min, stat.max);
  const hi = Math.max(stat.min, stat.max);
  const count = brackets.length;
  const span = Math.max(1, hi - lo + 1);

  return brackets.map((b, idx) => {
    const start =
      idx === 0 ? lo : lo + Math.floor((idx * span) / count);
    const end =
      idx === count - 1 ? hi : Math.max(start, lo + Math.floor(((idx + 1) * span) / count) - 1);
    return {
      ...b,
      min: Math.min(start, hi),
      max: Math.min(Math.max(end, start), hi),
    };
  });
}

export function normalizeStatBound(
  bound: number | EndingStatBound | undefined
): { min?: number; max?: number } {
  if (typeof bound === 'number') return { min: bound };
  if (bound && typeof bound === 'object') {
    return {
      min: typeof bound.min === 'number' ? bound.min : undefined,
      max: typeof bound.max === 'number' ? bound.max : undefined,
    };
  }
  return {};
}

/**
 * Formats a human-readable unlock sentence for an ending that dynamically tracks renamed stats.
 */
export function formatEndingTriggerSentence(
  ending: WorldEndingConfig,
  stats: WorldStatConfig[]
): string {
  const minTurn = ending.trigger?.minTurn ?? 1;
  const minChapter = ending.trigger?.minChapter;
  const statById = new Map(stats.map((s) => [s.id, s]));

  const clauses: string[] = [];
  for (const [statId, rawBound] of Object.entries(ending.trigger?.requireStats || {})) {
    const { min, max } = normalizeStatBound(rawBound);
    if (min === undefined && max === undefined) continue;
    const label = statById.get(statId)?.label?.trim() || statId;
    if (min !== undefined && max !== undefined) {
      clauses.push(min === max ? `${label} is ${min}` : `${label} is ${min}–${max}`);
    } else if (min !== undefined) {
      clauses.push(`${label} is ${min} or more`);
    } else if (max !== undefined) {
      clauses.push(`${label} is ${max} or less`);
    }
  }

  const hasStoryChoiceRules = Boolean(
    (ending.trigger?.flagCount && ending.trigger.flagCount.keys.length > 0) ||
      (ending.trigger?.requireFlags && Object.keys(ending.trigger.requireFlags).length > 0) ||
      (ending.trigger?.whenFlags && Object.keys(ending.trigger.whenFlags).length > 0) ||
      (ending.trigger?.forbidFlags && Object.keys(ending.trigger.forbidFlags).length > 0) ||
      typeof ending.trigger?.minEvidenceCount === 'number' ||
      typeof ending.trigger?.maxEvidenceCount === 'number'
  );

  const timePart =
    typeof minChapter === 'number' && minChapter > 1
      ? `in Chapter ${minChapter}+ (after turn ${minTurn})`
      : `after turn ${minTurn}`;

  if (clauses.length === 0) {
    return hasStoryChoiceRules
      ? `Unlocks ${timePart}, plus story choices.`
      : `Unlocks ${timePart} with no stat requirement.`;
  }

  return `Unlocks ${timePart} when ${clauses.join(' and ')}${hasStoryChoiceRules ? ', plus story choices' : ''}.`;
}

/**
 * Builds a setting-aware default art generation prompt (zero hardcoded genre or setting words).
 */
export function buildDefaultArtPrompt(params: {
  character?: Pick<WorldCharacterConfig, 'name' | 'role'>;
  settingEra?: string;
  settingGenre?: string;
  heatLevel?: RomanceHeatLevel;
}): string {
  const name = params.character?.name?.trim() || 'Lead Character';
  const role = params.character?.role?.trim();
  const era = params.settingEra?.trim();
  const genre = params.settingGenre?.trim();

  const parts = [
    name,
    role ? role : 'adult character',
    'stylized anime CG portrait',
    buildCoverArtHeatDirective(params.heatLevel),
  ];
  if (genre) parts.push(`${genre} mood`);
  if (era) parts.push(`wardrobe and lighting fitting ${era}`);
  return parts.join(', ');
}
