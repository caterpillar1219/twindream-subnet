export const EMOTION_KEYS = [
  'neutral',
  'happy',
  'sad',
  'angry',
  'blush',
  'intense',
  'yearning',
  'surprised',
] as const;

export type EmotionKey = (typeof EMOTION_KEYS)[number];

export type SuggestionKind =
  | 'dialogue'
  | 'action'
  | 'thought'
  | 'defiant'
  | 'tender'
  | 'scheming'
  | 'choice';

export interface SuggestedReplyItem {
  kind: SuggestionKind;
  tone?: string;
  text: string;
}

export interface StatLevelBracket {
  min: number;
  max: number;
  label: string;
  levelPrompt: string;
}

export interface CharacterBondStage {
  /** Discrete bond tier (e.g. -2..4 or 0..4). */
  level: number;
  label: string;
  /** Behavioral direction for the AI at this bond stage. */
  behaviorPrompt: string;
  /** Plot flags that MUST all match before the character can reach this stage. */
  requireFlags?: Record<string, string | boolean>;
  /** At least one of these boolean/string flags must be truthy before reaching this stage. */
  requireAnyFlags?: string[];
}

export interface CharacterBondConfig {
  min: number;
  max: number;
  initial: number;
  /** Maximum positive bond steps allowed in a single turn (default 1). */
  maxPositiveStepPerTurn?: number;
  /** Optional maximum total positive bond steps allowed across an entire chapter/scene. */
  maxPositiveStepPerChapter?: number;
  /**
   * When true alongside `maxPositiveStepPerChapter`, characters still in the icebreaker tier (`bond < 2`)
   * may gain +1 in the daytime phase (`day`/`dusk`) and +1 in the nighttime phase (`night`) of the same
   * chapter — never twice in the same phase, and strictly capped at `maxPositiveStepPerChapter` once `bond >= 2`.
   */
  allowCrossPhaseIcebreaker?: boolean;
  stages: CharacterBondStage[];
}

export interface WorldCharacterConfig {
  id: string;
  name: string;
  alias?: string;
  role: string;
  age?: string; // Strictly "18+" fictional adult string, e.g. "26" or "Immortal (Adult)"
  persona: string;
  /** Optional spoiler-free public bio shown on story detail and character roster panels. */
  publicBio?: string;
  exampleDialogue?: string;
  greeting: string;
  coverR2Key: string;
  faceRefR2Key?: string;
  sprites: Partial<Record<EmotionKey, string>>;
  /** Optional public mask/alias shown before the character's true `name` is revealed via `revealNameWhen`. */
  hiddenNameAlias?: string;
  /** Standard condition object controlling when this character's true `name` becomes known. */
  revealNameWhen?: SecretRevealCondition;
  /** Marks this character as an independent romanceable route target (>=2 activates multi-route mode). */
  romanceable?: boolean;
  /** Optional discrete bond ladder with milestone flag gates (anti-sweet-talk farming). */
  bondConfig?: CharacterBondConfig;
  /** Optional per-character Romance Heat override (falls back to `config.setting.heatLevel`). */
  heatLevel?: RomanceHeatLevel;
  /** Optional per-character PG-16 intimacy & closeness voice/temperament guide. */
  intimacyStyle?: string;
}

/** Reuses the engine's standard condition fields (`whenFlags`, `forbidFlags`, `minChapter`, `requireStats`, `requireBonds`, `flagCount`). */
export interface SecretRevealCondition {
  whenFlags?: Record<string, string | boolean>;
  forbidFlags?: Record<string, string | boolean>;
  minChapter?: number;
  requireStats?: Record<string, number | EndingStatBound>;
  requireBonds?: Record<string, number | EndingStatBound>;
  flagCount?: FlagCountCondition;
}

/** Author-written collectible memory card triggered when a secret unlocks (e.g. after a PG-16 Fade-to-Black beat). */
export interface WorldSecretMemoryCard {
  /** Custom card badge label (defaults to "Memory Fragment"). */
  badgeLabel?: string;
  title: string;
  tagline: string;
  /** Fixed hand-crafted memory passage shown to the player upon unlock. */
  prose: string;
  cgR2Key?: string;
  /** Optional reciprocal insight injected for the character(s) on the following turn. */
  reciprocalPrompt?: string;
  /**
   * When true, this collectible card unlocks automatically (at most 1 per turn, in declaration order)
   * when a solo PG-16 intimate Fade-to-Black occurs with a character in `knownBy` and `revealWhen` is met.
   */
  triggerOnIntimateFade?: boolean;
}

