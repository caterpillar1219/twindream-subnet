import type {
  DeferredStatDelta,
  EndingStatBound,
  FlagCountCondition,
  WorldChapterConfig,
  WorldChapterEventRule,
  WorldConfig,
  WorldEndingConfig,
} from '@/db/schema';
import { getActiveCastIdsForChapter } from '@/lib/story/knowledge';
import {
  applyCharacterBondDeltas,
  getInitialCharacterBonds,
  isMultiRouteWorld,
  resolveNextChapterIndex,
} from '@/lib/story/multi-route';
import {
  applyStatDeltas,
  evaluateDerivedFlags,
  evaluateEndingTrigger,
  flagsMatchCondition,
  getActiveKeyChoiceEvents,
  getEligibleEndings,
  getInitialStats,
  hasUndecidedRoute,
  matchesRuleConditions,
  resolveChapterEvents,
} from '@/lib/story/state';

/**
 * Plays a chaptered story thousands of ways without an AI model, using the same rule functions as live play,
 * to find which endings, choices and beats a player can actually get to.
 *
 * Assumptions, chosen to match normal play:
 * - one beat is staged per turn, in order, as soon as its `minChapterTurn` allows;
 * - the player triggers at most one event per turn, and may also just talk;
 * - a key choice can be made once its card would be on screen;
 * - for bond gains, static simulation checks chapter `castCharacterIds` (live play additionally requires the character to be present in the current scene).
 */

type Flags = Record<string, string | boolean>;
type Conditions = {
  whenFlags?: Flags;
  requireFlags?: Flags;
  forbidFlags?: Flags;
  requireStats?: Record<string, number | EndingStatBound>;
  requireBonds?: Record<string, number | EndingStatBound>;
  flagCount?: FlagCountCondition;
  minEvidenceCount?: number;
  maxEvidenceCount?: number;
};

interface Step {
  prev?: Step;
  chapter: number;
  turn: number;
  eventId: string;
}

interface PlayState {
  flags: Flags;
  stats: Record<string, number>;
  bonds: Record<string, number>;
  chapterBondGains: Record<string, number>;
  chapterBondPhases: Record<string, 'day' | 'night' | 'both'>;
  lockedRoute?: string;
  deferred: DeferredStatDelta[];
  triggered: string[];
  beats: string[];
  turn: number;
  totalTurns: number;
  /** Consecutive empty turns inside the current chapter (mirrors live engine's stall unlock at >= 2). */
  stalledTurns: number;
  route?: Step;
}

export interface StoryRoute {
  /** The events that matter on this route, in order. */
  steps: Array<{ chapter: number; turn: number; eventId: string }>;
  stats: Record<string, number>;
  bonds?: Record<string, number>;
  totalTurns: number;
}

export interface ChapterExploration {
  number: number;
  entered: boolean;
  /** Fewest turns in which the chapter can be finished properly (beats done, choice made). Undefined = never. */
  earliestProperEnd?: number;
  /** The chapter ended on its own before any choice was made. */
  endsWithoutChoice?: StoryRoute;
  /** A non-finale chapter with subsequent chapters finished, but no subsequent chapter's enterWhen matched. */
  deadEndNoNextChapter?: StoryRoute;
  /** This finale chapter ran past its last turn without reaching any ending. */
  finaleNeverEnds?: StoryRoute;
  /** Choices after which the remaining required beats never fit before the turn limit. */
  unfinishedAfter: Array<{ choices: string[]; missingBeats: string[]; route: StoryRoute }>;
  /** Key-choice moments that offered only one option. */
  singleOption: Array<{ eventId: string; closeness: number; routeBond?: number; route: StoryRoute }>;
}

export interface StoryExploration {
  endings: Map<string, StoryRoute>;
  availableEvents: Set<string>;
  stagedBeats: Set<string>;
  chapters: ChapterExploration[];
  /** A finale choice that does not give the ending it promises. */
  wrongEndings: Map<string, { eventId: string; wanted: string; got?: string; route: StoryRoute }>;
  /** A finale that can run past its last turn without any ending. */
  finaleNeverEnds?: StoryRoute;
  /** For endings that were not reached: the closest the search got. */
  closest: Map<string, { missing: string[]; route: StoryRoute }>;
  statesExplored: number;
  /** True when every possible playthrough was covered, so "not reached" means "impossible". */
  complete: boolean;
}

/** Typical stat change per turn in chapters without an event table, where the model scores by itself. */
const FREE_STAT_STEP = 5;

