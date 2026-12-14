import { z } from 'zod';
import {
  EMOTION_KEYS,
  type WorldChapterBeat,
  type WorldChapterConfig,
  type WorldChapterDerivedFlagRule,
  type WorldChapterEventRule,
  type WorldCharacterConfig,
  type WorldConfig,
  type WorldEndingConfig,
  type WorldStatConfig,
} from '@/db/schema';

/**
 * The shape of a story file: what Studio saves, and what creators submit.
 * Every object is strict: a misspelled field is reported instead of being silently ignored by the engine.
 */

const text = z.string().trim().min(1, 'must not be empty');
const flagMap = z.record(z.union([z.string(), z.boolean()]));
const statRules = z.record(
  z.union([z.number(), z.object({ min: z.number().optional(), max: z.number().optional() }).strict()])
);
const flagCount = z
  .object({ keys: z.array(text).min(1), min: z.number().int().optional(), max: z.number().int().optional() })
  .strict();
const timeOfDay = z.enum(['day', 'dusk', 'night']);

const conditions = {
  whenFlags: flagMap.optional(),
  forbidFlags: flagMap.optional(),
  requireStats: statRules.optional(),
  requireBonds: statRules.optional(),
  flagCount: flagCount.optional(),
  minEvidenceCount: z.number().optional(),
  maxEvidenceCount: z.number().optional(),
};

const revealCondition = z
  .object({
    whenFlags: flagMap.optional(),
    forbidFlags: flagMap.optional(),
    minChapter: z.number().int().min(1).optional(),
    requireStats: statRules.optional(),
    requireBonds: statRules.optional(),
    flagCount: flagCount.optional(),
  })
  .strict();

const memoryCard = z
  .object({
    badgeLabel: z.string().optional(),
    title: text,
    tagline: text,
    prose: text,
    cgR2Key: z.string().optional(),
    reciprocalPrompt: z.string().optional(),
    triggerOnIntimateFade: z.boolean().optional(),
  })
  .strict();

const secretEntry = z
  .object({
    id: text,
    fact: text,
    knownBy: z.array(text),
    spoilerTerms: z.array(text).optional(),
    safeTruths: z.array(text.max(240)).max(3).optional(),
    revealWhen: revealCondition.optional(),
    revealScope: z.enum(['global', 'pair']).optional(),
    memoryCard: memoryCard.optional(),
  })
  .strict();

const bondStage = z
  .object({
    level: z.number().int(),
    label: text,
    behaviorPrompt: text,
    requireFlags: flagMap.optional(),
    requireAnyFlags: z.array(text).optional(),
  })
  .strict();

const bondConfig = z
  .object({
    min: z.number().int(),
    max: z.number().int(),
    initial: z.number().int(),
    maxPositiveStepPerTurn: z.number().int().min(1).optional(),
    maxPositiveStepPerChapter: z.number().int().min(1).optional(),
    allowCrossPhaseIcebreaker: z.boolean().optional(),
    stages: z.array(bondStage),
  })
  .strict();

const chapterEnterCondition = z
  .object({
    whenFlags: flagMap.optional(),
    forbidFlags: flagMap.optional(),
    requireStats: statRules.optional(),
    requireBonds: statRules.optional(),
    flagCount: flagCount.optional(),
  })
  .strict();

const suggestion = z
  .object({
    kind: z.enum(['dialogue', 'action', 'thought', 'defiant', 'tender', 'scheming', 'choice']),
    tone: z.string().optional(),
    text,
  })
  .strict();

const character = z
  .object({
    id: text,
    name: text,
    alias: z.string().optional(),
    role: text,
    age: z.string().optional(),
    persona: text,
    publicBio: z.string().optional(),
    exampleDialogue: z.string().optional(),
    greeting: z.string(),
    // Supporting cast may have no picture yet: players then see their initial
    coverR2Key: z.string(),
    faceRefR2Key: z.string().optional(),
    sprites: z.object(Object.fromEntries(EMOTION_KEYS.map((k) => [k, z.string().optional()]))).strict(),
    hiddenNameAlias: z.string().optional(),
    revealNameWhen: revealCondition.optional(),
    romanceable: z.boolean().optional(),
    bondConfig: bondConfig.optional(),
    heatLevel: z.enum(['slow_burn', 'steamy', 'dark_obsessive']).optional(),
    intimacyStyle: z.string().optional(),
  })
  .strict();

const stat = z
  .object({
    id: text,
    label: text,
    min: z.number(),
    max: z.number(),
    initial: z.number(),
    color: text,
    role: z.enum(['closeness', 'tension', 'other']).optional(),
    brackets: z
      .array(z.object({ min: z.number(), max: z.number(), label: text, levelPrompt: text }).strict())
      .optional(),
  })
  .strict();