/** Per-character knowledge boundary entry. When `config.secrets` is non-empty, it takes over from legacy `backstageTruth`. */
export interface WorldSecretEntry {
  id: string;
  /** Plain-English secret fact (<= 400 chars). */
  fact: string;
  /** Character IDs who know this secret before reveal (empty = nobody in scene knows yet). */
  knownBy: string[];
  /** Terms/phrases that must NOT appear in output or pre-reveal author text before `revealWhen` is satisfied. */
  spoilerTerms?: string[];
  /**
   * 1–3 ordered canonical truths characters who know this secret may share when pressed
   * BEFORE `revealWhen` is satisfied (never containing `spoilerTerms`), preventing empty deflection or confabulation.
   */
  safeTruths?: string[];
  /** Standard condition object controlling when this secret is revealed. */
  revealWhen?: SecretRevealCondition;
  /** `"global"` (default): revealed to everyone; `"pair"`: revealed ONLY to `knownBy` + the player (hidden from third parties). */
  revealScope?: 'global' | 'pair';
  /** Optional collectible memory card rendered in the theater stream & Codex when unlocked. */
  memoryCard?: WorldSecretMemoryCard;
}

export interface WorldStatConfig {
  id: string;
  label: string;
  min: number;
  max: number;
  initial: number;
  color: string;
  /** What a rise means, so the engine never depends on the stat's name ("Affection", "Trust", "Credit Score"...). */
  role?: 'closeness' | 'tension' | 'other';
  brackets?: StatLevelBracket[];
}

export interface EndingStatBound {
  min?: number;
  max?: number;
}

/** Explicit declarative flag-count gate (zero hidden naming conventions like `proof_`). */
export interface FlagCountCondition {
  /** Story flag keys to count whenever their value is strictly `true`. */
  keys: string[];
  min?: number;
  max?: number;
}

export interface WorldChapterFlagHint {
  key: string;
  description: string;
}

export interface WorldChapterBeat {
  id: string;
  summary: string;
  requiredQuote?: string;
  /** Optional stage location where this beat takes place; locked before `minChapterTurn` if not already used by an unlocked beat. */
  place?: string;
  isKeyChoice?: boolean;
  isSevere?: boolean;
  required?: boolean;
  minChapterTurn?: number;
  whenFlags?: Record<string, string | boolean>;
  forbidFlags?: Record<string, string | boolean>;
  requireStats?: Record<string, number | EndingStatBound>;
  requireBonds?: Record<string, number | EndingStatBound>;
  flagCount?: FlagCountCondition;
  minEvidenceCount?: number;
  maxEvidenceCount?: number;
}

export interface WorldChapterEventRule {
  id: string;
  description: string;
  recapLine?: string;
  deltas?: Record<string, number>;
  /** Per-character bond tier deltas (subject to anti-farming single-turn cap and milestone flag gates). */
  bondDeltas?: Record<string, number>;
  setFlags?: Record<string, string | boolean>;
  /** Optional route lock: locks the session onto this romanceable character ID when triggered. */
  lockRouteCharacterId?: string;
  /** Optional secret ID whose `memoryCard` unlocks immediately when this event fires. */
  unlockMemoryCardId?: string;
  deferredUntilChapter?: number;
  clearDeferredSourceEvent?: string;
  completesBeatId?: string;
  requiresCompletedBeatId?: string;
  requireEvidenceQuote?: boolean;
  isKeyChoice?: boolean;
  oneTime?: boolean;
  exclusiveGroup?: string;
  exclusivePriority?: number;
  triggersBadEndId?: string;
  /** Optional main ending ID unlocked when this finale key-choice event resolves cleanly. */
  triggersEndingId?: string;
  warningLine?: string;
  whenFlags?: Record<string, string | boolean>;
  forbidFlags?: Record<string, string | boolean>;
  requireStats?: Record<string, number | EndingStatBound>;
  requireBonds?: Record<string, number | EndingStatBound>;
  flagCount?: FlagCountCondition;
  minEvidenceCount?: number;
  maxEvidenceCount?: number;
  /** Optional creator-authored canonical quick-choice card mapped to this key-choice event (100% zero-coupling, Studio-editable). */
  choiceSuggestion?: SuggestedReplyItem;
}