function toRoute(state: PlayState): StoryRoute {
  const steps: StoryRoute['steps'] = [];
  for (let s = state.route; s; s = s.prev) steps.push({ chapter: s.chapter, turn: s.turn, eventId: s.eventId });
  return {
    steps: steps.reverse(),
    stats: { ...state.stats },
    ...(Object.keys(state.bonds).length > 0 ? { bonds: { ...state.bonds } } : {}),
    totalTurns: state.totalTurns,
  };
}

const isActive = (
  item: Conditions,
  flags: Flags,
  stats: Record<string, number>,
  bonds?: Record<string, number>
) =>
  matchesRuleConditions({
    flags,
    stats,
    bonds,
    whenFlags: { ...item.requireFlags, ...item.whenFlags },
    forbidFlags: item.forbidFlags,
    requireStats: item.requireStats,
    requireBonds: item.requireBonds,
    flagCount: item.flagCount,
    minEvidenceCount: item.minEvidenceCount,
    maxEvidenceCount: item.maxEvidenceCount,
  });

/** Every rule block of a chapter that reads flags, stats, or bonds. */
function chapterConditions(ch: WorldChapterConfig): Conditions[] {
  return [
    ...(ch.enterWhen ? [ch.enterWhen] : []),
    ...(ch.beats || []),
    ...(ch.events || []),
    ...(ch.derivedFlags || []),
    ...(ch.passiveFallbackByFlag || []),
  ];
}

/**
 * What still matters from `minChapterNumber` on. Everything else is ignored when comparing two playthroughs.
 * When `targetBondFocus` is set (Stage B guided search), trims tracked bond dimensions to only the characters
 * relevant to that target ending/route so multi-route exploration never explodes combinatorially.
 */
function relevanceFrom(
  config: WorldConfig,
  minChapterNumber: number,
  targetBondFocus?: Set<string>
) {
  const flags = new Set<string>();
  const stats = new Set<string>();
  const bonds = new Set<string>();
  let countsProofFlags = false;
  const blocks: Conditions[] = [
    ...(config.chapters || []).filter((c) => c.number >= minChapterNumber).flatMap(chapterConditions),
    ...(config.globalEvents || []),
    ...config.endings.map((e) => e.trigger),
  ];
  for (const b of blocks) {
    for (const map of [b.whenFlags, b.requireFlags, b.forbidFlags]) Object.keys(map || {}).forEach((k) => flags.add(k));
    b.flagCount?.keys.forEach((k) => flags.add(k));
    Object.keys(b.requireStats || {}).forEach((k) => stats.add(k));
    Object.keys(b.requireBonds || {}).forEach((k) => {
      if (!targetBondFocus || targetBondFocus.has(k)) bonds.add(k);
    });
    if (b.minEvidenceCount !== undefined || b.maxEvidenceCount !== undefined) countsProofFlags = true;
  }
  // Keep milestone gate flags for any tracked character's bond stages so state deduplication never discards them
  for (const ch of config.characters || []) {
    if (!bonds.has(ch.id)) continue;
    for (const stage of ch.bondConfig?.stages || []) {
      for (const k of Object.keys(stage.requireFlags || {})) flags.add(k);
      for (const k of stage.requireAnyFlags || []) flags.add(k);
    }
  }
  return { flags, stats, bonds, countsProofFlags };
}
type Relevance = ReturnType<typeof relevanceFrom>;

function flagSignature(state: PlayState, rel: Relevance): string {
  return Object.keys(state.flags)
    .filter((k) => rel.flags.has(k) || (rel.countsProofFlags && k.startsWith('proof_')))
    .sort()
    .map((k) => `${k}=${state.flags[k]}`)
    .join(',');
}

function stateKey(state: PlayState, rel: Relevance, trackStall = false): string {
  return [
    flagSignature(state, rel),
    [...rel.stats].map((s) => state.stats[s]).join(','),
    [...rel.bonds].sort().map((b) => state.bonds[b] ?? 0).join(','),
    state.deferred.map((d) => d.sourceEvent).sort().join(','),
    [...state.triggered].sort().join(','),
    state.beats.join(','),
    ...(trackStall ? [String(Math.min(2, state.stalledTurns))] : []),
  ].join('|');
}

