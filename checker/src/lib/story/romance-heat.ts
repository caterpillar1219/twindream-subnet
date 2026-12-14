import type { RomanceHeatLevel, WorldConfig } from '@/db/schema';

export interface RomanceHeatMeta {
  id: RomanceHeatLevel;
  label: string;
  badge: string;
  shortDescription: string;
}

export const DEFAULT_ROMANCE_HEAT: RomanceHeatLevel = 'steamy';

export const ROMANCE_HEAT_LEVELS: readonly RomanceHeatMeta[] = [
  {
    id: 'slow_burn',
    label: 'Slow Burn',
    badge: 'Slow Burn',
    shortDescription: 'Restrained glances, delayed touch, and long-awaited emotional payoff.',
  },
  {
    id: 'steamy',
    label: 'Steamy',
    badge: 'Steamy',
    shortDescription: 'High sensory chemistry, close physical tension, kisses, and Fade-to-Black peaks.',
  },
  {
    id: 'dark_obsessive',
    label: 'Dark & Obsessive',
    badge: 'Dark & Obsessive',
    shortDescription: 'Possessive dialogue, intense jealousy, and dangerous allure — strictly consensual.',
  },
] as const;

export function normalizeRomanceHeatLevel(raw?: string | null): RomanceHeatLevel {
  if (raw === 'slow_burn' || raw === 'steamy' || raw === 'dark_obsessive') {
    return raw;
  }
  return DEFAULT_ROMANCE_HEAT;
}

export function getRomanceHeatMeta(raw?: string | null): RomanceHeatMeta {
  const id = normalizeRomanceHeatLevel(raw);
  return ROMANCE_HEAT_LEVELS.find((h) => h.id === id) || ROMANCE_HEAT_LEVELS[1];
}

export interface Chapter1CloseHook {
  id: string;
  label: string;
  directive: string;
}

/**
 * Rotated Chapter 1 early close-proximity hooks (Turns 1–3) so every drafted story sparks
 * immediate romantic chemistry without repeating the exact same cliché across the catalog.
 */
export const CHAPTER1_CLOSE_HOOKS: readonly Chapter1CloseHook[] = [
  {
    id: 'confined_shelter',
    label: 'Tight Space / Sheltered Together',
    directive:
      'Force both characters into an unexpectedly tight space (a stalled lift, narrow doorway, dim alcove, or storm shelter) where shoulders brush and breath is audible within the first 3 turns.',
  },
  {
    id: 'tending_minor_injury',
    label: 'Tending a Cut / Brush of Hands',
    directive:
      'Create an early beat in turns 1–3 where one tends a minor scrape, cold hands, or spilled ink/glass — fingers lingering slightly too long against wrist or palm before pulling back.',
  },
  {
    id: 'whispered_warning',
    label: 'Low Warning at Breath Range',
    directive:
      'Have the lead step inside the player’s personal space in turns 1–3 to deliver a quiet warning or shield them from onlookers, voice dropping low near their ear while eyes lock.',
  },
  {
    id: 'forced_cover_act',
    label: 'Close Cover Act for Onlookers',
    directive:
      'Require a brief pretend closeness in turns 1–3 to fool a third party (a hand resting lightly at the small of the back, stepping flush beside them, or sharing one charged beat of movement).',
  },
  {
    id: 'storm_collar_adjust',
    label: 'Out of the Rain / Collar or Coat Moment',
    directive:
      'Open or follow closely with damp weather or rumpled attire in turns 1–3 — draping a coat over shoulders, straightening a lapel/collar, or wiping rain near the jaw with sudden stillness.',
  },
  {
    id: 'table_standoff',
    label: 'Across-the-Table Close Standoff',
    directive:
      'Stage a sharp verbal standoff across a desk, railing, or counter in turns 1–3 where the lead leans in close enough to read the player’s pulse, trading barbed double-meaning lines.',
  },
  {
    id: 'late_night_slip',
    label: 'Late-Hour Guard Dropping',
    directive:
      'Catch both characters alone at a quiet late hour in turns 1–3 where formal armor slips — loosened collar, lowered voice, and a loaded pause that hangs a breath away from crossing the line.',
  },
] as const;