const ending = z
  .object({
    id: text,
    title: text,
    rarity: z.enum(['N', 'R', 'SR', 'SSR']),
    category: z.enum(['main', 'bad']).optional(),
    routeCharacterId: z.string().optional(),
    summary: text,
    hint: z.string().optional(),
    terminal: z.boolean().optional(),
    cgR2Key: z.string().optional(),
    cgCaption: z.string().optional(),
    trigger: z
      .object({
        minTurn: z.number().int().optional(),
        minChapter: z.number().int().optional(),
        flagCount: flagCount.optional(),
        minEvidenceCount: z.number().optional(),
        maxEvidenceCount: z.number().optional(),
        requireStats: statRules.optional(),
        requireBonds: statRules.optional(),
        whenFlags: flagMap.optional(),
        requireFlags: flagMap.optional(),
        forbidFlags: flagMap.optional(),
      })
      .strict(),
  })
  .strict();

const opening = z
  .object({
    id: text,
    title: text,
    place: text,
    clock: text,
    timeOfDay: timeOfDay.optional(),
    weather: text,
    bgR2Key: z.string().optional(),
    narration: text,
    suggestions: z.array(suggestion),
  })
  .strict();

const beat = z
  .object({
    id: text,
    summary: text,
    requiredQuote: z.string().optional(),
    place: z.string().optional(),
    isKeyChoice: z.boolean().optional(),
    isSevere: z.boolean().optional(),
    required: z.boolean().optional(),
    minChapterTurn: z.number().int().min(1).optional(),
    ...conditions,
  })
  .strict();

const event = z
  .object({
    id: text,
    description: text,
    recapLine: z.string().optional(),
    deltas: z.record(z.number()).optional(),
    bondDeltas: z.record(z.number()).optional(),
    setFlags: flagMap.optional(),
    lockRouteCharacterId: z.string().optional(),
    unlockMemoryCardId: z.string().optional(),
    deferredUntilChapter: z.number().int().optional(),
    clearDeferredSourceEvent: z.string().optional(),
    completesBeatId: z.string().optional(),
    requiresCompletedBeatId: z.string().optional(),
    requireEvidenceQuote: z.boolean().optional(),
    isKeyChoice: z.boolean().optional(),
    oneTime: z.boolean().optional(),
    exclusiveGroup: z.string().optional(),
    exclusivePriority: z.number().optional(),
    triggersBadEndId: z.string().optional(),
    triggersEndingId: z.string().optional(),
    warningLine: z.string().optional(),
    choiceSuggestion: suggestion.optional(),
    ...conditions,
  })
  .strict();

const derivedFlag = z
  .object({
    flagKey: text,
    evaluateAtTurn: z.number().int().min(1).optional(),
    trueValue: z.union([z.string(), z.boolean()]),
    falseValue: z.union([z.string(), z.boolean()]),
    requireStats: statRules.optional(),
    requireBonds: statRules.optional(),
    whenFlags: flagMap.optional(),
    requireFlags: flagMap.optional(),
    forbidFlags: flagMap.optional(),
    flagCount: flagCount.optional(),
    minEvidenceCount: z.number().optional(),
    maxEvidenceCount: z.number().optional(),
  })
  .strict();

const chapter = z
  .object({
    id: text,
    number: z.number().int().min(1),
    title: text,
    enterWhen: chapterEnterCondition.optional(),
    routeCharacterId: z.string().optional(),
    timeSpan: text,
    defaultPlace: text,
    defaultClock: text,
    defaultWeather: z.string().optional(),
    defaultTimeOfDay: timeOfDay.optional(),
    defaultBgR2Key: z.string().optional(),
    allowedPlaces: z.array(text).optional(),
    castCharacterIds: z.array(text).optional(),
    initialPresentCharacterIds: z.array(text).optional(),
    castInScene: z.string().optional(),
    minTurnsInChapter: z.number().int().min(1).optional(),
    targetTurns: z.number().int().min(1).optional(),
    keyChoiceTurnPush: z.number().int().min(1).optional(),
    maxTurnsInChapter: z.number().int().min(1).optional(),
    goal: text,
    keyEvent: text,
    chapterHook: text,
    openingProse: z.string().optional(),
    openingProseByFlag: z.array(z.object({ whenFlags: flagMap, prose: text }).strict()).optional(),
    openingSuggestions: z.array(suggestion).optional(),
    chapterHookProse: z.string().optional(),
    immediateAdvanceOnTrigger: z.boolean().optional(),
    derivedFlags: z.array(derivedFlag).optional(),
    forbidIntimacyWhenFlags: z.array(flagMap).optional(),
    closingProseByFlag: z
      .array(
        z
          .object({ whenFlags: flagMap, prose: text, skipIfMentionedKeywords: z.array(z.string()).optional() })
          .strict()
      )
      .optional(),
    conditionalNotes: z.array(z.object({ ...conditions, note: text }).strict()).optional(),
    stopTriggerPhrases: z.array(text).optional(),
    nextChapterTeaser: z.string().optional(),
    evasionRules: z.string().optional(),
    unlockBackstageTruth: z.boolean().optional(),
    beats: z.array(beat).optional(),
    events: z.array(event).optional(),
    passiveFallback: z
      .object({
        setFlags: flagMap.optional(),
        note: text,
        recapLine: z.string().optional(),
        endingId: z.string().optional(),
      })
      .strict()
      .optional(),
    passiveFallbackByFlag: z
      .array(
        z
          .object({ whenFlags: flagMap, setFlags: flagMap.optional(), note: text, recapLine: z.string().optional() })
          .strict()
      )
      .optional(),
    keyCgR2Key: z.string().optional(),
    keyCgCaption: z.string().optional(),
    keyCgTriggerBeatId: z.string().optional(),
    keyCgVariants: z
      .array(
        z.object({ whenFlags: flagMap, r2Key: text, caption: text, triggerBeatId: z.string().optional() }).strict()
      )
      .optional(),
    keyChoiceHint: z.string().optional(),
    flagHints: z.array(z.object({ key: text, description: text }).strict()).optional(),
    allowIntimateClimax: z.boolean().optional(),
    isFinale: z.boolean().optional(),
  })
  .strict();