/** How well a state fits a set of conditions; used to steer the search towards an ending it has not found. */
function fitness(c: Conditions, state: PlayState): number {
  let score = 0;
  for (const [k, v] of Object.entries({ ...c.whenFlags, ...c.requireFlags })) {
    if (state.flags[k] === v) score += 2;
    else if (state.flags[k] !== undefined) score -= 6;
  }
  for (const [k, v] of Object.entries(c.forbidFlags || {})) if (state.flags[k] === v) score -= 6;
  if (c.flagCount) {
    const have = c.flagCount.keys.filter((k) => state.flags[k] === true).length;
    if (c.flagCount.min !== undefined) score -= Math.max(0, c.flagCount.min - have) * 2;
    if (c.flagCount.max !== undefined) score -= Math.max(0, have - c.flagCount.max) * 4;
  }
  for (const [k, bound] of Object.entries(c.requireStats || {})) {
    const { min, max } = typeof bound === 'number' ? { min: bound, max: undefined } : bound;
    if (min !== undefined) score -= Math.max(0, min - (state.stats[k] ?? 0)) / 8;
    if (max !== undefined) score -= Math.max(0, (state.stats[k] ?? 0) - max) / 8;
  }
  for (const [k, bound] of Object.entries(c.requireBonds || {})) {
    const { min, max } = typeof bound === 'number' ? { min: bound, max: undefined } : bound;
    const val = state.bonds[k] ?? 0;
    if (min !== undefined) score -= Math.max(0, min - val) * 3;
    if (max !== undefined) score -= Math.max(0, val - max) * 3;
  }
  return score;
}

function unmet(c: Conditions, state: PlayState): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries({ ...c.whenFlags, ...c.requireFlags })) {
    if (state.flags[k] !== v) out.push(`${k} must be ${JSON.stringify(v)} (was ${JSON.stringify(state.flags[k]) ?? 'never set'})`);
  }
  for (const [k, v] of Object.entries(c.forbidFlags || {})) {
    if (state.flags[k] === v) out.push(`${k} must not be ${JSON.stringify(v)}`);
  }
  if (c.flagCount && !matchesRuleConditions({ flags: state.flags, flagCount: c.flagCount })) {
    const have = c.flagCount.keys.filter((k) => state.flags[k] === true).length;
    out.push(`needs ${c.flagCount.min ?? 0}${c.flagCount.max !== undefined ? `-${c.flagCount.max}` : '+'} of [${c.flagCount.keys.join(', ')}] (had ${have})`);
  }
  for (const [k, bound] of Object.entries(c.requireStats || {})) {
    const { min, max } = typeof bound === 'number' ? { min: bound, max: undefined } : bound;
    const value = state.stats[k] ?? 0;
    if (min !== undefined && value < min) out.push(`${k} needs ${min} (best was ${value})`);
    if (max !== undefined && value > max) out.push(`${k} must be at most ${max} (was ${value})`);
  }
  for (const [k, bound] of Object.entries(c.requireBonds || {})) {
    const { min, max } = typeof bound === 'number' ? { min: bound, max: undefined } : bound;
    const value = state.bonds[k] ?? 0;
    if (min !== undefined && value < min) out.push(`bond[${k}] needs ${min} (best was ${value})`);
    if (max !== undefined && value > max) out.push(`bond[${k}] must be at most ${max} (was ${value})`);
  }
  return out;
}

/** Keeps a varied sample when there are too many playthroughs: every flag combination, then low to high stats & bonds. */
function sample(states: PlayState[], limit: number, rel: Relevance, score?: (s: PlayState) => number): PlayState[] {
  if (states.length <= limit) return states;
  const picked = new Set<PlayState>();
  if (score) {
    const ranked = states.map((s) => ({ s, v: score(s) })).sort((a, b) => b.v - a.v);
    for (const { s } of ranked.slice(0, Math.floor(limit * 0.7))) picked.add(s);
  }
  const groups = new Map<string, PlayState[]>();
  for (const s of states) {
    const key = `${flagSignature(s, rel)}|${s.beats.length}`;
    const g = groups.get(key);
    if (g) g.push(s);
    else groups.set(key, [s]);
  }
  const room = limit - picked.size;
  const perGroup = Math.max(1, Math.floor(room / groups.size));
  const dimensions: Array<(s: PlayState) => number> = [
    ...[...rel.stats].map((id) => (s: PlayState) => s.stats[id] ?? 0),
    ...[...rel.bonds].map((id) => (s: PlayState) => s.bonds[id] ?? 0),
  ];
  for (const group of groups.values()) {
    if (picked.size >= limit) break;
    // Alternate across tracked stats & bonds so extremes of every dimension survive
    for (let i = 0; i < perGroup; i += 1) {
      const dim = dimensions[i % Math.max(1, dimensions.length)];
      const ordered = dim ? [...group].sort((a, b) => dim(a) - dim(b)) : group;
      const slot = Math.floor(i / Math.max(1, dimensions.length));
      const slots = Math.max(1, Math.ceil(perGroup / Math.max(1, dimensions.length)));
      // 0 -> lowest, 1 -> highest, then spread between
      const at = slot === 0 ? 0 : slot === 1 ? ordered.length - 1 : Math.floor((slot / slots) * (ordered.length - 1));
      picked.add(ordered[at]);
      if (perGroup > 40 && i > 40) {
        for (let j = 0; j < perGroup; j += 1) picked.add(ordered[Math.floor((j / perGroup) * ordered.length)]);
        break;
      }
    }
  }
  return [...picked].slice(0, limit);
}