export interface WorldChapterDerivedFlagRule {
  flagKey: string;
  evaluateAtTurn?: number;
  trueValue: string | boolean;
  falseValue: string | boolean;
  requireStats?: Record<string, number | EndingStatBound>;
  requireBonds?: Record<string, number | EndingStatBound>;
  whenFlags?: Record<string, string | boolean>;
  /** Older name for `whenFlags`; both work. */
  requireFlags?: Record<string, string | boolean>;
  forbidFlags?: Record<string, string | boolean>;
  flagCount?: FlagCountCondition;
  minEvidenceCount?: number;
  maxEvidenceCount?: number;
}

export interface DeferredStatDelta {
  unlockChapter: number;
  deltas: Record<string, number>;
  sourceEvent: string;
}

/**
 * Optional L3 Multi-Chapter Story Arc definition (zero-regex, plain-English creator format).
 * Casual 1-minute UGC cards omit this; flagship dramas & Pro Miners use it for 50-60 turn structured epics.
 */
export interface WorldChapterEnterCondition {
  whenFlags?: Record<string, string | boolean>;
  forbidFlags?: Record<string, string | boolean>;
  requireStats?: Record<string, number | EndingStatBound>;
  requireBonds?: Record<string, number | EndingStatBound>;
  flagCount?: FlagCountCondition;
}

export interface WorldChapterConfig {
  id: string;
  number: number;
  title: string;
  /** Optional condition gating entry into this chapter (enables route-specific chapters or skippable side chapters). */
  enterWhen?: WorldChapterEnterCondition;
  /** Optional romanceable character ID this chapter primarily focuses on. */
  routeCharacterId?: string;
  timeSpan: string;
  defaultPlace: string;
  defaultClock: string;
  defaultWeather?: string;
  defaultTimeOfDay?: 'day' | 'dusk' | 'night';
  defaultBgR2Key?: string;
  allowedPlaces?: string[];
  castCharacterIds?: string[];
  /** Optional subset of `castCharacterIds` physically present in the opening scene of this chapter. */
  initialPresentCharacterIds?: string[];
  castInScene?: string;
  minTurnsInChapter?: number;
  targetTurns?: number;
  keyChoiceTurnPush?: number;
  maxTurnsInChapter?: number;
  goal: string;
  keyEvent: string;
  chapterHook: string;
  openingProse?: string;
  openingProseByFlag?: Array<{
    whenFlags: Record<string, string | boolean>;
    prose: string;
  }>;
  openingSuggestions?: SuggestedReplyItem[];
  chapterHookProse?: string;
  immediateAdvanceOnTrigger?: boolean;
  derivedFlags?: WorldChapterDerivedFlagRule[];
  forbidIntimacyWhenFlags?: Array<Record<string, string | boolean>>;
  closingProseByFlag?: Array<{
    whenFlags: Record<string, string | boolean>;
    prose: string;
    skipIfMentionedKeywords?: string[];
  }>;
  conditionalNotes?: Array<{
    whenFlags?: Record<string, string | boolean>;
    forbidFlags?: Record<string, string | boolean>;
    requireStats?: Record<string, number | EndingStatBound>;
    requireBonds?: Record<string, number | EndingStatBound>;
    flagCount?: FlagCountCondition;
    minEvidenceCount?: number;
    maxEvidenceCount?: number;
    note: string;
  }>;
  stopTriggerPhrases?: string[];
  nextChapterTeaser?: string;
  evasionRules?: string;
  unlockBackstageTruth?: boolean;
  beats?: WorldChapterBeat[];
  events?: WorldChapterEventRule[];
  passiveFallback?: {
    setFlags?: Record<string, string | boolean>;
    note: string;
    recapLine?: string;
    /** Optional finale ending ID when a finale chapter reaches max turns without a choice. */
    endingId?: string;
  };
  passiveFallbackByFlag?: Array<{
    whenFlags: Record<string, string | boolean>;
    setFlags?: Record<string, string | boolean>;
    note: string;
    recapLine?: string;
  }>;
  keyCgR2Key?: string;
  keyCgCaption?: string;
  keyCgTriggerBeatId?: string;
  keyCgVariants?: Array<{
    whenFlags: Record<string, string | boolean>;
    r2Key: string;
    caption: string;
    triggerBeatId?: string;
  }>;
  keyChoiceHint?: string;
  flagHints?: WorldChapterFlagHint[];
  allowIntimateClimax?: boolean;
  isFinale?: boolean;
}