export const worldConfigSchema = z
  .object({
    audience: z.enum(['for_her', 'for_him', 'all']).optional(),
    coverR2Key: z.string().optional(),
    setting: z
      .object({
        era: z.string().optional(),
        genre: z.string().optional(),
        missingThings: z.array(z.string()).optional(),
        artStyleId: z.string().optional(),
        heatLevel: z.enum(['slow_burn', 'steamy', 'dark_obsessive']).optional(),
        soloIntimateOnly: z.boolean().optional(),
      })
      .strict()
      .optional(),
    playerRole: z
      .object({
        label: text.max(80),
        pronouns: z.enum(['she/her', 'he/him', 'they/them', 'any']),
        defaultName: z.string().max(40).optional(),
        appearance: z.string().max(300).optional(),
      })
      .strict()
      .optional(),
    characters: z.array(character).min(1, 'needs at least one character'),
    stats: z.array(stat).min(1, 'needs at least one stat'),
    endings: z.array(ending).min(1, 'needs at least one ending'),
    lorebook: z.array(
      z
        .object({ id: z.string().optional(), title: z.string().optional(), keys: z.array(text).min(1), content: text })
        .strict()
    ),
    opening,
    openings: z.array(opening).optional(),
    scenes: z.array(z.object({ place: text, bgR2Key: text }).strict()).optional(),
    chapters: z.array(chapter).optional(),
    secrets: z.array(secretEntry).optional(),
    backstageTruth: z.string().optional(),
    globalEvents: z.array(event).optional(),
    flagRecapLabels: z.record(z.string()).optional(),
    reviews: z.array(z.any()).optional(),
    metrics: z.any().optional(),
  })
  .strict();

export const storyFileSchema = z
  .object({
    title: text.max(80),
    tagline: text.max(140),
    synopsis: text.max(1200),
    tags: z.array(text).min(1).max(8),
    config: worldConfigSchema,
  })
  .strict();

export interface StoryFile {
  title: string;
  tagline: string;
  synopsis: string;
  tags: string[];
  config: WorldConfig;
}

/**
 * Strips player-earned fields (`reviews` and `metrics`) from a WorldConfig
 * so creators can never forge play counts or ratings on import, POST, PATCH, or export.
 */
export function stripProtectedConfigFields(config: WorldConfig): WorldConfig {
  const clean: WorldConfig = { ...config };
  delete clean.reviews;
  delete clean.metrics;
  return clean;
}

/**
 * Builds a clean, re-importable `.story.json` object without `reviews` or `metrics`.
 */
export function buildExportableStoryFile(params: {
  title: string;
  tagline: string;
  synopsis: string;
  tags: string[];
  config: WorldConfig;
}): StoryFile {
  return {
    title: params.title.trim(),
    tagline: params.tagline.trim(),
    synopsis: params.synopsis.trim(),
    tags: [...params.tags],
    config: stripProtectedConfigFields(params.config),
  };
}

/**
 * Compile-time guard: adding or renaming a field in db/schema.ts without updating this file fails `npm run typecheck`,
 * so the checker can never lag behind the engine.
 */
type SameKeys<A, B> = [keyof A] extends [keyof B] ? ([keyof B] extends [keyof A] ? true : never) : never;
export const SCHEMA_IN_SYNC: [
  SameKeys<WorldConfig, z.infer<typeof worldConfigSchema>>,
  SameKeys<WorldCharacterConfig, z.infer<typeof character>>,
  SameKeys<WorldStatConfig, z.infer<typeof stat>>,
  SameKeys<WorldEndingConfig, z.infer<typeof ending>>,
  SameKeys<WorldEndingConfig['trigger'], z.infer<typeof ending>['trigger']>,
  SameKeys<WorldChapterConfig, z.infer<typeof chapter>>,
  SameKeys<WorldChapterBeat, z.infer<typeof beat>>,
  SameKeys<WorldChapterEventRule, z.infer<typeof event>>,
  SameKeys<WorldChapterDerivedFlagRule, z.infer<typeof derivedFlag>>,
] = [true, true, true, true, true, true, true, true, true];
