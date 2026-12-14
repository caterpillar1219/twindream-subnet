import type {
  PlayerPronouns,
  ResolvedPlayerPronouns,
  WorldPlayerRoleConfig,
} from '@/db/schema';

export const RESOLVED_PRONOUN_OPTIONS: ReadonlyArray<{
  id: ResolvedPlayerPronouns;
  label: string;
}> = [
  { id: 'she/her', label: 'she/her' },
  { id: 'he/him', label: 'he/him' },
  { id: 'they/them', label: 'they/them' },
];

export const PLAYER_PRONOUN_OPTIONS: ReadonlyArray<{
  id: PlayerPronouns;
  label: string;
  shortLabel: string;
}> = [
  { id: 'she/her', label: 'she/her (Female MC)', shortLabel: 'she/her' },
  { id: 'he/him', label: 'he/him (Male MC)', shortLabel: 'he/him' },
  { id: 'they/them', label: 'they/them (Non-binary MC)', shortLabel: 'they/them' },
  { id: 'any', label: 'any (Player chooses)', shortLabel: 'your choice' },
];

const PERSONA_NAMES_BY_PRONOUNS: Record<ResolvedPlayerPronouns, readonly string[]> = {
  'she/her': ['Aria', 'Clara', 'Evelyn', 'Elena', 'Nora', 'Sloane', 'Celeste'],
  'he/him': ['Marcus', 'Owen', 'Daniel', 'Theo', 'Adrian', 'Nathan', 'Liam'],
  'they/them': ['Quinn', 'Sage', 'Avery', 'Morgan', 'Ellis', 'Jordan', 'Parker'],
};

const ALL_BUILTIN_PERSONA_NAMES = new Set(
  Object.values(PERSONA_NAMES_BY_PRONOUNS).flatMap((list) => list.map((n) => n.toLowerCase()))
);

export function isResolvedPlayerPronouns(value: unknown): value is ResolvedPlayerPronouns {
  return value === 'she/her' || value === 'he/him' || value === 'they/them';
}

export function isPlayerPronouns(value: unknown): value is PlayerPronouns {
  return isResolvedPlayerPronouns(value) || value === 'any';
}

export function normalizePlayerPronouns(
  value: unknown,
  fallback: PlayerPronouns = 'she/her'
): PlayerPronouns {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().toLowerCase();
  if (isPlayerPronouns(trimmed)) return trimmed;
  return fallback;
}

export function normalizeResolvedPronouns(
  value: unknown,
  fallback: ResolvedPlayerPronouns = 'they/them'
): ResolvedPlayerPronouns {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().toLowerCase();
  if (isResolvedPlayerPronouns(trimmed)) return trimmed;
  return fallback;
}

export function normalizePlayerRole(value: unknown): WorldPlayerRoleConfig | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const label = typeof raw.label === 'string' ? raw.label.trim().slice(0, 80) : '';
  if (!label) return undefined;
  const pronouns = normalizePlayerPronouns(raw.pronouns, 'any');
  const defaultName =
    typeof raw.defaultName === 'string' && raw.defaultName.trim()
      ? raw.defaultName.trim().slice(0, 40)
      : undefined;
  const appearance =
    typeof raw.appearance === 'string' && raw.appearance.trim()
      ? raw.appearance.trim().slice(0, 300)
      : undefined;
  return {
    label,
    pronouns,
    ...(defaultName ? { defaultName } : {}),
    ...(appearance ? { appearance } : {}),
  };
}

/**
 * Formats the homepage / detail badge line:
 * - Fixed pronouns: "You play as: the harbor auditor · she/her"
 * - Player choice (`any`): "You play as: the archivist · your choice"
 */
export function formatPlayerRoleLine(playerRole?: WorldPlayerRoleConfig | null): string | null {
  const label = playerRole?.label?.trim();
  if (!label) return null;
  const suffix = playerRole?.pronouns === 'any' ? 'your choice' : playerRole?.pronouns || 'your choice';
  return `You play as: ${label} · ${suffix}`;
}