interface SearchGoal {
  ending: WorldEndingConfig;
  source?: WorldChapterEventRule;
  hostChapter?: WorldChapterConfig;
  routeLockEvents: WorldChapterEventRule[];
  targetBondFocus?: Set<string>;
}

function buildSearchGoal(config: WorldConfig, ending: WorldEndingConfig): SearchGoal {
  const chapters = config.chapters || [];
  let source: WorldChapterEventRule | undefined;
  let hostChapter: WorldChapterConfig | undefined;
  for (const ch of chapters) {
    const found = (ch.events || []).find((e) => e.triggersEndingId === ending.id);
    if (found) {
      source = found;
      hostChapter = ch;
      break;
    }
  }
  if (!hostChapter && ending.routeCharacterId) {
    hostChapter = chapters.find((c) => c.isFinale && c.routeCharacterId === ending.routeCharacterId);
  }
  if (!hostChapter) {
    hostChapter = chapters.find((c) => c.isFinale && c.passiveFallback?.endingId === ending.id);
  }

  const focus = new Set<string>();
  if (ending.routeCharacterId) focus.add(ending.routeCharacterId);
  if (hostChapter?.routeCharacterId) focus.add(hostChapter.routeCharacterId);
  for (const k of Object.keys(ending.trigger.requireBonds || {})) focus.add(k);
  for (const k of Object.keys(source?.requireBonds || {})) focus.add(k);
  for (const k of Object.keys(hostChapter?.enterWhen?.requireBonds || {})) focus.add(k);

  const routeLockEvents = chapters
    .flatMap((c) => c.events || [])
    .filter((e) => {
      if (e.lockRouteCharacterId && focus.has(e.lockRouteCharacterId)) return true;
      if (hostChapter?.enterWhen?.whenFlags && e.setFlags) {
        return Object.entries(hostChapter.enterWhen.whenFlags).some(([fk, fv]) => e.setFlags?.[fk] === fv);
      }
      return false;
    });
  for (const ev of routeLockEvents) {
    for (const k of Object.keys(ev.requireBonds || {})) focus.add(k);
  }

  return {
    ending,
    source,
    hostChapter,
    routeLockEvents,
    targetBondFocus: isMultiRouteWorld(config) ? focus : undefined,
  };
}

export function exploreStory(config: WorldConfig, options: { maxStatesPerTurn?: number } = {}): StoryExploration {
  const multiRoute = isMultiRouteWorld(config);
  const broadLimit = options.maxStatesPerTurn ?? (multiRoute ? 350 : 500);
  const guidedLimit = Math.min(options.maxStatesPerTurn ?? (multiRoute ? 200 : 500), multiRoute ? 220 : 500);
  const chapters = config.chapters || [];
  const result: StoryExploration = {
    endings: new Map(),
    availableEvents: new Set(),
    stagedBeats: new Set(),
    chapters: chapters.map((c) => ({ number: c.number, entered: false, unfinishedAfter: [], singleOption: [] })),
    wrongEndings: new Map(),
    closest: new Map(),
    statesExplored: 0,
    complete: true,
  };
  if (chapters.length === 0) return result;

  // Stage A: broad exploration across all routes
  runPass(config, broadLimit, result);

  // Stage B: targeted guided beam search for each non-bad ending Stage A did not reach
  if (!result.complete) {
    for (const ending of config.endings) {
      if (result.endings.has(ending.id) || ending.category === 'bad') continue;
      const goal = buildSearchGoal(config, ending);
      runPass(config, guidedLimit, result, goal);
    }
  }
  return result;
}