export function pickChapter1CloseHook(seedText: string, offset = 0): Chapter1CloseHook {
  let hash = 2166136261;
  const src = seedText.trim().toLowerCase() || 'story';
  for (let i = 0; i < src.length; i++) {
    hash ^= src.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const idx = (Math.abs(hash) + Math.max(0, offset)) % CHAPTER1_CLOSE_HOOKS.length;
  return CHAPTER1_CLOSE_HOOKS[idx];
}

export type IntimacyStage = 1 | 2 | 3;

export interface IntimacyProgressionParams {
  heatLevel: RomanceHeatLevel;
  chapterNumber?: number;
  totalChapters?: number;
  /** 0..100 normalized closeness percentage (from the world's `role === 'closeness'` stat or primary stat). */
  closenessPercent: number;
  turnCount: number;
}

/**
 * Computes normalized 0..100 closeness percentage from the world's stats cleanly (zero hardcoded stat IDs).
 */
export function resolveClosenessPercent(
  config: Pick<WorldConfig, 'stats'>,
  currentStats: Record<string, number>
): number {
  const stats = config.stats || [];
  const primary = stats.find((s) => s.role === 'closeness') || stats[0];
  if (!primary) return 25;
  const val = currentStats[primary.id] ?? primary.initial;
  const span = Math.max(1, primary.max - primary.min);
  return Math.max(0, Math.min(100, Math.round(((val - primary.min) / span) * 100)));
}

/**
 * Maps story progress (chapter / turn) + relationship closeness + heatLevel onto 3 escalating stages:
 *  - Stage 1: Gaze, proximity, subtext & verbal spar (never rushing into kisses on turn 1).
 *  - Stage 2: Restrained touch (fingers, jaw, waist, collarbone), shared breath, near-kiss tension.
 *  - Stage 3: Full romantic peak — losing composure, kisses, sensory intensity, and voluntary Fade-to-Black.
 */
export function resolveIntimacyProgressionStage(params: IntimacyProgressionParams): IntimacyStage {
  const heat = normalizeRomanceHeatLevel(params.heatLevel);
  const closeness = Math.max(0, Math.min(100, params.closenessPercent));

  // Progress ratio 0..1 across multi-chapter arc, or turn-based for single-act worlds
  const progress =
    params.totalChapters && params.totalChapters >= 2 && params.chapterNumber
      ? (params.chapterNumber - 1) / Math.max(1, params.totalChapters - 1)
      : Math.min(1, params.turnCount / 14);

  if (heat === 'slow_burn') {
    if (progress >= 0.72 && closeness >= 72) return 3;
    if (progress >= 0.35 && closeness >= 48) return 2;
    return 1;
  }

  if (heat === 'dark_obsessive') {
    if (progress >= 0.5 && closeness >= 55) return 3;
    if (progress >= 0.2 || closeness >= 38) return 2;
    return 1;
  }

  // Default: 'steamy'
  if (progress >= 0.55 && closeness >= 60) return 3;
  if (progress >= 0.25 || closeness >= 40) return 2;
  return 1;
}

export interface BoundaryStopContext {
  /** Current computed intimacy progression stage (1..3). */
  intimacyStage?: IntimacyStage;
  /** Previous assistant narration/dialogue text to check for recent physical contact. */
  lastAssistantText?: string;
}

const RECENT_PHYSICAL_CONTACT_RE =
  /\b(?:wrist|waist|jaw|chin|collarbone|throat|neck|lips|arm|arms|shoulder|shoulders|hand|hands|elbow|sleeve|kiss(?:es|ed|ing)?|grip(?:s|ped|ping)?|grab(?:s|bed|bing)?|catch(?:es|ing)?\s+your|caught\s+your|hold(?:s|ing)?\s+(?:your|her|his)(?:\s+hand)?|held\s+(?:your|her|his)(?:\s+hand)?|pin(?:s|ned|ning)?|press(?:es|ed|ing)?\s+(?:against|closer|into)|fingers?\s+(?:brush|trace|catch|curl|slide|tilt|cup)|hand\s+(?:on|at|around|against)\s+your|pull(?:s|ed|ing)?\s+you\s+(?:close|closer|in|against)|breath\s+(?:against|on|near)\s+your|embrac(?:e|es|ed|ing)|touch(?:es|ed|ing)?\s+your)\b/i;

export function hasRecentPhysicalContact(lastAssistantText?: string): boolean {
  if (!lastAssistantText?.trim()) return false;
  return RECENT_PHYSICAL_CONTACT_RE.test(lastAssistantText);
}

/**
 * Detects when the player explicitly says stop, pulls back, or withdraws physical consent in a turn.
 * Two-tier precision rule:
 * 1. Unambiguous refusals ("don't touch me", "let go of me", "get off me", "push him away",
 *    "I don't want this", "no. stop" / "no, stop", "not like this", "stop, please", "I said stop")
 *    ALWAYS trigger regardless of intimacy stage or previous turn phrasing.
 * 2. Ambiguous phrases ("let me go", "back off", standalone "stop", "stop it") ONLY trigger in a
 *    close physical context (intimacyStage >= 2 OR physical contact in last turn), require a direct
 *    imperative addressed to the character, and reject plot actions / playful laughing banter.
 */
export function detectPlayerBoundaryStop(
  userInput: string,
  ctx: BoundaryStopContext = {}
): boolean {
  const text = userInput.trim();
  if (!text) return false;

  // Never trigger on enthusiastic "don't stop"
  if (/\bdon['’]?t\s+stop\b/i.test(text)) return false;

  // Tier 1: Unambiguous physical/consent refusals — fire regardless of intimacy stage or prior text
  const unambiguousRefusals: RegExp[] = [
    /\b(?:stop\s+touching\s+me|don['’]?t\s+touch\s+me|do\s+not\s+touch\s+me|get\s+off(?:\s+me)?)\b/i,
    /\bhands\s+off(?:\s+me)?(?:\s*[,!?.—–\-”"']|\s+(?:now|please|right\s+now)\b|$)/i,
    /\b(?:let\s+go\s+of\s+me|release\s+me)\b/i,
    /\b(?:push(?:es|ed|ing)?|shove(?:s|d|ing)?)\s+(?:him|her|them)\s+(?:away|back)\b/i,
    /\bi\s+(?:don['’]?t|do\s+not)\s+want\s+this(?:\s*[,!?.—–\-”"']|\s+(?:now|anymore|right\s+now)\b|$)/i,
    /\bnot\s+like\s+this(?:\s*,\s*please\b|\s*[!?.—–\-”"']|\s*$)/i,
    /\bno\s*[,.;!—–\-]+\s*stop\b/i,
    /\b(?:i\s+said\s+stop|please\s*,?\s*stop|stop\s*,\s*please|stop\s+right\s+now|no\s+more\s*,\s*stop)\b/i,
    /\bpull(?:s|ed|ing)?\s+away\s+and\s+(?:say|tell)s?\s+(?:him|her|them)\s+to\s+stop\b/i,
  ];
  if (unambiguousRefusals.some((re) => re.test(text))) {
    return true;
  }

  // Tier 2: Ambiguous phrases require a close physical context (stage >= 2 OR recent physical contact)
  const inCloseContext =
    (ctx.intimacyStage ?? 1) >= 2 || hasRecentPhysicalContact(ctx.lastAssistantText);
  if (!inCloseContext) return false;

  // Exclude playful / laughing banter (e.g. `"Stop it—you are scaring the guests," I laugh.`)
  if (/\b(?:laugh(?:s|ed|ing)?|chuckle(?:s|d|ing)?|giggle(?:s|d|ing)?|teas(?:e|es|ed|ing)|jok(?:e|es|ed|ing))\b/i.test(text)) {
    return false;
  }

  // Context-sensitive direct imperatives addressed to the character:
  // - "let me go" ONLY when NOT followed by a verb/preposition like "check", "with", "to", "see"
  // - "back off" / "step back from me" / "give me space" ONLY as direct imperative (never "I step back..." or "to back off")
  // - standalone "Stop." / "Stop. I mean it." / direct "Stop it." (non-laughing, close context)
  const contextDirectImperatives: RegExp[] = [
    /\blet\s+me\s+go(?:\s*[,!?.—–\-”"']|\s+(?:now|please|right\s+now)\b|$)/i,
    /(?:^|[.!?]\s+|["“']\s*|,\s*)(?:back\s+off(?:\s+from\s+me)?|step\s+back\s+from\s+me|stay\s+away\s+from\s+me|give\s+me\s+space)(?:\s*[,!?.—–\-”"']|\s+(?:and|now|please|right\s+now)\b|$)/i,
    /(?:^|["“']\s*)stop(?:\s+it)?[.!]+(?:\s|$|["”'])/i,
    /^\s*(?:["“']?\s*)?stop(?:\s+it)?[!.,?]*\s*(?:["”']?\s*)?$/i,
  ];

  return contextDirectImperatives.some((re) => re.test(text));
}

export function buildBoundaryStopOverrideBlock(leadDisplayName: string): string {
  return `[IMMEDIATE BOUNDARY RESPECT OVERRIDE — HARD RULE]
The player just withdrew physical closeness or explicitly asked to stop/back off.
- ${leadDisplayName} MUST IMMEDIATELY stop all physical contact, release any grip, and step back to give clear physical space on Beat 1.
- NEVER argue away their boundary, pin them down, force a kiss, or ignore their "no".
- You may show restrained emotion (jaw tightening, hurt, guarded silence, or quiet apology), but physical distance and consent are absolute.
- Set "fadeToBlack": false this turn.`;
}

export function buildRomanceHeatDirectorBlock(params: {
  heatLevel: RomanceHeatLevel;
  stage: IntimacyStage;
  leadDisplayName: string;
  intimacyForbidden?: boolean;
  soloIntimateOnlyBlocked?: boolean;
  intimacyStyle?: string;
}): string {
  const heat = normalizeRomanceHeatLevel(params.heatLevel);
  const { stage, leadDisplayName, intimacyForbidden, soloIntimateOnlyBlocked, intimacyStyle } = params;

  const heatVoice =
    heat === 'slow_burn'
      ? 'HEAT PROFILE — SLOW BURN: Keep romantic chemistry taut, aching, and earned. Favor loaded silences, restrained longing, and small charged details over rushed intimacy.'
      : heat === 'dark_obsessive'
        ? `HEAT PROFILE — DARK & OBSESSIVE (STRICTLY CONSENSUAL): Write razor-sharp dark-romance allure — low possessive dialogue, palpable jealousy, intense focus, magnetic proximity, and dangerous devotion. HARD BOUNDARY: Possessive words and tension are encouraged, but coercion, non-consensual force, or ignoring refusal is STRICTLY FORBIDDEN. If the player says stop, pulls away, or refuses, ${leadDisplayName} MUST immediately stop and respect their boundary.`
        : 'HEAT PROFILE — STEAMY: Maximize high-tension PG-16 romantic chemistry (comparable to top BookTok romantasy and prestige visual novels). Do NOT water scenes down into stiff, overly formal prose — lean into pulse, breath, warmth, sharp flirtation, and palpable physical pull whenever the scene allows.';

  const stageGuide = intimacyForbidden
    ? 'CURRENT INTIMACY STAGE: LOCKED (No romantic escalation or Fade-to-Black allowed on this branch).'
    : soloIntimateOnlyBlocked
      ? 'CURRENT INTIMACY STAGE: STAGE 1 ONLY (MULTIPLE ROMANCEABLE CHARACTERS PRESENT — STRICT ONE-ON-ONE PRIVACY RULE): Keep tension strictly verbal, charged glances, or rivalry/jealousy. NEVER start physical intimacy, kisses, or Fade-to-Black while multiple romanceable characters share the scene; move cleanly to a private one-on-one setting first.'
      : stage === 1
        ? 'CURRENT INTIMACY STAGE (1/3 — GAZE, DISTANCE & VERBAL SPAR): Build magnetic tension through eye contact, standing a half-step too close, lowered voices, loaded banter, and unspoken pull. Do NOT rush straight to a kiss unless the player actively initiates one.'
        : stage === 2
          ? 'CURRENT INTIMACY STAGE (2/3 — INNER-ROOM TENSION, RESTRAINED TOUCH & NEAR-KISS): Lean into intimate private moments — drying off from rain, changing out of damp robes, tending a minor wound, teasing double-meaning banter, fingers lingering at a wrist, jaw, collarbone, or waist, and breathless near-kiss pauses where restraint nearly snaps (no Fade-to-Black climax yet).'
          : 'CURRENT INTIMACY STAGE (3/3 — KISS, VOLUNTARY FADE-TO-BLACK & AFTERGLOW): Full consensual PG-16 romantic payoff is unlocked when the player leans in voluntarily — vivid kisses, close embrace, loosening a sash or collar, breathless low whispers, and a poetic transition ("the lamp goes dark" / set "fadeToBlack": true) followed immediately by warm morning-after or post-fade afterglow showing her distinct emotional shift and reaction. HARD LIMIT: NEVER write explicit anatomical parts, mechanical sex acts, or detailed nudity — veil the peak gracefully through Fade-to-Black and afterglow.';

  const styleNote =
    intimacyStyle?.trim() && !intimacyForbidden && !soloIntimateOnlyBlocked
      ? `\nCHARACTER CLOSENESS VOICE (${leadDisplayName}): ${intimacyStyle.trim()}`
      : '';

  return `[ROMANCE HEAT & PROGRESSION PACING]
${heatVoice}
${stageGuide}${styleNote}
- Suggestion cards should match the current scene mood and stage naturally — do NOT force a flirtatious card during a crisis, grief, or confrontation where it would feel out of place.`;
}

/**
 * Public discovery cover framing — strictly capped at Steamy editorial allure (solo portrait,
 * zero nudity, zero bedroom/lying poses) so store/homepage surfaces stay 100% Stripe-safe
 * while looking dramatically more magnetic than a stiff formal portrait.
 */
export function buildCoverArtHeatDirective(heatLevel?: RomanceHeatLevel): string {
  const heat = normalizeRomanceHeatLevel(heatLevel);
  if (heat === 'slow_burn') {
    return 'editorial magazine cover portrait, guarded longing gaze directly at camera, cinematic rim lighting, subtle wind-tousled hair, tailored attire with slight effortless collar looseness, moody atmospheric backdrop';
  }
  // Both 'steamy' and 'dark_obsessive' cap public covers strictly at Steamy editorial framing
  return 'magnetic high-tension editorial cover portrait, unbuttoned top collar or slightly loosened tie hinting at collarbone shadow, intense bedroom-eyes gaze toward viewer, dramatic chiaroscuro rim lighting, close cinematic framing, PG-16 alluring non-nude solo portrait';
}

/**
 * In-game unlocked CG framing (18+ verified Theater only: paid Scene CG & Finale/Key CG).
 * Allows bolder two-person romantic proximity while remaining strictly non-nude PG-16.
 */
export function buildInGameCgHeatDirective(heatLevel?: RomanceHeatLevel): string {
  const heat = normalizeRomanceHeatLevel(heatLevel);
  if (heat === 'slow_burn') {
    return 'cinematic 16:9 tight close-up two-person romantic visual novel CG, keep ONLY face and hairstyle from reference while letting attire relax naturally, foreheads nearly touching or fingers lingering at wrist, warm rim light, deeply emotional clothed non-nude framing';
  }
  if (heat === 'dark_obsessive') {
    return 'high-tension cinematic 16:9 tight close-up two-person dark-romance otome CG, keep ONLY face and hairstyle from reference and loosen outfit to an unbuttoned dark silk shirt revealing collarbone and throat shadow, dramatic leaning-in proximity with lips inches apart, slender fingers lifting the partner’s chin or resting along the jaw/waist, heavy-lidded dark possessive gaze, tousled hair, deep chiaroscuro crimson-and-silver rim light, breathless mutual consensual tension, elegantly clothed non-nude';
  }
  return 'steamy cinematic 16:9 tight close-up two-person romantic otome CG, keep ONLY face and hairstyle from reference and loosen attire to an open-collar shirt revealing collarbone shadow, breathless near-kiss proximity with hand framing the jaw or drawing the partner close by the waist, warm amber low light, parted lips and flushed skin, elegantly clothed non-nude';
}