export interface WorldEndingConfig {
  id: string;
  title: string;
  rarity: 'N' | 'R' | 'SR' | 'SSR';
  category?: 'main' | 'bad';
  /** Optional romanceable character ID for route-grouped ending galleries and reachability checks. */
  routeCharacterId?: string;
  summary: string;
  hint?: string;
  terminal?: boolean;
  /** Optional dedicated Ending Key CG unlocked automatically when this ending triggers. */
  cgR2Key?: string;
  cgCaption?: string;
  trigger: {
    minTurn?: number;
    minChapter?: number;
    flagCount?: FlagCountCondition;
    minEvidenceCount?: number;
    maxEvidenceCount?: number;
    requireStats?: Record<string, number | EndingStatBound>;
    requireBonds?: Record<string, number | EndingStatBound>;
    whenFlags?: Record<string, string | boolean>;
    /** Older name for `whenFlags`; both work. */
    requireFlags?: Record<string, string | boolean>;
    forbidFlags?: Record<string, string | boolean>;
  };
}

export interface LorebookEntry {
  id?: string;
  title?: string;
  keys: string[];
  content: string;
}

export interface OpeningDoorConfig {
  id: string;
  title: string;
  place: string;
  clock: string;
  timeOfDay?: 'day' | 'dusk' | 'night';
  weather: string;
  bgR2Key?: string;
  narration: string;
  suggestions: SuggestedReplyItem[];
}

export interface WorldReviewItem {
  id: string;
  authorName: string;
  turnsPlayed: number;
  highestEndingRarity?: 'N' | 'R' | 'SR' | 'SSR';
  content: string;
  createdAt: string;
}

export interface WorldMetricsSnapshot {
  impressions?: number;
  plays?: number;
  likes?: number;
  retentionRate?: number;
}

export type RomanceHeatLevel = 'slow_burn' | 'steamy' | 'dark_obsessive';

export type WorldAudience = 'for_her' | 'for_him' | 'all';

export type ResolvedPlayerPronouns = 'she/her' | 'he/him' | 'they/them';
export type PlayerPronouns = ResolvedPlayerPronouns | 'any';

/** Defines who the player plays as and what pronouns the story uses (or `"any"` for player choice). */
export interface WorldPlayerRoleConfig {
  /** Short role description, e.g. "the heiress" or "the archivist". */
  label: string;
  pronouns: PlayerPronouns;
  /** Optional canonical default protagonist name for pre-launch persona setup. */
  defaultName?: string;
  /**
   * Optional canonical protagonist appearance for fixed-protagonist stories whose CGs
   * depict the player character (keeps AI prose visually consistent with static CG artwork).
   */
  appearance?: string;
}

/** The story's own world rules. The engine must never assume an era, genre or technology level by itself. */
export interface WorldSettingConfig {
  /** Time and place in plain words, e.g. "Present-day Singapore" or "A gothic empire before electricity". */
  era?: string;
  /** e.g. "modern city romance", "dark romantasy". */
  genre?: string;
  /** Things that do not exist in this world, in plain words, e.g. ["phone", "car"]. Empty = no limits. */
  missingThings?: string[];
  /** Default look for scene pictures (id from LIGHTING_STYLE_PRESETS). */
  artStyleId?: string;
  /** Romance heat & tension level chosen by the creator (default: "steamy"). */
  heatLevel?: RomanceHeatLevel;
  /** When true (recommended for multi-route stories), blocks intimacy whenever >=2 romanceable characters share the scene. */
  soloIntimateOnly?: boolean;
}

export interface WorldConfig {
  audience?: WorldAudience;
  /** Optional story-level cover image (e.g. group key art for multi-route stories); falls back to characters[0].coverR2Key. */
  coverR2Key?: string;
  setting?: WorldSettingConfig;
  playerRole?: WorldPlayerRoleConfig;
  characters: WorldCharacterConfig[];
  stats: WorldStatConfig[];
  endings: WorldEndingConfig[];
  lorebook: LorebookEntry[];
  opening: OpeningDoorConfig;
  openings?: OpeningDoorConfig[];
  /** One picture per place, so the background follows the story when a chapter moves around. */
  scenes?: Array<{ place: string; bgR2Key: string }>;
  chapters?: WorldChapterConfig[];
  /** Structured per-character knowledge boundaries; takes over from legacy `backstageTruth` when non-empty. */
  secrets?: WorldSecretEntry[];
  backstageTruth?: string;
  globalEvents?: WorldChapterEventRule[];
  flagRecapLabels?: Record<string, string>;
  reviews?: WorldReviewItem[];
  metrics?: WorldMetricsSnapshot;
}