function runPass(
  config: WorldConfig,
  limit: number,
  result: StoryExploration,
  goal?: SearchGoal
) {
  const chapters = config.chapters || [];
  const mainEndings = config.endings.filter((e) => e.category !== 'bad');
  const globalIds = new Set((config.globalEvents || []).map((e) => e.id));
  const targetCharsForGoal = goal?.targetBondFocus
    ? config.characters.filter((c) => goal.targetBondFocus!.has(c.id))
    : [];

  const score = goal
    ? (s: PlayState) => {
        let v = fitness(goal.ending.trigger, s);
        if (goal.source) v += fitness(goal.source, s);
        if (goal.hostChapter?.enterWhen) v += fitness(goal.hostChapter.enterWhen, s) * 1.5;
        for (const lockEv of goal.routeLockEvents) {
          v += fitness(lockEv, s) * 0.8;
        }
        // Steer towards milestone flags needed to unlock target character bond stages
        for (const ch of targetCharsForGoal) {
          v += (s.bonds[ch.id] ?? 0) * 2.5;
          for (const st of ch.bondConfig?.stages || []) {
            if (st.requireFlags) {
              for (const [fk, fv] of Object.entries(st.requireFlags)) {
                if (s.flags[fk] === fv) v += 1.5;
              }
            }
            if (st.requireAnyFlags?.some((fk) => s.flags[fk] !== undefined && s.flags[fk] !== false && s.flags[fk] !== '')) {
              v += 1.5;
            }
          }
        }
        return v;
      }
    : undefined;

  const reach = (id: string, state: PlayState) => {
    if (!result.endings.has(id)) result.endings.set(id, toRoute(state));
  };

  const closenessId = (config.stats.find((s) => s.role === 'closeness') || config.stats[0]).id;
  const closenessOf = (stats: Record<string, number>) => stats[closenessId] ?? 0;

  const relCache = new Map<number, Relevance>();
  const getRel = (minChapterNumber: number) => {
    const cached = relCache.get(minChapterNumber);
    if (cached) return cached;
    const computed = relevanceFrom(config, minChapterNumber, goal?.targetBondFocus);
    relCache.set(minChapterNumber, computed);
    return computed;
  };

  const initialState: PlayState = {
    flags: {},
    stats: getInitialStats(config.stats),
    bonds: getInitialCharacterBonds(config),
    chapterBondGains: {},
    chapterBondPhases: {},
    deferred: [],
    triggered: [],
    beats: [],
    turn: 0,
    totalTurns: 0,
    stalledTurns: 0,
  };
  const enteringByIndex = chapters.map(() => new Map<string, PlayState>());
  enteringByIndex[0].set('init', initialState);

  chapters.forEach((chapter, index) => {
    const rawEntering = [...enteringByIndex[index].values()];
    if (rawEntering.length === 0) return;

    const info = result.chapters[index];
    info.entered = true;
    const rel = getRel(chapter.number);
    if (rawEntering.length > limit) result.complete = false;
    const entering = sample(rawEntering, limit, rel, score);

    const hasSubsequentChapter = chapters.some((c, j) => j > index && c.number > chapter.number);
    const minTurns = chapter.minTurnsInChapter ?? 4;
    const maxTurns = chapter.maxTurnsInChapter ?? 12;
    const events = chapter.events || [];
    const rules = [...events, ...(config.globalEvents || [])];
    const beatsDoneByChoice = new Set(events.filter((e) => e.isKeyChoice && e.completesBeatId).map((e) => e.completesBeatId!));
    const finaleHasChoices = Boolean(chapter.isFinale && events.some((e) => e.triggersEndingId));
    const finishedProperly = new Set<string>();
    const unfinished = new Map<string, { choices: string[]; missingBeats: string[]; route: StoryRoute }>();

    const routeOut = (out: PlayState) => {
      const nextIdx = resolveNextChapterIndex({
        chapters,
        currentChapterIndex: index,
        flags: out.flags,
        stats: out.stats,
        bonds: out.bonds,
      });
      if (nextIdx < 0) {
        if (!info.deadEndNoNextChapter) {
          info.deadEndNoNextChapter = toRoute(out);
        }
        return;
      }
      const nextCh = chapters[nextIdx];
      const moved: PlayState = {
        ...out,
        chapterBondGains: {},
        chapterBondPhases: {},
        triggered: out.triggered.filter((id) => globalIds.has(id)),
        beats: [],
        turn: 0,
        stalledTurns: 0,
      };
      const due = moved.deferred.filter((d) => d.unlockChapter <= nextCh.number);
      if (due.length > 0) {
        moved.deferred = moved.deferred.filter((d) => d.unlockChapter > nextCh.number);
        for (const d of due) moved.stats = applyStatDeltas(moved.stats, d.deltas, config.stats).nextStats;
      }
      const relNext = getRel(nextCh.number);
      const key = stateKey(moved, relNext);
      if (!enteringByIndex[nextIdx].has(key)) {
        enteringByIndex[nextIdx].set(key, moved);
      }
    };

    const chapterHasTimeLockedBeats = (chapter.beats || []).some(
      (b) => typeof b.minChapterTurn === 'number' && b.minChapterTurn > 1
    );
    let current = entering;
    for (let turn = 1; turn <= maxTurns && current.length > 0; turn += 1) {
      const nextStates = new Map<string, PlayState>();

      for (const state of current) {
        result.statesExplored += 1;
        const flags = evaluateDerivedFlags({
          rules: chapter.derivedFlags,
          currentStats: state.stats,
          currentBonds: state.bonds,
          currentFlags: state.flags,
          chapterTurnNumber: turn,
        });
        const beats = (chapter.beats || []).filter((b) => isActive(b, flags, state.stats, state.bonds));
        const nextBeat = beats.find((b) => !state.beats.includes(b.id));
        const pacingUnlocked = state.stalledTurns >= 2;
        const staged =
          nextBeat &&
          (pacingUnlocked || nextBeat.minChapterTurn === undefined || turn >= nextBeat.minChapterTurn)
            ? nextBeat
            : undefined;
        if (staged) result.stagedBeats.add(staged.id);
        const reportedBeats = staged && !beatsDoneByChoice.has(staged.id) ? [staged.id] : [];

        const choices = getActiveKeyChoiceEvents({
          chapter,
          completedBeats: state.beats,
          triggeredEvents: state.triggered,
          stagingBeatId: staged?.id,
          storyFlags: flags,
          currentStats: state.stats,
          currentBonds: state.bonds,
        });
        choices.forEach((c) => result.availableEvents.add(c.id));
        if (choices.length === 1) {
          // Keep the example where the two are closest: that player has the most to lose from a lone option
          const seen = info.singleOption.find((o) => o.eventId === choices[0].id);
          const closeness = closenessOf(state.stats);
          const routeBond = chapter.routeCharacterId ? state.bonds[chapter.routeCharacterId] : undefined;
          if (!seen) info.singleOption.push({ eventId: choices[0].id, closeness, routeBond, route: toRoute({ ...state, flags }) });
          else if (closeness > seen.closeness || (routeBond !== undefined && (seen.routeBond ?? -Infinity) < routeBond)) {
            Object.assign(seen, { closeness, routeBond, route: toRoute({ ...state, flags }) });
          }
        }

        // A bad ending is warned about once, then happens: the player needs one more turn after this one
        const badEnd = (e: WorldChapterEventRule) => {
          result.availableEvents.add(e.id);
          if (turn >= maxTurns) return;
          reach(e.triggersBadEndId!, {
            ...state,
            totalTurns: state.totalTurns + 2,
            route: { prev: state.route, chapter: chapter.number, turn, eventId: e.id },
          });
        };
        choices.filter((e) => e.triggersBadEndId).forEach(badEnd);

        const doneOrStaged = new Set([...state.beats, ...reportedBeats]);
        const optional = rules.filter((e) => {
          if (e.isKeyChoice || !isActive(e, flags, state.stats, state.bonds)) return false;
          if (e.requiresCompletedBeatId && !doneOrStaged.has(e.requiresCompletedBeatId)) return false;
          if (e.triggersBadEndId) {
            badEnd(e);
            return false;
          }
          if (e.oneTime !== false && state.triggered.includes(e.id)) return false;
          result.availableEvents.add(e.id);
          const hasEffect =
            Object.keys(e.deltas || {}).some((s) => rel.stats.has(s)) ||
            Object.keys(e.bondDeltas || {}).some((b) => rel.bonds.has(b)) ||
            Object.keys(e.setFlags || {}).some((f) => rel.flags.has(f) || (rel.countsProofFlags && f.startsWith('proof_'))) ||
            Boolean(e.completesBeatId || e.clearDeferredSourceEvent || e.triggersEndingId || e.exclusiveGroup || e.lockRouteCharacterId);
          return hasEffect;
        });

        const play = (event?: WorldChapterEventRule, freeDeltas?: Record<string, number>, freeFlags?: Flags) => {
          const resolved = resolveChapterEvents({
            reportedEvents: event ? [event.id] : [],
            reportedBeatIds: reportedBeats,
            chapterTurnNumber: turn,
            chapter,
            globalEvents: config.globalEvents,
            currentStats: state.stats,
            currentBonds: state.bonds,
            priorTriggeredEvents: state.triggered,
            priorCompletedBeats: state.beats,
            priorStoryFlags: { ...flags, ...freeFlags },
            priorBadEndWarnings: {},
            priorDeferredDeltas: state.deferred,
            pacingUnlocked,
          });
          if (event && !resolved.nextTriggeredEvents.includes(event.id)) return;

          const chapterCast = getActiveCastIdsForChapter(config, chapter, resolved.nextStoryFlags);
          const simTimePhase: 'day' | 'night' =
            chapter.defaultTimeOfDay === 'night'
              ? 'night'
              : turn <= Math.ceil(maxTurns / 2)
                ? 'day'
                : 'night';
          const bondStep = applyCharacterBondDeltas({
            characters: config.characters,
            currentBonds: state.bonds,
            proposedDeltas: resolved.computedBondDeltas,
            storyFlags: resolved.nextStoryFlags,
            activeCastIds: chapterCast,
            chapterPositiveGains: state.chapterBondGains,
            chapterBondPhases: state.chapterBondPhases,
            currentTimePhase: simTimePhase,
          });

          const progressedThisTurn =
            Boolean(event) ||
            resolved.nextCompletedBeats.length > state.beats.length ||
            resolved.nextTriggeredEvents.length > state.triggered.length ||
            Boolean(freeDeltas && Object.values(freeDeltas).some((v) => v !== 0));
          const after: PlayState = {
            flags: resolved.nextStoryFlags,
            stats: applyStatDeltas(state.stats, freeDeltas || resolved.computedDeltas, config.stats).nextStats,
            bonds: bondStep.nextBonds,
            chapterBondGains: bondStep.nextChapterPositiveGains,
            chapterBondPhases: bondStep.nextChapterBondPhases,
            lockedRoute: resolved.lockedRouteCharacterId ?? state.lockedRoute,
            deferred: resolved.nextDeferredDeltas,
            triggered: resolved.nextTriggeredEvents,
            beats: resolved.nextCompletedBeats,
            turn,
            totalTurns: state.totalTurns + 1,
            stalledTurns: progressedThisTurn ? 0 : state.stalledTurns + 1,
            route: event ? { prev: state.route, chapter: chapter.number, turn, eventId: event.id } : state.route,
          };
          const lastTurn = turn >= maxTurns;
          const useFallback = () => {
            const byFlag = chapter.passiveFallbackByFlag?.find((f) => flagsMatchCondition(after.flags, f.whenFlags));
            for (const [k, v] of Object.entries((byFlag || chapter.passiveFallback)?.setFlags || {})) {
              if (after.flags[k] === undefined) after.flags = { ...after.flags, [k]: v };
            }
          };

          // Endings, judged exactly like live play
          let wanted = resolved.triggeredEndingId;
          const passive = Boolean(!wanted && chapter.isFinale && lastTurn && !resolved.keyChoiceResolved);
          if (passive) {
            useFallback();
            wanted = chapter.passiveFallback?.endingId;
          }
          if (wanted) {
            const exact = evaluateEndingTrigger({
              endings: mainEndings,
              statsAfter: after.stats,
              bondsAfter: after.bonds,
              turnCount: after.totalTurns,
              alreadyUnlockedIds: [],
              chapterNumber: chapter.number,
              storyFlags: after.flags,
              requestedEndingId: wanted,
              allowReunlock: true,
            });
            const got = exact || mainEndings.find((e) => e.id === chapter.passiveFallback?.endingId);
            if (!passive && event && got?.id !== wanted && !result.wrongEndings.has(event.id)) {
              result.wrongEndings.set(event.id, { eventId: event.id, wanted, got: got?.id, route: toRoute(after) });
            }
            if (got) {
              reach(got.id, after);
              if (event && chapter.isFinale) info.earliestProperEnd = Math.min(info.earliestProperEnd ?? Infinity, turn);
              if (got.terminal || chapter.isFinale) return;
            }
          } else if (!finaleHasChoices) {
            const open = getEligibleEndings({
              endings: mainEndings,
              statsAfter: after.stats,
              bondsAfter: after.bonds,
              turnCount: after.totalTurns,
              alreadyUnlockedIds: [],
              chapterNumber: chapter.number,
              storyFlags: after.flags,
            });
            for (const e of open) reach(e.id, after);
            if (chapter.isFinale && open.length > 0) {
              if (resolved.keyChoiceResolved && after.beats.length >= beats.length) return;
            }
          }
          if (chapter.isFinale) {
            for (const e of mainEndings) {
              if (result.endings.has(e.id)) continue;
              const source = events.find((x) => x.triggersEndingId === e.id);
              const missing = [...new Set([...unmet(e.trigger, after), ...(source ? unmet(source, after) : [])])];
              const best = result.closest.get(e.id);
              if (!best || missing.length < best.missing.length) result.closest.set(e.id, { missing, route: toRoute(after) });
            }
          }

          // Chapter progress, judged exactly like live play
          const activeBeats = (chapter.beats || []).filter((b) => isActive(b, after.flags, state.stats, after.bonds));
          const missingBeats = activeBeats.filter((b) => b.required !== false && !after.beats.includes(b.id)).map((b) => b.id);
          const requiredDone = !hasUndecidedRoute(chapter, after.flags) && missingBeats.length === 0;
          const ready = turn >= minTurns && resolved.keyChoiceResolved && requiredDone;
          const choicesMade = events.filter((e) => e.isKeyChoice && after.triggered.includes(e.id)).map((e) => e.id);
          const immediate = Boolean(chapter.immediateAdvanceOnTrigger && resolved.keyChoiceResolved && hasSubsequentChapter);
          if (immediate && choicesMade.length === 0 && missingBeats.length > 0 && !info.endsWithoutChoice) {
            info.endsWithoutChoice = toRoute(after);
          }
          const combo = choicesMade.join('+');
          if (ready || immediate) {
            if (choicesMade.length > 0 || !events.some((e) => e.isKeyChoice)) {
              finishedProperly.add(combo);
              info.earliestProperEnd = Math.min(info.earliestProperEnd ?? Infinity, turn);
            }
          }

          if (ready || immediate || lastTurn) {
            if (lastTurn && resolved.keyChoiceResolved && missingBeats.length > 0 && choicesMade.length > 0 && !unfinished.has(combo)) {
              unfinished.set(combo, { choices: choicesMade, missingBeats, route: toRoute(after) });
            }
            if (lastTurn && chapter.isFinale) {
              const couldEnd = !finaleHasChoices && getEligibleEndings({
                endings: mainEndings, statsAfter: after.stats, bondsAfter: after.bonds, turnCount: after.totalTurns, alreadyUnlockedIds: [],
                chapterNumber: chapter.number, storyFlags: after.flags,
              }).length > 0;
              if (!couldEnd) {
                if (!info.finaleNeverEnds) info.finaleNeverEnds = toRoute(after);
                if (!result.finaleNeverEnds) result.finaleNeverEnds = toRoute(after);
              }
            }
            if (!chapter.isFinale && hasSubsequentChapter) {
              const out: PlayState = { ...after };
              if (lastTurn && !resolved.keyChoiceResolved) {
                const keep = after.flags;
                useFallback();
                out.flags = after.flags;
                after.flags = keep;
              }
              routeOut(out);
            }
            if (immediate || lastTurn) return;
          }
          const nextPendingBeatAfter = beats.find((b) => !after.beats.includes(b.id));
          const stallMattersNext =
            chapterHasTimeLockedBeats &&
            Boolean(
              nextPendingBeatAfter &&
                typeof nextPendingBeatAfter.minChapterTurn === 'number' &&
                turn + 1 < nextPendingBeatAfter.minChapterTurn
            );
          const key = stateKey(after, rel, stallMattersNext);
          if (!nextStates.has(key)) nextStates.set(key, after);
        };

        play();
        for (const e of [...choices.filter((c) => !c.triggersBadEndId), ...optional]) play(e);
        if (events.length === 0) {
          // No event table: live play lets the model move stats and set the hinted flags by itself
          for (const s of config.stats) {
            play(undefined, { [s.id]: FREE_STAT_STEP });
            play(undefined, { [s.id]: -FREE_STAT_STEP });
          }
          for (const hint of chapter.flagHints || []) {
            if (state.flags[hint.key] === undefined) play(undefined, undefined, { [hint.key]: true });
          }
        }
      }

      const all = [...nextStates.values()];
      if (all.length > limit) result.complete = false;
      current = sample(all, limit, rel, score);
    }

    for (const [combo, entry] of unfinished) {
      if (!finishedProperly.has(combo) && !info.unfinishedAfter.some((u) => u.choices.join('+') === combo)) {
        info.unfinishedAfter.push(entry);
      }
    }
  });
}