export function resolveEffectivePlayerPronouns(
  playerRole?: WorldPlayerRoleConfig | null,
  chosenPronouns?: string | null
): ResolvedPlayerPronouns | undefined {
  if (playerRole && isResolvedPlayerPronouns(playerRole.pronouns)) {
    return playerRole.pronouns;
  }
  if (isResolvedPlayerPronouns(chosenPronouns)) {
    return chosenPronouns;
  }
  if (playerRole?.pronouns === 'any') {
    return 'they/them';
  }
  return undefined;
}

export function getDefaultPersonaName(pronouns?: PlayerPronouns | null): string {
  if (pronouns === 'he/him') return PERSONA_NAMES_BY_PRONOUNS['he/him'][0];
  if (pronouns === 'they/them' || pronouns === 'any') {
    return PERSONA_NAMES_BY_PRONOUNS['they/them'][0];
  }
  return PERSONA_NAMES_BY_PRONOUNS['she/her'][0];
}

export function isBuiltInPersonaName(name: string): boolean {
  const clean = name.trim().toLowerCase();
  return clean.length === 0 || ALL_BUILTIN_PERSONA_NAMES.has(clean);
}

export function getRandomPersonaName(
  pronouns?: PlayerPronouns | null,
  exclude?: string
): string {
  const bucket: ResolvedPlayerPronouns = isResolvedPlayerPronouns(pronouns)
    ? pronouns
    : 'they/them';
  const pool = PERSONA_NAMES_BY_PRONOUNS[bucket];
  const filtered = exclude
    ? pool.filter((n) => n.toLowerCase() !== exclude.trim().toLowerCase())
    : pool;
  const choices = filtered.length > 0 ? filtered : pool;
  return choices[Math.floor(Math.random() * choices.length)];
}

/**
 * Director system prompt directive for player role and pronoun consistency.
 */
export function buildPlayerRolePromptLine(
  playerRole?: WorldPlayerRoleConfig | null,
  chosenPronouns?: string | null
): string | null {
  const effective = resolveEffectivePlayerPronouns(playerRole, chosenPronouns);
  const label = playerRole?.label?.trim();
  if (label && effective) {
    return `The player is ${label}; refer to the player with ${effective}. Never switch.`;
  }
  if (effective) {
    return `Refer to the player with ${effective}. Never switch.`;
  }
  if (label) {
    return `The player is ${label}.`;
  }
  return null;
}

const ANY_PRONOUN_PLAYER_GENDER_PATTERNS: ReadonlyArray<RegExp> = [
  /\byour\s+(?:skirts?|dress(?:es)?|gowns?|heels|blouses?|corsets?|bodices?|lipstick|beard|mustache|moustache|stubble|tuxedo)\b/gi,
  /\byou(?:'re|\s+are)\s+(?:a\s+|an\s+|the\s+)?(?:woman|man|girl|boy|lady|gentleman|heiress|daughter|son|wife|husband|bride|groom|queen|king|princess|prince)\b/gi,
  /\b(?:good\s+girl|good\s+boy|my\s+lady|my\s+lord|young\s+lady|little\s+lady)\b/gi,
  /\b(?:miss|mr\.?|mrs\.?|ms\.?)\s+(?:\{\{?player\}?\}|player)\b/gi,
];

/**
 * Scans author-written prose in a `pronouns: "any"` story for clearly player-directed
 * gendered phrasing (e.g., "your skirts", "your beard", "good girl", "you are a woman").
 * Deliberately scoped to avoid false positives on NPC pronouns or descriptions.
 */
export function findAnyPronounGenderLeaks(text: string): string[] {
  if (!text) return [];
  const hits: string[] = [];
  const seen = new Set<string>();
  for (const pattern of ANY_PRONOUN_PLAYER_GENDER_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const phrase = match[0].trim();
      const key = phrase.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        hits.push(phrase);
      }
    }
  }
  return hits;
}