export interface PlayerPersonaProfile {
  name: string;
  pronouns?: ResolvedPlayerPronouns;
  appearance?: string;
  traits: string[]; // Reactive traits e.g. ["Sharp-tongued", "Guarded"]
}

export interface InnerThoughtFragment {
  id: string;
  turnNumber: number;
  characterName: string;
  surfaceContext: string;
  hiddenThought: string;
  diaryLine: string;
  createdAt: string;
}

export interface SessionSceneState {
  place: string;
  clock: string;
  weather: string;
  timeOfDay?: 'day' | 'dusk' | 'night';
  bgR2Key?: string;
  emotion: EmotionKey;
  /** Persisted character.id currently standing on the visual stage for deterministic refresh/rewind. */
  stageCharacterId?: string;
  /** Character IDs physically present in the current scene (subset of chapter cast; restored on rewind). */
  presentCharacterIds?: string[];
}

export interface SessionState {
  doorId: string;
  stats: Record<string, number>;
  unlockedEndings: string[];
  scene: SessionSceneState;
  turnCount: number;
  viewMode: 'vn' | 'compact';
  modelTier: 'lite' | 'pro' | 'master';
  persona: PlayerPersonaProfile;
  innerThoughts: InnerThoughtFragment[];
  autoMemorySummary?: string;
  lastMemoryTurn?: number;
  sameClockTurns?: number;
  sameSceneTurns?: number;
  sameEmotionTurns?: number;
  /** Consecutive empty-stall turns (excludes player-paced lingering and turns with concrete output). */
  stalledTurns?: number;
  /** Per-secret count of ordered `safeTruths` already revealed in this session. */
  revealedSafeTruths?: Record<string, number>;
  /** Remaining turns before the lead may show another `vulnerability` crack (prevents stoic leads from softening too fast). */
  vulnerabilityCooldown?: number;
  /** Chapter index where the prompt already asked the model to deliver the chapter-end hook (prevents asking twice if chapter didn't advance). */
  hookPromptedChapterIndex?: number;
  chapterIndex?: number;
  chapterTurnCount?: number;
  storyFlags?: Record<string, string | boolean>;
  completedBeats?: string[];
  triggeredEvents?: string[];
  badEndWarnings?: Record<string, number>;
  deferredDeltas?: DeferredStatDelta[];
  /** Multi-route per-character bond tiers (keyed by character.id). */
  characterBonds?: Record<string, number>;
  /** Positive bond steps already gained per character in the current chapter (resets on chapter transition). */
  chapterBondGains?: Record<string, number>;
  /** Time-of-day phases ('day' | 'night' | 'both') in which each character gained positive bond this chapter. */
  chapterBondPhases?: Record<string, 'day' | 'night' | 'both'>;
  /** Romanceable / cast character IDs the player has met so far (hides unintroduced routes in UI). */
  metCharacterIds?: string[];
  /** Locked route character ID once a multi-route story passes its route-lock decision. */
  lockedRouteCharacterId?: string;
  /** Per-character boundary-stop cooldown turns remaining (stopping one character does not penalize another). */
  characterBoundaryCooldown?: Record<string, number>;
  /** Secret IDs whose collectible `memoryCard` has been unlocked in this session. */
  unlockedMemoryCards?: string[];
  arcComplete?: boolean;
  arcCompleteKind?: 'chapter_cliffhanger' | 'bad_ending' | 'story_finale';
  arcCompleteTitle?: string;
  arcCompleteSummary?: string;
}

export interface LockedFinalChoice {
  rarity: WorldEndingConfig['rarity'];
  title: string;
  hint: string;
}

export interface UnlockedMemoryCardSnapshot {
  secretId: string;
  badgeLabel: string;
  title: string;
  tagline: string;
  prose: string;
  cgR2Key?: string;
  characterIds: string[];
}

export type TurnInputSource = 'typed' | 'card' | 'edited_card';

export interface TurnMetaSnapshot {
  emotion: EmotionKey;
  speaker?: string;
  /** Persisted character.id displayed on the visual stage for this turn node. */
  stageCharacterId?: string;
  place: string;
  clock: string;
  weather: string;
  timeOfDay?: 'day' | 'dusk' | 'night';
  statDeltas: Record<string, number>;
  statsAfter: Record<string, number>;
  sceneAfter: SessionSceneState;
  suggestions: SuggestedReplyItem[];
  /** True when the active choice cards on this turn lock a romance route and close other routes. */
  isRouteLockChoice?: boolean;
  /** Finale-only: endings in the active final choice group whose conditions were not met (max 3, no choice text). */
  lockedFinalChoices?: LockedFinalChoice[];
  endingId?: string;
  fadeToBlack?: boolean;
  intertitle?: string;
  cgOffer?: string;
  directorNote?: string;
  /** Timeline-scoped automatic memory compaction snapshot anchored to this exact turn node */
  memorySummary?: string;
  memoryTurnCount?: number;
  /** Timeline-scoped L3 chapter & story flag snapshots for deterministic rewind/forking */
  chapterIndexAfter?: number;
  chapterTurnCountAfter?: number;
  storyFlagsAfter?: Record<string, string | boolean>;
  completedBeatsAfter?: string[];
  triggeredEventsAfter?: string[];
  badEndWarningsAfter?: Record<string, number>;
  deferredDeltasAfter?: DeferredStatDelta[];
  characterBondsAfter?: Record<string, number>;
  chapterBondGainsAfter?: Record<string, number>;
  chapterBondPhasesAfter?: Record<string, 'day' | 'night' | 'both'>;
  metCharacterIdsAfter?: string[];
  lockedRouteCharacterIdAfter?: string;
  characterBoundaryCooldownAfter?: Record<string, number>;
  unlockedMemoryCardsAfter?: string[];
  triggeredMemoryCards?: UnlockedMemoryCardSnapshot[];
  /** Self-reported concrete output category for anti-stall pacing (`new_info`, `trade`, `vulnerability`, `interruption`, `plot_advance`, `linger`, `none`). */
  turnOutput?: string;
  stalledTurnsAfter?: number;
  revealedSafeTruthsAfter?: Record<string, number>;
  vulnerabilityCooldownAfter?: number;
  hookPromptedChapterIndexAfter?: number;
  arcCompleteAfter?: boolean;
  chapterTransitionTitle?: string;
  /** How the player submitted this turn (for beta playtest analytics: free typing vs card click). */
  inputSource?: TurnInputSource;
  /** End-to-end milliseconds from turn request start until first prose delta reached the client. */
  ttftMs?: number;
  /** End-to-end milliseconds from turn request start until full turn + DB commit completed. */
  totalTurnMs?: number;
}

export type GemLedgerReason =
  | 'daily_checkin'
  | 'stripe_topup'
  | 'crypto_topup'
  | 'pro_turn'
  | 'scene_image'
  | 'creator_redeem'
  | 'story_draft_deposit';

export type StoryDraftJobStatus =
  | 'generating_outline'
  | 'outline_ready'
  | 'writing_chapters'
  | 'interrupted'
  | 'completed'
  | 'failed';

export interface StoryDraftClueEntry {
  flag: string;
  setInChapter: number;
  setBy: string;
  usedInChapters: number[];
  meaning: string;
}

export interface StoryDraftChapterPlan {
  number: number;
  title: string;
  goal: string;
  keyChoices: string[];
  places: string[];
}

export interface StoryDraftOutline {
  structureId?: string;
  endingMechanismIds?: string[];
  title: string;
  tagline: string;
  synopsis: string;
  tags: string[];
  audience?: WorldAudience;
  setting: WorldSettingConfig;
  playerRole?: WorldPlayerRoleConfig;
  characters: WorldCharacterConfig[];
  stats: WorldStatConfig[];
  endings: WorldEndingConfig[];
  lorebook: LorebookEntry[];
  secrets?: WorldSecretEntry[];
  backstageTruth: string;
  chapters: StoryDraftChapterPlan[];
  clueTable: StoryDraftClueEntry[];
}

export interface StoryDraftLogEntry {
  at: string;
  message: string;
}

export interface StoryDraftState {
  input: {
    premise: string;
    leadName?: string;
    tropes: string[];
    chapterCount: number;
    structureId?: string;
    endingMechanismIds?: string[];
    dialogueTension?: string;
    speechFlavor?: string;
    heatLevel?: RomanceHeatLevel;
    audience?: WorldAudience;
    playerPronouns?: PlayerPronouns;
  };
  outline?: StoryDraftOutline;
  opening?: OpeningDoorConfig;
  scenes?: Array<{ place: string; bgR2Key: string }>;
  writtenChapters: WorldChapterConfig[];
  flagRecapLabels?: Record<string, string>;
  depositChargedGems: number;
  depositRefunded: boolean;
  depositRefundedAt?: string;
  finalReport?: {
    ok: boolean;
    errors: Array<{ level: 'error' | 'warning'; where: string; message: string }>;
    warnings: Array<{ level: 'error' | 'warning'; where: string; message: string }>;
  };
}

