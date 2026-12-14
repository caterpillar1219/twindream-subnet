import type {
  DeferredStatDelta,
  EndingStatBound,
  FlagCountCondition,
  LockedFinalChoice,
  LorebookEntry,
  OpeningDoorConfig,
  SessionSceneState,
  StatLevelBracket,
  SuggestedReplyItem,
  TurnMetaSnapshot,
  WorldChapterConfig,
  WorldChapterDerivedFlagRule,
  WorldChapterEventRule,
  WorldCharacterConfig,
  WorldConfig,
  WorldEndingConfig,
  WorldStatConfig,
} from '@/db/schema';
import { resolveSpeakerAvatar } from '@/lib/studio-helpers';

export interface TurnTreeNode {
  id: string;
  parentTurnId: string | null;
  role: 'user' | 'assistant';
  content: string;
  meta: TurnMetaSnapshot | null;
  gemTierUsed: 'free' | 'paid';
  createdAt: Date | string;
}

export function getWorldOpenings(config: WorldConfig): OpeningDoorConfig[] {
  if (config.openings && config.openings.length > 0) {
    return config.openings;
  }
  return [config.opening];
}

export function getInitialStats(statsConfig: WorldStatConfig[]): Record<string, number> {
  const result: Record<string, number> = {};
  for (const stat of statsConfig) {
    result[stat.id] = stat.initial;
  }
  return result;
}

export function applyStatDeltas(
  currentStats: Record<string, number>,
  deltas: Record<string, number>,
  statsConfig: WorldStatConfig[]
): { nextStats: Record<string, number>; appliedDeltas: Record<string, number> } {
  const nextStats: Record<string, number> = { ...currentStats };
  const appliedDeltas: Record<string, number> = {};

  for (const stat of statsConfig) {
    const base = typeof currentStats[stat.id] === 'number' ? currentStats[stat.id] : stat.initial;
    const rawDelta = deltas[stat.id] ?? 0;
    const clamped = Math.max(stat.min, Math.min(stat.max, base + rawDelta));
    nextStats[stat.id] = clamped;
    const actualDelta = clamped - base;
    if (actualDelta !== 0) {
      appliedDeltas[stat.id] = actualDelta;
    }
  }

  return { nextStats, appliedDeltas };
}

/**
 * Matches the active StatLevelBracket for each configured stat (OOC Stat->Levels / Yiciyuan Multi-Stage Tab pattern).
 */
export function resolveActiveStatBrackets(
  currentStats: Record<string, number>,
  statsConfig: WorldStatConfig[]
): Array<{ stat: WorldStatConfig; value: number; bracket: StatLevelBracket | null }> {
  return statsConfig.map((stat) => {
    const value = typeof currentStats[stat.id] === 'number' ? currentStats[stat.id] : stat.initial;
    const bracket =
      stat.brackets?.find((b) => value >= b.min && value <= b.max) ?? null;
    return { stat, value, bracket };
  });
}

const RARITY_RANK: Record<WorldEndingConfig['rarity'], number> = {
  SSR: 4,
  SR: 3,
  R: 2,
  N: 1,
};

/**
 * Returns all locked endings whose deterministic turn & stat thresholds are currently satisfied.
 * Sorted strictly by rarity (`SSR > SR > R > N`), then array order.
 */
export function getEligibleEndings(params: {
  endings: WorldEndingConfig[];
  statsAfter: Record<string, number>;
  bondsAfter?: Record<string, number>;
  turnCount: number;
  alreadyUnlockedIds: string[];
  chapterNumber?: number;
  storyFlags?: Record<string, string | boolean>;
  allowReunlock?: boolean;
}): WorldEndingConfig[] {
  const unlockedSet = new Set(params.alreadyUnlockedIds);
  const candidates: Array<{ ending: WorldEndingConfig; index: number }> = [];
  const flags = params.storyFlags || {};

  params.endings.forEach((ending, index) => {
    if (!params.allowReunlock && unlockedSet.has(ending.id)) return;
    const minTurn = ending.trigger.minTurn ?? 1;
    if (params.turnCount < minTurn) return;

    if (
      typeof ending.trigger.minChapter === 'number' &&
      typeof params.chapterNumber === 'number' &&
      params.chapterNumber < ending.trigger.minChapter
    ) {
      return;
    }

    if (
      !matchesRuleConditions({
        flags,
        stats: params.statsAfter,
        bonds: params.bondsAfter,
        whenFlags: { ...ending.trigger.requireFlags, ...ending.trigger.whenFlags },
        forbidFlags: ending.trigger.forbidFlags,
        requireStats: ending.trigger.requireStats,
        requireBonds: ending.trigger.requireBonds,
        flagCount: ending.trigger.flagCount,
        minEvidenceCount: ending.trigger.minEvidenceCount,
        maxEvidenceCount: ending.trigger.maxEvidenceCount,
      })
    ) {
      return;
    }

    candidates.push({ ending, index });
  });

  candidates.sort((a, b) => {
    const rarityDiff = RARITY_RANK[b.ending.rarity] - RARITY_RANK[a.ending.rarity];
    if (rarityDiff !== 0) return rarityDiff;
    return a.index - b.index;
  });

  return candidates.map((c) => c.ending);
}

/**
 * Narrative-gated deterministic ending evaluator:
 * - When `requireNarrativeConfirmation` is true (default in live AI play), an ending ONLY unlocks
 *   when BOTH its deterministic thresholds (stats, turn, chapter, storyFlags) pass AND the Director
 *   explicitly emits `requestedEndingId` matching that eligible ending.
 */
export function evaluateEndingTrigger(params: {
  endings: WorldEndingConfig[];
  statsAfter: Record<string, number>;
  bondsAfter?: Record<string, number>;
  turnCount: number;
  alreadyUnlockedIds: string[];
  chapterNumber?: number;
  storyFlags?: Record<string, string | boolean>;
  requestedEndingId?: string;
  requireNarrativeConfirmation?: boolean;
  allowReunlock?: boolean;
}): WorldEndingConfig | null {
  const eligible = getEligibleEndings(params);
  if (eligible.length === 0) return null;

  if (params.requestedEndingId) {
    const exact = eligible.find((e) => e.id === params.requestedEndingId);
    return exact || null;
  }

  if (params.requireNarrativeConfirmation) {
    return null;
  }

  return eligible[0];
}

/**
 * Walks the `parentTurnId` lineage from `activeTurnId` back to root to build the active branch.
 */
export function buildActiveBranchLineage(
  allTurns: TurnTreeNode[],
  activeTurnId: string | null
): TurnTreeNode[] {
  if (allTurns.length === 0) return [];
  const byId = new Map<string, TurnTreeNode>();
  for (const t of allTurns) byId.set(t.id, t);

  let cursor: TurnTreeNode | undefined = activeTurnId
    ? byId.get(activeTurnId)
    : allTurns[allTurns.length - 1];

  const lineage: TurnTreeNode[] = [];
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    lineage.push(cursor);
    cursor = cursor.parentTurnId ? byId.get(cursor.parentTurnId) : undefined;
  }

  return lineage.reverse();
}

/**
 * Resolves the latest timeline-scoped auto-memory summary strictly along the given branch lineage.
 * Guarantees rewinding or switching branches NEVER leaks future turns or sibling timelines.
 */
export function resolveBranchMemoryAtLineage(lineage: TurnTreeNode[]): {
  autoMemorySummary?: string;
  lastMemoryTurn: number;
} {
  let assistantIndex = 0;
  let autoMemorySummary: string | undefined;
  let lastMemoryTurn = 0;

  for (const node of lineage) {
    if (node.role !== 'assistant') continue;
    assistantIndex += 1;
    const summary = node.meta?.memorySummary?.trim();
    if (summary) {
      autoMemorySummary = summary;
      lastMemoryTurn =
        typeof node.meta?.memoryTurnCount === 'number' && node.meta.memoryTurnCount <= assistantIndex
          ? node.meta.memoryTurnCount
          : assistantIndex;
    }
  }

  return { autoMemorySummary, lastMemoryTurn };
}

/**
 * Selects a KV-cache block-aligned conversation history window strictly from the active branch lineage.
 * Guarantees `recentWindow` is NEVER empty when `lineage.length > 0` and NEVER reads future memory snapshots.
 */
export function selectBranchContextWindow(
  lineage: TurnTreeNode[],
  compactEvery = 8
): {
  recentWindow: TurnTreeNode[];
  windowStart: number;
  autoMemorySummary?: string;
  lastMemoryTurn: number;
} {
  const { autoMemorySummary, lastMemoryTurn } = resolveBranchMemoryAtLineage(lineage);
  const minWindowMsgs = 12;
  const maxWindowMsgs = minWindowMsgs + compactEvery * 2;
  let windowStart = Math.max(0, lineage.length - minWindowMsgs);

  const lastMemMsgs = lastMemoryTurn * 2;
  if (lastMemMsgs > 0 && lastMemMsgs <= lineage.length && lineage.length > minWindowMsgs) {
    const alignedStart = Math.max(0, lastMemMsgs - 6);
    const windowSize = lineage.length - alignedStart;
    if (alignedStart < lineage.length && windowSize >= minWindowMsgs && windowSize <= maxWindowMsgs) {
      windowStart = alignedStart;
    }
  }

  return {
    recentWindow: lineage.slice(windowStart),
    windowStart,
    autoMemorySummary,
    lastMemoryTurn,
  };
}

export function flagsMatchCondition(
  flags: Record<string, string | boolean>,
  condition?: Record<string, string | boolean>
): boolean {
  if (!condition) return true;
  return Object.entries(condition).every(([k, expected]) => flags[k] === expected);
}

/**
 * Generic condition evaluator shared across beats, event rules, conditional notes, derived flags, and endings.
 */
export function matchesRuleConditions(params: {
  flags: Record<string, string | boolean>;
  stats?: Record<string, number>;
  bonds?: Record<string, number>;
  whenFlags?: Record<string, string | boolean>;
  forbidFlags?: Record<string, string | boolean>;
  requireStats?: Record<string, number | EndingStatBound>;
  requireBonds?: Record<string, number | EndingStatBound>;
  flagCount?: FlagCountCondition;
  minEvidenceCount?: number;
  maxEvidenceCount?: number;
}): boolean {
  if (!flagsMatchCondition(params.flags, params.whenFlags)) return false;

  if (params.forbidFlags) {
    for (const [fk, forbiddenVal] of Object.entries(params.forbidFlags)) {
      if (params.flags[fk] === forbiddenVal) return false;
    }
  }

  if (params.flagCount && params.flagCount.keys.length > 0) {
    const matchedKeys = params.flagCount.keys.filter((k) => params.flags[k] === true).length;
    if (typeof params.flagCount.min === 'number' && matchedKeys < params.flagCount.min) {
      return false;
    }
    if (typeof params.flagCount.max === 'number' && matchedKeys > params.flagCount.max) {
      return false;
    }
  }

  if (typeof params.minEvidenceCount === 'number' || typeof params.maxEvidenceCount === 'number') {
    const evidenceCount = countEvidenceFlags(params.flags);
    if (typeof params.minEvidenceCount === 'number' && evidenceCount < params.minEvidenceCount) {
      return false;
    }
    if (typeof params.maxEvidenceCount === 'number' && evidenceCount > params.maxEvidenceCount) {
      return false;
    }
  }

  if (params.requireStats) {
    const stats = params.stats || {};
    for (const [statId, bound] of Object.entries(params.requireStats)) {
      const val = stats[statId] ?? 0;
      if (typeof bound === 'number') {
        if (val < bound) return false;
      } else if (bound && typeof bound === 'object') {
        if (typeof bound.min === 'number' && val < bound.min) return false;
        if (typeof bound.max === 'number' && val > bound.max) return false;
      }
    }
  }

  if (params.requireBonds) {
    const bonds = params.bonds || {};
    for (const [charId, bound] of Object.entries(params.requireBonds)) {
      const val = bonds[charId] ?? 0;
      if (typeof bound === 'number') {
        if (val < bound) return false;
      } else if (bound && typeof bound === 'object') {
        if (typeof bound.min === 'number' && val < bound.min) return false;
        if (typeof bound.max === 'number' && val > bound.max) return false;
      }
    }
  }

  return true;
}

/**
 * Deterministic code-side derived flag evaluator (e.g., deciding branching route flags
 * strictly from current stats and prior storyFlags once a chapter reaches `evaluateAtTurn`).
 */
export function evaluateDerivedFlags(params: {
  rules?: WorldChapterDerivedFlagRule[];
  currentStats: Record<string, number>;
  currentBonds?: Record<string, number>;
  currentFlags: Record<string, string | boolean>;
  chapterTurnNumber: number;
}): Record<string, string | boolean> {
  if (!params.rules || params.rules.length === 0) return params.currentFlags;
  const nextFlags: Record<string, string | boolean> = { ...params.currentFlags };

  for (const rule of params.rules) {
    if (nextFlags[rule.flagKey] !== undefined) continue;
    const evalTurn = rule.evaluateAtTurn ?? 1;
    if (params.chapterTurnNumber < evalTurn) continue;

    const passed = matchesRuleConditions({
      flags: nextFlags,
      stats: params.currentStats,
      bonds: params.currentBonds,
      whenFlags: { ...rule.requireFlags, ...rule.whenFlags },
      forbidFlags: rule.forbidFlags,
      requireStats: rule.requireStats,
      requireBonds: rule.requireBonds,
      flagCount: rule.flagCount,
      minEvidenceCount: rule.minEvidenceCount,
      maxEvidenceCount: rule.maxEvidenceCount,
    });

    nextFlags[rule.flagKey] = passed ? rule.trueValue : rule.falseValue;
  }

  return nextFlags;
}

/**
 * True while a chapter still has a route gate (`derivedFlags`) to judge that its beats or choices depend on.
 * Until then, "no choice is open" means "not yet", not "already made", so the chapter must not end.
 */
export function hasUndecidedRoute(
  chapter: WorldChapterConfig | undefined,
  flags: Record<string, string | boolean>
): boolean {
  const undecided = (chapter?.derivedFlags || []).map((r) => r.flagKey).filter((key) => flags[key] === undefined);
  if (undecided.length === 0) return false;
  return [...(chapter?.beats || []), ...(chapter?.events || [])].some((item) =>
    undecided.some((key) => item.whenFlags && key in item.whenFlags)
  );
}

export function countEvidenceFlags(flags: Record<string, string | boolean>): number {
  let count = 0;
  for (const [k, v] of Object.entries(flags)) {
    if (k.startsWith('proof_') && v === true) count += 1;
  }
  return count;
}

function normalizeForQuoteCheck(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function evidenceQuoteMatchesInput(quote: string | undefined, userInput: string | undefined): boolean {
  if (!userInput || !userInput.trim()) return true; // Unit-test calls without userInput pass
  if (!quote || !quote.trim()) return false;
  const normInput = normalizeForQuoteCheck(userInput);
  const normQuote = normalizeForQuoteCheck(quote);
  if (!normQuote || normQuote.length < 4) return false;
  if (normInput.includes(normQuote)) return true;
  // Tolerate minor ellipsis/punctuation differences if >= 65% of meaningful words appear in userInput
  const quoteWords = normQuote.split(' ').filter((w) => w.length >= 3);
  if (quoteWords.length === 0) return false;
  const inputWordSet = new Set(normInput.split(' '));
  const matched = quoteWords.filter((w) => inputWordSet.has(w)).length;
  return matched / quoteWords.length >= 0.65;
}

/**
 * Deterministic code-side event-table resolver (Section 7 & Section 8):
 * - Looks up LLM-reported `events[]` against the chapter's fixed event table + world `globalEvents`.
 * - Enforces one-time firing and mutually exclusive groups WITH priority upgrades
 *   (a higher-priority event can supersede a lighter one and reverse the lighter event's immediate delta).
 * - Verifies quoted player evidence (`eventEvidence`) for high-impact choices instead of brittle keyword lists.
 * - Computes ALL stat deltas strictly from the table (0 on ordinary chatter; supports negative & deferred deltas).
 * - Enforces the 1-in-story-warning-first rule before any Bad Ending can trigger.
 */
export function resolveChapterEvents(params: {
  reportedEvents: string[];
  reportedEventEvidence?: Record<string, string>;
  reportedBeatIds?: string[];
  userInput?: string;
  chapterTurnNumber?: number;
  chapter?: WorldChapterConfig;
  globalEvents?: WorldChapterEventRule[];
  currentStats?: Record<string, number>;
  currentBonds?: Record<string, number>;
  priorTriggeredEvents: string[];
  priorCompletedBeats: string[];
  priorStoryFlags: Record<string, string | boolean>;
  priorBadEndWarnings: Record<string, number>;
  priorDeferredDeltas: DeferredStatDelta[];
  /** True when >= 2 consecutive empty turns unlocked the next pending beat early (bypasses minChapterTurn for that single beat). */
  pacingUnlocked?: boolean;
}): {
  computedDeltas: Record<string, number>;
  computedBondDeltas: Record<string, number>;
  lockedRouteCharacterId?: string;
  unlockMemoryCardIds: string[];
  nextStoryFlags: Record<string, string | boolean>;
  nextTriggeredEvents: string[];
  nextCompletedBeats: string[];
  nextBadEndWarnings: Record<string, number>;
  nextDeferredDeltas: DeferredStatDelta[];
  triggeredBadEndId?: string;
  warnedBadEndId?: string;
  triggeredEndingId?: string;
  keyChoiceResolved: boolean;
} {
  const rules: WorldChapterEventRule[] = [
    ...(params.chapter?.events || []),
    ...(params.globalEvents || []),
  ];
  const ruleById = new Map<string, WorldChapterEventRule>();
  for (const r of rules) ruleById.set(r.id, r);

  const triggeredSet = new Set(params.priorTriggeredEvents);
  const completedBeatsSet = new Set(params.priorCompletedBeats);
  const nextStoryFlags: Record<string, string | boolean> = { ...params.priorStoryFlags };
  const nextBadEndWarnings: Record<string, number> = { ...params.priorBadEndWarnings };
  const nextDeferredDeltas: DeferredStatDelta[] = [...params.priorDeferredDeltas];
  const computedDeltas: Record<string, number> = {};
  const computedBondDeltas: Record<string, number> = {};
  const unlockMemoryCardIds: string[] = [];
  let lockedRouteCharacterId: string | undefined;

  // Track which rule currently holds each exclusiveGroup (so heavier priority can upgrade lighter!)
  const activeGroupWinner = new Map<string, WorldChapterEventRule>();
  for (const priorId of triggeredSet) {
    const r = ruleById.get(priorId);
    if (r?.exclusiveGroup) {
      const existing = activeGroupWinner.get(r.exclusiveGroup);
      if (!existing || (r.exclusivePriority ?? 0) > (existing.exclusivePriority ?? 0)) {
        activeGroupWinner.set(r.exclusiveGroup, r);
      }
    }
  }

  let triggeredBadEndId: string | undefined;
  let warnedBadEndId: string | undefined;
  let triggeredEndingId: string | undefined;

  const chapterBeats = (params.chapter?.beats || []).filter((b) =>
    matchesRuleConditions({
      flags: nextStoryFlags,
      stats: params.currentStats,
      bonds: params.currentBonds,
      whenFlags: b.whenFlags,
      forbidFlags: b.forbidFlags,
      requireStats: b.requireStats,
      requireBonds: b.requireBonds,
      flagCount: b.flagCount,
      minEvidenceCount: b.minEvidenceCount,
      maxEvidenceCount: b.maxEvidenceCount,
    })
  );
  const beatById = new Map(chapterBeats.map((b) => [b.id, b]));
  const nextPendingBeatId = chapterBeats.find((b) => !completedBeatsSet.has(b.id))?.id;
  const currentTurnNum = params.chapterTurnNumber ?? 99;
  const isBeatTimeUnlocked = (beat: (typeof chapterBeats)[number] | undefined): boolean =>
    !beat ||
    typeof beat.minChapterTurn !== 'number' ||
    currentTurnNum >= beat.minChapterTurn ||
    Boolean(params.pacingUnlocked && beat.id === nextPendingBeatId);
  let beatAdvancedThisTurn = false;

  // Sort reported events so higher exclusivePriority is processed cleanly
  const sortedReported = [...params.reportedEvents].sort((a, b) => {
    const pa = ruleById.get(a)?.exclusivePriority ?? 0;
    const pb = ruleById.get(b)?.exclusivePriority ?? 0;
    return pb - pa;
  });

  for (const rawId of sortedReported) {
    const rule = ruleById.get(rawId);
    if (!rule) continue;
    if (
      !matchesRuleConditions({
        flags: nextStoryFlags,
        stats: params.currentStats,
        bonds: params.currentBonds,
        whenFlags: rule.whenFlags,
        forbidFlags: rule.forbidFlags,
        requireStats: rule.requireStats,
        requireBonds: rule.requireBonds,
        flagCount: rule.flagCount,
        minEvidenceCount: rule.minEvidenceCount,
        maxEvidenceCount: rule.maxEvidenceCount,
      })
    ) {
      continue;
    }

    // Semantic evidence quote verification (when event requires quoted player proof, LLM must quote actual player words!)
    const hasVerifiedQuote =
      !rule.requireEvidenceQuote ||
      !params.userInput ||
      !params.userInput.trim() ||
      evidenceQuoteMatchesInput(params.reportedEventEvidence?.[rule.id], params.userInput);
    if (!hasVerifiedQuote) {
      continue;
    }

    // Prerequisite beat guard:
    // If an earlier beat was skipped/unreported in prose, DO NOT drop a player's genuine quoted choice!
    // Auto-heal the prerequisite beat once the prerequisite's minChapterTurn (or turn >= 3) has passed.
    if (
      rule.requiresCompletedBeatId &&
      !completedBeatsSet.has(rule.requiresCompletedBeatId) &&
      !(params.reportedBeatIds || []).includes(rule.requiresCompletedBeatId)
    ) {
      const prereqBeat = beatById.get(rule.requiresCompletedBeatId);
      const prereqMinTurn = prereqBeat?.minChapterTurn ?? 3;
      const canAutoHealPrereq =
        Boolean(rule.requireEvidenceQuote && params.reportedEventEvidence?.[rule.id]) &&
        (currentTurnNum >= prereqMinTurn ||
          Boolean(params.pacingUnlocked && rule.requiresCompletedBeatId === nextPendingBeatId));
      if (!canAutoHealPrereq) {
        continue;
      }
      completedBeatsSet.add(rule.requiresCompletedBeatId);
    }

    // Bad-ending events enforce 1 warning first, then trigger on 2nd persistence
    if (rule.triggersBadEndId) {
      const priorWarnings = nextBadEndWarnings[rule.triggersBadEndId] || 0;
      if (priorWarnings < 1) {
        nextBadEndWarnings[rule.triggersBadEndId] = 1;
        warnedBadEndId = rule.triggersBadEndId;
        continue;
      }
      triggeredBadEndId = rule.triggersBadEndId;
      triggeredSet.add(rule.id);
      continue;
    }

    const isOneTime = rule.oneTime !== false;
    if (isOneTime && triggeredSet.has(rule.id)) continue;

    if (rule.exclusiveGroup) {
      const existingWinner = activeGroupWinner.get(rule.exclusiveGroup);
      if (existingWinner) {
        const newPri = rule.exclusivePriority ?? 0;
        const oldPri = existingWinner.exclusivePriority ?? 0;
        if (newPri <= oldPri) {
          continue; // Equal or lighter event cannot overwrite the established choice
        }
        // Heavier priority upgrade: supersede the lighter event's flags and immediate deltas cleanly
        if (existingWinner.setFlags) {
          for (const fk of Object.keys(existingWinner.setFlags)) {
            if (!rule.setFlags || !(fk in rule.setFlags)) {
              delete nextStoryFlags[fk];
            }
          }
        }
        // Reverse the lighter event's immediate stat deltas so upgrading doesn't double-penalize
        if (existingWinner.deltas && typeof existingWinner.deferredUntilChapter !== 'number') {
          for (const [statId, delta] of Object.entries(existingWinner.deltas)) {
            computedDeltas[statId] = (computedDeltas[statId] || 0) - delta;
          }
        }
      }
      activeGroupWinner.set(rule.exclusiveGroup, rule);
    }

    triggeredSet.add(rule.id);

    if (rule.setFlags) {
      for (const [fk, fv] of Object.entries(rule.setFlags)) {
        nextStoryFlags[fk] = fv;
      }
    }

    if (rule.clearDeferredSourceEvent) {
      for (let i = nextDeferredDeltas.length - 1; i >= 0; i--) {
        if (nextDeferredDeltas[i]?.sourceEvent === rule.clearDeferredSourceEvent) {
          nextDeferredDeltas.splice(i, 1);
        }
      }
    }

    if (rule.deltas) {
      if (typeof rule.deferredUntilChapter === 'number') {
        nextDeferredDeltas.push({
          unlockChapter: rule.deferredUntilChapter,
          deltas: { ...rule.deltas },
          sourceEvent: rule.id,
        });
      } else {
        for (const [statId, delta] of Object.entries(rule.deltas)) {
          computedDeltas[statId] = (computedDeltas[statId] || 0) + delta;
        }
      }
    }

    if (rule.bondDeltas) {
      for (const [charId, delta] of Object.entries(rule.bondDeltas)) {
        computedBondDeltas[charId] = (computedBondDeltas[charId] || 0) + delta;
      }
    }

    if (rule.lockRouteCharacterId) {
      lockedRouteCharacterId = rule.lockRouteCharacterId;
    }

    if (rule.unlockMemoryCardId && !unlockMemoryCardIds.includes(rule.unlockMemoryCardId)) {
      unlockMemoryCardIds.push(rule.unlockMemoryCardId);
    }

    if (rule.completesBeatId) {
      const targetBeat = chapterBeats.find((b) => b.id === rule.completesBeatId);
      // Key-choice events always complete their target beat immediately once resolved, regardless of minChapterTurn.
      const beatUnlocked = Boolean(rule.isKeyChoice) || isBeatTimeUnlocked(targetBeat);
      if (beatUnlocked) {
        completedBeatsSet.add(rule.completesBeatId);
        beatAdvancedThisTurn = true;
      }
    }

    if (rule.triggersEndingId) {
      triggeredEndingId = rule.triggersEndingId;
    }
  }

  // Re-evaluate `keyChoiceResolved` strictly across ALL currently active key-choice exclusive groups!
  // Supports multi-stage chapters so Stage 1 resolving never prematurely marks Stage 2 resolved!
  const activeKeyChoiceEventsNow = (params.chapter?.events || []).filter(
    (e) =>
      e.isKeyChoice &&
      matchesRuleConditions({
        flags: nextStoryFlags,
        stats: params.currentStats,
        bonds: params.currentBonds,
        whenFlags: e.whenFlags,
        forbidFlags: e.forbidFlags,
        requireStats: e.requireStats,
        requireBonds: e.requireBonds,
        flagCount: e.flagCount,
        minEvidenceCount: e.minEvidenceCount,
        maxEvidenceCount: e.maxEvidenceCount,
      })
  );
  const activeKeyGroups = new Set<string>();
  const resolvedKeyGroups = new Set<string>();
  let hasUngroupedKeyChoice = false;
  let resolvedUngroupedKeyChoice = false;
  for (const e of activeKeyChoiceEventsNow) {
    if (e.exclusiveGroup) {
      activeKeyGroups.add(e.exclusiveGroup);
      if (triggeredSet.has(e.id)) resolvedKeyGroups.add(e.exclusiveGroup);
    } else {
      hasUngroupedKeyChoice = true;
      if (triggeredSet.has(e.id)) resolvedUngroupedKeyChoice = true;
    }
  }
  const keyChoiceResolved = hasUndecidedRoute(params.chapter, nextStoryFlags)
    ? false
    : activeKeyChoiceEventsNow.length === 0
      ? true
      : Array.from(activeKeyGroups).every((g) => resolvedKeyGroups.has(g)) &&
        (!hasUngroupedKeyChoice || resolvedUngroupedKeyChoice);

  // Out-of-order beat recording (still respects each beat's minChapterTurn & max-1 non-event beat per turn!):
  // If an earlier beat was missed in [[meta]], later played beats are STILL recorded instead of freezing the whole chapter!
  if (!beatAdvancedThisTurn) {
    for (const reportedBeatId of params.reportedBeatIds || []) {
      if (completedBeatsSet.has(reportedBeatId)) continue;
      const beat = beatById.get(reportedBeatId);
      if (!beat) continue;
      const unlocked = isBeatTimeUnlocked(beat);
      if (unlocked) {
        completedBeatsSet.add(beat.id);
        break; // At most 1 new non-event beat per turn so chapters still breathe naturally
      }
    }
  }

  return {
    computedDeltas,
    computedBondDeltas,
    lockedRouteCharacterId,
    unlockMemoryCardIds,
    nextStoryFlags,
    nextTriggeredEvents: Array.from(triggeredSet),
    nextCompletedBeats: Array.from(completedBeatsSet),
    nextBadEndWarnings,
    nextDeferredDeltas,
    triggeredBadEndId,
    warnedBadEndId,
    triggeredEndingId,
    keyChoiceResolved,
  };
}

function getInitialBondsFromConfig(worldConfig: WorldConfig): Record<string, number> {
  const bonds: Record<string, number> = {};
  for (const ch of worldConfig.characters || []) {
    if (ch.romanceable || ch.bondConfig) {
      bonds[ch.id] = ch.bondConfig?.initial ?? 0;
    }
  }
  return bonds;
}

/**
 * Computes exact deterministic state (`stats`, `scene`, `turnCount`, branch-scoped memory)
 * when switching or rewinding to any turn node.
 * Prevents branch-hop stat farming and future-memory leakage while keeping session-wide `unlockedEndings` sticky.
 */
export function computeStateAtTurnNode(params: {
  allTurns: TurnTreeNode[];
  targetTurnId: string | null;
  worldConfig: WorldConfig;
  doorId: string;
}): {
  stats: Record<string, number>;
  scene: SessionSceneState;
  turnCount: number;
  autoMemorySummary?: string;
  lastMemoryTurn: number;
  chapterIndex: number;
  chapterTurnCount: number;
  storyFlags: Record<string, string | boolean>;
  completedBeats: string[];
  triggeredEvents: string[];
  badEndWarnings: Record<string, number>;
  deferredDeltas: DeferredStatDelta[];
  characterBonds: Record<string, number>;
  chapterBondGains: Record<string, number>;
  chapterBondPhases: Record<string, 'day' | 'night' | 'both'>;
  metCharacterIds: string[];
  lockedRouteCharacterId?: string;
  characterBoundaryCooldown: Record<string, number>;
  unlockedMemoryCards: string[];
  stalledTurns: number;
  revealedSafeTruths: Record<string, number>;
  vulnerabilityCooldown: number;
  hookPromptedChapterIndex?: number;
  arcComplete: boolean;
} {
  const doors = getWorldOpenings(params.worldConfig);
  const door = doors.find((d) => d.id === params.doorId) || doors[0];
  const initialBonds = getInitialBondsFromConfig(params.worldConfig);
  const initialPresent = resolveInitialPresentCharacterIds({
    config: params.worldConfig,
    chapter: params.worldConfig.chapters?.[0],
    flags: {},
    openingProse: door.narration,
  });
  const initialMet = [...initialPresent];
  const baseScene: SessionSceneState = {
    place: door.place,
    clock: door.clock,
    weather: door.weather,
    timeOfDay: door.timeOfDay || 'night',
    bgR2Key: door.bgR2Key,
    emotion: 'neutral',
    stageCharacterId: params.worldConfig.characters?.[0]?.id,
    presentCharacterIds: initialPresent,
  };

  if (!params.targetTurnId) {
    return {
      stats: getInitialStats(params.worldConfig.stats),
      scene: baseScene,
      turnCount: 0,
      autoMemorySummary: undefined,
      lastMemoryTurn: 0,
      chapterIndex: 0,
      chapterTurnCount: 0,
      storyFlags: {},
      completedBeats: [],
      triggeredEvents: [],
      badEndWarnings: {},
      deferredDeltas: [],
      characterBonds: initialBonds,
      chapterBondGains: {},
      chapterBondPhases: {},
      metCharacterIds: initialMet,
      lockedRouteCharacterId: undefined,
      characterBoundaryCooldown: {},
      unlockedMemoryCards: [],
      stalledTurns: 0,
      revealedSafeTruths: {},
      vulnerabilityCooldown: 0,
      hookPromptedChapterIndex: undefined,
      arcComplete: false,
    };
  }

  const lineage = buildActiveBranchLineage(params.allTurns, params.targetTurnId);
  const assistantTurns = lineage.filter((t) => t.role === 'assistant');
  const lastAssistant = assistantTurns[assistantTurns.length - 1];
  const branchMemory = resolveBranchMemoryAtLineage(lineage);

  const chapterIndex =
    typeof lastAssistant?.meta?.chapterIndexAfter === 'number'
      ? lastAssistant.meta.chapterIndexAfter
      : 0;
  const chapterTurnCount =
    typeof lastAssistant?.meta?.chapterTurnCountAfter === 'number'
      ? lastAssistant.meta.chapterTurnCountAfter
      : assistantTurns.length;
  const storyFlags = lastAssistant?.meta?.storyFlagsAfter
    ? { ...lastAssistant.meta.storyFlagsAfter }
    : {};
  const completedBeats = Array.isArray(lastAssistant?.meta?.completedBeatsAfter)
    ? [...lastAssistant.meta.completedBeatsAfter]
    : [];
  const triggeredEvents = Array.isArray(lastAssistant?.meta?.triggeredEventsAfter)
    ? [...lastAssistant.meta.triggeredEventsAfter]
    : [];
  const badEndWarnings = lastAssistant?.meta?.badEndWarningsAfter
    ? { ...lastAssistant.meta.badEndWarningsAfter }
    : {};
  const deferredDeltas = Array.isArray(lastAssistant?.meta?.deferredDeltasAfter)
    ? [...lastAssistant.meta.deferredDeltasAfter]
    : [];
  const characterBonds = lastAssistant?.meta?.characterBondsAfter
    ? { ...initialBonds, ...lastAssistant.meta.characterBondsAfter }
    : initialBonds;
  const chapterBondGains = lastAssistant?.meta?.chapterBondGainsAfter
    ? { ...lastAssistant.meta.chapterBondGainsAfter }
    : {};
  const chapterBondPhases = lastAssistant?.meta?.chapterBondPhasesAfter
    ? { ...lastAssistant.meta.chapterBondPhasesAfter }
    : {};
  const metCharacterIds = Array.isArray(lastAssistant?.meta?.metCharacterIdsAfter)
    ? [...lastAssistant.meta.metCharacterIdsAfter]
    : initialMet;
  const lockedRouteCharacterId = lastAssistant?.meta?.lockedRouteCharacterIdAfter;
  const characterBoundaryCooldown = lastAssistant?.meta?.characterBoundaryCooldownAfter
    ? { ...lastAssistant.meta.characterBoundaryCooldownAfter }
    : {};
  const unlockedMemoryCards = Array.isArray(lastAssistant?.meta?.unlockedMemoryCardsAfter)
    ? [...lastAssistant.meta.unlockedMemoryCardsAfter]
    : [];
  const stalledTurns =
    typeof lastAssistant?.meta?.stalledTurnsAfter === 'number'
      ? Math.max(0, lastAssistant.meta.stalledTurnsAfter)
      : 0;
  const revealedSafeTruths = lastAssistant?.meta?.revealedSafeTruthsAfter
    ? { ...lastAssistant.meta.revealedSafeTruthsAfter }
    : {};
  const vulnerabilityCooldown =
    typeof lastAssistant?.meta?.vulnerabilityCooldownAfter === 'number'
      ? Math.max(0, lastAssistant.meta.vulnerabilityCooldownAfter)
      : 0;
  const hookPromptedChapterIndex =
    typeof lastAssistant?.meta?.hookPromptedChapterIndexAfter === 'number'
      ? lastAssistant.meta.hookPromptedChapterIndexAfter
      : undefined;
  const arcComplete = Boolean(lastAssistant?.meta?.arcCompleteAfter);

  if (lastAssistant?.meta?.statsAfter && lastAssistant.meta.sceneAfter) {
    return {
      stats: { ...lastAssistant.meta.statsAfter },
      scene: { ...lastAssistant.meta.sceneAfter },
      turnCount: assistantTurns.length,
      autoMemorySummary: branchMemory.autoMemorySummary,
      lastMemoryTurn: branchMemory.lastMemoryTurn,
      chapterIndex,
      chapterTurnCount,
      storyFlags,
      completedBeats,
      triggeredEvents,
      badEndWarnings,
      deferredDeltas,
      characterBonds,
      chapterBondGains,
      chapterBondPhases,
      metCharacterIds,
      lockedRouteCharacterId,
      characterBoundaryCooldown,
      unlockedMemoryCards,
      stalledTurns,
      revealedSafeTruths,
      vulnerabilityCooldown,
      hookPromptedChapterIndex,
      arcComplete,
    };
  }

  return {
    stats: getInitialStats(params.worldConfig.stats),
    scene: baseScene,
    turnCount: assistantTurns.length,
    autoMemorySummary: branchMemory.autoMemorySummary,
    lastMemoryTurn: branchMemory.lastMemoryTurn,
    chapterIndex,
    chapterTurnCount,
    storyFlags,
    completedBeats,
    triggeredEvents,
    badEndWarnings,
    deferredDeltas,
    characterBonds,
    chapterBondGains,
    chapterBondPhases,
    metCharacterIds,
    lockedRouteCharacterId,
    characterBoundaryCooldown,
    unlockedMemoryCards,
    stalledTurns,
    revealedSafeTruths,
    vulnerabilityCooldown,
    hookPromptedChapterIndex,
    arcComplete,
  };
}

/**
 * Pure generic stall-counter update:
 * - Player-paced quiet/tender lingering (`turnOutput === 'linger'`) is NEVER treated as an empty stall.
 * - Any concrete structural change OR verified non-structural output (`new_info`, `trade`,
 *   `vulnerability`, `interruption`) resets `stalledTurns` to `0`.
 * - Self-reported `plot_advance` is ONLY trusted when actual structural state changed (prevents
 *   false self-reports from hiding empty stalls).
 * - Only genuinely empty turns increment `stalledTurns`.
 */
export function computeNextStalledTurns(params: {
  previousStalledTurns: number;
  turnOutput?: string;
  beatCompleted: boolean;
  eventTriggered: boolean;
  placeChanged: boolean;
  chapterAdvanced: boolean;
  endingUnlocked: boolean;
  memoryCardUnlocked: boolean;
  statOrBondChanged: boolean;
}): number {
  if (params.chapterAdvanced) return 0;
  if (params.turnOutput === 'linger') return 0;
  const madeStructuralProgress =
    params.beatCompleted ||
    params.eventTriggered ||
    params.placeChanged ||
    params.endingUnlocked ||
    params.memoryCardUnlocked ||
    params.statOrBondChanged;
  if (madeStructuralProgress) return 0;
  if (
    params.turnOutput === 'new_info' ||
    params.turnOutput === 'trade' ||
    params.turnOutput === 'vulnerability' ||
    params.turnOutput === 'interruption'
  ) {
    return 0;
  }
  return Math.max(0, params.previousStalledTurns) + 1;
}

/**
 * Composure cooldown for `vulnerability` outputs: after a character lets their guard crack,
 * enforce a 3-turn cooldown before allowing another vulnerability turn (resets on chapter transition).
 */
export function computeNextVulnerabilityCooldown(params: {
  previousCooldown: number;
  turnOutput?: string;
  chapterAdvanced: boolean;
}): number {
  if (params.chapterAdvanced) return 0;
  if (params.turnOutput === 'vulnerability') return 3;
  return Math.max(0, params.previousCooldown - 1);
}

const PASSAGE_STOPWORDS = new Set([
  'about', 'after', 'again', 'against', 'before', 'behind', 'below', 'between',
  'could', 'first', 'front', 'house', 'never', 'night', 'other', 'shall', 'should',
  'still', 'their', 'there', 'these', 'thing', 'those', 'three', 'through', 'under',
  'until', 'where', 'which', 'while', 'without', 'would', 'yours', 'chapter',
]);

function extractDistinctiveTokens(text: string, excludedWords: Set<string>): string[] {
  return Array.from(
    new Set(
      (text.toLowerCase().match(/[a-z]{5,}/g) || []).filter(
        (w) => !PASSAGE_STOPWORDS.has(w) && !excludedWords.has(w)
      )
    )
  );
}

/**
 * Checks whether a canonical `closingProseByFlag` block should be skipped because the model
 * ALREADY narrated that exact outcome in THIS turn's prose.
 * Uses ONLY explicit `skipIfMentionedKeywords` (whole-word match on THIS turn only) so
 * investigation/setup turns mentioning the same characters, places, or props never falsely swallow
 * a canonical closing passage.
 */
export function shouldSkipClosingProse(
  currentTurnProse: string,
  skipIfMentionedKeywords?: string[]
): boolean {
  if (!currentTurnProse.trim() || !skipIfMentionedKeywords || skipIfMentionedKeywords.length === 0) {
    return false;
  }
  const lower = currentTurnProse.toLowerCase();
  const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return skipIfMentionedKeywords.some((kw) => {
    const clean = kw.trim();
    return Boolean(clean) && new RegExp(`\\b${escapeRegex(clean)}\\b`, 'i').test(lower);
  });
}

/**
 * Determines whether the model actually delivered the chapter's non-prose `chapterHook`
 * during THIS turn (used solely to avoid re-prompting the hook on the very next turn if
 * the chapter did not advance yet).
 * Returns true if the model explicitly requested `advanceChapter: true`, OR if THIS turn's prose
 * covers >= 70% of the hook's distinctive non-proper-noun words (excluding character & place names).
 */
export function didModelDeliverChapterHook(params: {
  turnProse: string;
  chapterHook?: string;
  modelRequestedAdvanceChapter: boolean;
  characterNames?: string[];
  placeNames?: string[];
}): boolean {
  if (params.modelRequestedAdvanceChapter) return true;
  const hook = params.chapterHook?.trim();
  if (!hook || !params.turnProse.trim()) return false;

  const excluded = new Set<string>();
  for (const label of [...(params.characterNames || []), ...(params.placeNames || [])]) {
    for (const tok of label.toLowerCase().match(/[a-z]{5,}/g) || []) {
      excluded.add(tok);
    }
  }

  const hookTokens = extractDistinctiveTokens(hook, excluded);
  if (hookTokens.length === 0) return false;
  const proseTokenSet = new Set(extractDistinctiveTokens(params.turnProse, excluded));
  let hits = 0;
  for (const tok of hookTokens) {
    if (proseTokenSet.has(tok)) hits += 1;
  }
  const minHits = Math.min(4, hookTokens.length);
  return hits >= minHits && hits / hookTokens.length >= 0.7;
}

/**
 * SillyTavern-compatible selective keyword Lorebook matcher.
 * Scans the last 3 turns + current user input and returns up to top 4 entries (~800 token budget).
 */
export function matchLorebookEntries(params: {
  lorebook: LorebookEntry[];
  recentTexts: string[];
  maxEntries?: number;
  maxChars?: number;
}): LorebookEntry[] {
  const maxEntries = params.maxEntries ?? 4;
  const maxChars = params.maxChars ?? 3200; // ~800 tokens
  const haystack = params.recentTexts.join('\n').toLowerCase();

  const matched: LorebookEntry[] = [];
  let charBudget = 0;

  for (const entry of params.lorebook) {
    if (matched.length >= maxEntries) break;
    const isMatch = entry.keys.some((k) => {
      const clean = k.trim().toLowerCase();
      return clean.length > 0 && haystack.includes(clean);
    });
    if (isMatch && charBudget + entry.content.length <= maxChars) {
      matched.push(entry);
      charBudget += entry.content.length;
    }
  }

  return matched;
}

export function inferTimeOfDayFromClock(clock: string, fallback: 'day' | 'dusk' | 'night' = 'night'): 'day' | 'dusk' | 'night' {
  const lower = clock.toLowerCase();
  if (lower.includes('dawn') || lower.includes('morning') || lower.includes('noon') || lower.includes('afternoon')) {
    return 'day';
  }
  if (lower.includes('dusk') || lower.includes('sunset') || lower.includes('twilight') || lower.includes('evening')) {
    return 'dusk';
  }
  if (lower.includes('midnight') || lower.includes('night') || lower.includes('23:') || lower.includes('00:') || lower.includes('01:') || lower.includes('02:')) {
    return 'night';
  }
  const hourMatch = lower.match(/\b(\d{1,2}):\d{2}\b/);
  if (hourMatch) {
    const h = parseInt(hourMatch[1], 10);
    if (h >= 6 && h < 17) return 'day';
    if (h >= 17 && h < 20) return 'dusk';
    return 'night';
  }
  return fallback;
}

/**
 * Pure, zero-coupling helper: returns the chapter's unresolved `isKeyChoice` events
 * that are currently unlocked (or unlocked by `stagingBeatId` during the current turn).
 * Works uniformly for any world/story authored in Studio UI or seed data.
 */
export function getActiveKeyChoiceEvents(params: {
  chapter?: WorldChapterConfig;
  completedBeats: string[];
  triggeredEvents: string[];
  stagingBeatId?: string;
  storyFlags?: Record<string, string | boolean>;
  currentStats?: Record<string, number>;
  currentBonds?: Record<string, number>;
}): WorldChapterEventRule[] {
  const { chapter, completedBeats, triggeredEvents, stagingBeatId } = params;
  const flags = params.storyFlags || {};
  const stats = params.currentStats;
  const bonds = params.currentBonds;
  if (!chapter?.events || chapter.events.length === 0) return [];

  const triggeredSet = new Set(triggeredEvents);
  const resolvedGroups = new Set<string>();
  for (const e of chapter.events) {
    if (e.isKeyChoice && e.exclusiveGroup && triggeredSet.has(e.id)) {
      resolvedGroups.add(e.exclusiveGroup);
    }
  }

  const availableBeats = new Set(completedBeats);
  if (stagingBeatId) availableBeats.add(stagingBeatId);

  const stagingBeat = stagingBeatId
    ? chapter.beats?.find(
        (b) =>
          b.id === stagingBeatId &&
          matchesRuleConditions({
            flags,
            stats,
            bonds,
            whenFlags: b.whenFlags,
            forbidFlags: b.forbidFlags,
            requireStats: b.requireStats,
            requireBonds: b.requireBonds,
            minEvidenceCount: b.minEvidenceCount,
            maxEvidenceCount: b.maxEvidenceCount,
          })
      )
    : undefined;

  return chapter.events.filter((e) => {
    if (!e.isKeyChoice) return false;
    if (triggeredSet.has(e.id)) return false;
    if (e.exclusiveGroup && resolvedGroups.has(e.exclusiveGroup)) return false;
    if (
      !matchesRuleConditions({
        flags,
        stats,
        bonds,
        whenFlags: e.whenFlags,
        forbidFlags: e.forbidFlags,
        requireStats: e.requireStats,
        requireBonds: e.requireBonds,
        flagCount: e.flagCount,
        minEvidenceCount: e.minEvidenceCount,
        maxEvidenceCount: e.maxEvidenceCount,
      })
    ) {
      return false;
    }
    if (e.requiresCompletedBeatId) {
      return availableBeats.has(e.requiresCompletedBeatId);
    }
    if (stagingBeat?.isKeyChoice) {
      return !e.completesBeatId || e.completesBeatId === stagingBeat.id;
    }
    if (e.completesBeatId && stagingBeatId === e.completesBeatId) return true;
    return false;
  });
}

export function resolvePinnedKeyChoiceSuggestions(params: {
  chapter?: WorldChapterConfig;
  priorCompletedBeats: string[];
  nextCompletedBeats: string[];
  nextTriggeredEvents: string[];
  chapterTurnCountAfter: number;
  storyFlags?: Record<string, string | boolean>;
  currentStats?: Record<string, number>;
  currentBonds?: Record<string, number>;
}): SuggestedReplyItem[] | null {
  const {
    chapter,
    priorCompletedBeats,
    nextCompletedBeats,
    nextTriggeredEvents,
  } = params;
  const flags = params.storyFlags || {};
  const stats = params.currentStats;
  const bonds = params.currentBonds;
  if (!chapter?.events || chapter.events.length === 0) return null;

  const triggeredSet = new Set(nextTriggeredEvents);
  const resolvedGroups = new Set<string>();
  for (const e of chapter.events) {
    if (e.isKeyChoice && e.exclusiveGroup && triggeredSet.has(e.id)) {
      resolvedGroups.add(e.exclusiveGroup);
    }
  }

  const priorSet = new Set(priorCompletedBeats);
  const nextSet = new Set(nextCompletedBeats);
  const activeBeats = (chapter.beats || []).filter((b) =>
    matchesRuleConditions({
      flags,
      stats,
      bonds,
      whenFlags: b.whenFlags,
      forbidFlags: b.forbidFlags,
      requireStats: b.requireStats,
      requireBonds: b.requireBonds,
      flagCount: b.flagCount,
      minEvidenceCount: b.minEvidenceCount,
      maxEvidenceCount: b.maxEvidenceCount,
    })
  );
  const priorNextUncompleted = activeBeats.find((b) => !priorSet.has(b.id));
  const nextUncompletedBeat = activeBeats.find((b) => !nextSet.has(b.id));

  // Scope unlocked choice suggestions to unresolved exclusiveGroups / current active beat!
  const unlockedKeyEvents = chapter.events.filter(
    (e) =>
      e.isKeyChoice &&
      !triggeredSet.has(e.id) &&
      (!e.exclusiveGroup || !resolvedGroups.has(e.exclusiveGroup)) &&
      matchesRuleConditions({
        flags,
        stats,
        bonds,
        whenFlags: e.whenFlags,
        forbidFlags: e.forbidFlags,
        requireStats: e.requireStats,
        requireBonds: e.requireBonds,
        flagCount: e.flagCount,
        minEvidenceCount: e.minEvidenceCount,
        maxEvidenceCount: e.maxEvidenceCount,
      }) &&
      Boolean(e.choiceSuggestion?.text?.trim()) &&
      (!e.requiresCompletedBeatId || nextSet.has(e.requiresCompletedBeatId)) &&
      (!nextUncompletedBeat?.isKeyChoice ||
        !e.completesBeatId ||
        e.completesBeatId === nextUncompletedBeat.id)
  );

  const minSuggestions = chapter.isFinale ? 1 : 2;
  if (unlockedKeyEvents.length < minSuggestions) return null;

  const justCompletedPrereq = unlockedKeyEvents.some(
    (e) =>
      Boolean(e.requiresCompletedBeatId) &&
      nextSet.has(e.requiresCompletedBeatId!) &&
      !priorSet.has(e.requiresCompletedBeatId!)
  );

  // Only show hardcoded canonical `choiceSuggestion` on the SINGLE turn the choice beat first opens
  // (or on a finale's final choice beat so only eligible endings are ever offered!).
  const justEnteredKeyChoiceBeat = Boolean(
    nextUncompletedBeat?.isKeyChoice && priorNextUncompleted?.id !== nextUncompletedBeat.id
  );
  const hasPrereqRule = unlockedKeyEvents.some((e) => Boolean(e.requiresCompletedBeatId));

  if (
    !chapter.isFinale &&
    (hasPrereqRule ? !justCompletedPrereq : !justEnteredKeyChoiceBeat)
  ) {
    return null;
  }

  const isRouteLockGroup = unlockedKeyEvents.some((e) => Boolean(e.lockRouteCharacterId));
  const maxPinned = isRouteLockGroup ? 6 : chapter.isFinale ? 4 : 3;

  return unlockedKeyEvents
    .slice(0, maxPinned)
    .map((e) => e.choiceSuggestion!)
    .filter((s) => Boolean(s?.text?.trim()));
}

/**
 * True when the currently pinned key-choice options belong to a route-lock decision
 * (at least one event in the active exclusiveGroup sets `lockRouteCharacterId`).
 */
export function isActiveRouteLockChoice(params: {
  chapter?: WorldChapterConfig;
  priorCompletedBeats: string[];
  nextCompletedBeats: string[];
  nextTriggeredEvents: string[];
  chapterTurnCountAfter?: number;
  storyFlags?: Record<string, string | boolean>;
  currentStats?: Record<string, number>;
  currentBonds?: Record<string, number>;
}): boolean {
  const { chapter, nextCompletedBeats, nextTriggeredEvents } = params;
  if (!chapter?.events?.some((e) => e.isKeyChoice && Boolean(e.lockRouteCharacterId))) {
    return false;
  }
  const pinned = resolvePinnedKeyChoiceSuggestions({
    ...params,
    chapterTurnCountAfter: params.chapterTurnCountAfter ?? 1,
  });
  if (!pinned || pinned.length === 0) return false;
  const triggeredSet = new Set(nextTriggeredEvents);
  const nextSet = new Set(nextCompletedBeats);
  return chapter.events.some(
    (e) =>
      e.isKeyChoice &&
      Boolean(e.lockRouteCharacterId) &&
      !triggeredSet.has(e.id) &&
      (!e.requiresCompletedBeatId || nextSet.has(e.requiresCompletedBeatId))
  );
}

const FINALE_RARITY_RANK: Record<WorldEndingConfig['rarity'], number> = {
  SSR: 4,
  SR: 3,
  R: 2,
  N: 1,
};

/**
 * Finale-only helper adjacent to `resolvePinnedKeyChoiceSuggestions`:
 * Returns up to 3 locked (condition-unmet) non-bad endings belonging to the same `exclusiveGroup`
 * as the currently active finale choice cards, carrying ONLY `{ rarity, title, hint }` (never
 * choice text, so locked paths never spoil execution). Sorted by rarity descending.
 */
export function resolveLockedFinaleChoices(params: {
  chapter?: WorldChapterConfig;
  endings: WorldEndingConfig[];
  characters?: WorldCharacterConfig[];
  priorCompletedBeats: string[];
  nextCompletedBeats: string[];
  nextTriggeredEvents: string[];
  chapterTurnCountAfter?: number;
  storyFlags?: Record<string, string | boolean>;
  currentStats?: Record<string, number>;
  currentBonds?: Record<string, number>;
}): LockedFinalChoice[] {
  const { chapter, endings, nextCompletedBeats, nextTriggeredEvents } = params;
  if (!chapter?.events || chapter.events.length === 0) return [];
  const hasRouteLockChoices = chapter.events.some((e) => e.isKeyChoice && Boolean(e.lockRouteCharacterId));
  if (!chapter.isFinale && !hasRouteLockChoices) return [];

  const flags = params.storyFlags || {};
  const stats = params.currentStats;
  const bonds = params.currentBonds;
  const triggeredSet = new Set(nextTriggeredEvents);
  const resolvedGroups = new Set<string>();
  for (const e of chapter.events) {
    if (e.isKeyChoice && e.exclusiveGroup && triggeredSet.has(e.id)) {
      resolvedGroups.add(e.exclusiveGroup);
    }
  }

  const nextSet = new Set(nextCompletedBeats);
  const activeBeats = (chapter.beats || []).filter((b) =>
    matchesRuleConditions({
      flags,
      stats,
      bonds,
      whenFlags: b.whenFlags,
      forbidFlags: b.forbidFlags,
      requireStats: b.requireStats,
      requireBonds: b.requireBonds,
      flagCount: b.flagCount,
      minEvidenceCount: b.minEvidenceCount,
      maxEvidenceCount: b.maxEvidenceCount,
    })
  );
  const nextUncompletedBeat = activeBeats.find((b) => !nextSet.has(b.id));

  const isInActiveChoiceScope = (e: WorldChapterEventRule) =>
    Boolean(e.isKeyChoice) &&
    !triggeredSet.has(e.id) &&
    (!e.exclusiveGroup || !resolvedGroups.has(e.exclusiveGroup)) &&
    (!e.requiresCompletedBeatId || nextSet.has(e.requiresCompletedBeatId)) &&
    (!nextUncompletedBeat?.isKeyChoice ||
      !e.completesBeatId ||
      e.completesBeatId === nextUncompletedBeat.id);

  // Identify the active finale OR route-lock exclusiveGroup(s) currently presenting selectable choices
  const activeFinaleGroups = new Set<string>();
  const activeRouteLockGroups = new Set<string>();
  const unlockedEndingIds = new Set<string>();
  const unlockedRouteCharIds = new Set<string>();
  for (const e of chapter.events) {
    if (!isInActiveChoiceScope(e)) continue;
    if (!e.choiceSuggestion?.text?.trim()) continue;
    const eligible = matchesRuleConditions({
      flags,
      stats,
      bonds,
      whenFlags: e.whenFlags,
      forbidFlags: e.forbidFlags,
      requireStats: e.requireStats,
      requireBonds: e.requireBonds,
      flagCount: e.flagCount,
      minEvidenceCount: e.minEvidenceCount,
      maxEvidenceCount: e.maxEvidenceCount,
    });
    if (!eligible) continue;
    if (chapter.isFinale && e.triggersEndingId) {
      unlockedEndingIds.add(e.triggersEndingId);
      if (e.exclusiveGroup) activeFinaleGroups.add(e.exclusiveGroup);
    }
    if (e.exclusiveGroup && hasRouteLockChoices) {
      activeRouteLockGroups.add(e.exclusiveGroup);
      if (e.lockRouteCharacterId) unlockedRouteCharIds.add(e.lockRouteCharacterId);
    }
  }

  if (activeFinaleGroups.size === 0 && activeRouteLockGroups.size === 0) return [];

  const endingById = new Map<string, WorldEndingConfig>();
  for (const end of endings) endingById.set(end.id, end);
  const charById = new Map<string, WorldCharacterConfig>();
  for (const c of params.characters || []) charById.set(c.id, c);

  const locked: Array<{ endingId: string; item: LockedFinalChoice }> = [];
  const seenEndingIds = new Set<string>();
  const seenRouteCharIds = new Set<string>();

  for (const e of chapter.events) {
    if (!isInActiveChoiceScope(e)) continue;
    if (!e.exclusiveGroup) continue;

    const eligible = matchesRuleConditions({
      flags,
      stats,
      bonds,
      whenFlags: e.whenFlags,
      forbidFlags: e.forbidFlags,
      requireStats: e.requireStats,
      requireBonds: e.requireBonds,
      flagCount: e.flagCount,
      minEvidenceCount: e.minEvidenceCount,
      maxEvidenceCount: e.maxEvidenceCount,
    });
    if (eligible) continue;

    if (chapter.isFinale && activeFinaleGroups.has(e.exclusiveGroup) && e.triggersEndingId) {
      if (unlockedEndingIds.has(e.triggersEndingId) || seenEndingIds.has(e.triggersEndingId)) continue;
      const ending = endingById.get(e.triggersEndingId);
      if (!ending || ending.category === 'bad') continue;

      seenEndingIds.add(ending.id);
      locked.push({
        endingId: ending.id,
        item: {
          rarity: ending.rarity,
          title: ending.title,
          hint: (ending.hint || '').trim(),
        },
      });
      continue;
    }

    if (!chapter.isFinale && activeRouteLockGroups.has(e.exclusiveGroup) && e.lockRouteCharacterId) {
      const charId = e.lockRouteCharacterId;
      if (unlockedRouteCharIds.has(charId) || seenRouteCharIds.has(charId)) continue;
      seenRouteCharIds.add(charId);
      const ch = charById.get(charId);
      const routeEnd = endings.find((end) => end.routeCharacterId === charId && end.category !== 'bad');
      const label = ch?.name || charId;
      const hint =
        routeEnd?.hint?.trim() ||
        `Deepen your bond with ${label} through their story milestones to unlock this route.`;
      locked.push({
        endingId: `route:${charId}`,
        item: {
          rarity: routeEnd?.rarity || 'SR',
          title: `${label} Route`,
          hint,
        },
      });
    }
  }

  return locked
    .sort((a, b) => (FINALE_RARITY_RANK[b.item.rarity] || 0) - (FINALE_RARITY_RANK[a.item.rarity] || 0))
    .slice(0, 3)
    .map((x) => x.item);
}

function hashSeed32(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function mulberry32(initial: number): () => number {
  let a = initial >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic Fisher-Yates shuffle seeded by a stable ID (e.g. assistantTurnId or sessionId).
 * Guarantees identical ordering across refreshes and branch rewinds without client-side shuffling.
 */
export function shuffleChoicesDeterministically<T>(items: readonly T[], seed: string): T[] {
  const out = [...items];
  if (out.length <= 1) return out;
  const rng = mulberry32(hashSeed32(seed));
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

/**
 * Truncates FIRST in author-defined order (so trailing overflow options in a finale with >4
 * eligible choices are dropped deterministically), THEN shuffles the kept choices by `seed`.
 */
export function truncateAndShuffleChoices<T>(
  items: readonly T[],
  maxCount: number,
  seed: string
): T[] {
  return shuffleChoicesDeterministically(items.slice(0, Math.max(0, maxCount)), seed);
}

/**
 * Pure generic helper: returns stage locations belonging strictly to future uncompleted beats
 * whose `minChapterTurn` has not been reached yet (excluding any location already used by an
 * unlocked/completed beat or the chapter's default location).
 */
export function getLockedFutureBeatPlaces(params: {
  chapter?: WorldChapterConfig;
  completedBeats: string[];
  storyFlags?: Record<string, string | boolean>;
  currentStats?: Record<string, number>;
  nextChapterTurnNumber: number;
  /** When true (e.g. >= 2 stalled turns), unlocks the single next incomplete beat's location early. */
  unlockNextBeat?: boolean;
}): string[] {
  const { chapter, completedBeats, nextChapterTurnNumber } = params;
  if (!chapter?.beats || chapter.beats.length === 0) return [];
  const flags = params.storyFlags || {};
  const completedSet = new Set(completedBeats);
  const activeBeats = chapter.beats.filter((b) =>
    matchesRuleConditions({
      flags,
      stats: params.currentStats,
      whenFlags: b.whenFlags,
      forbidFlags: b.forbidFlags,
      requireStats: b.requireStats,
      flagCount: b.flagCount,
      minEvidenceCount: b.minEvidenceCount,
      maxEvidenceCount: b.maxEvidenceCount,
    })
  );

  const nextPendingBeatId = activeBeats.find((b) => !completedSet.has(b.id))?.id;
  const isBeatUnlocked = (b: (typeof activeBeats)[number]): boolean =>
    completedSet.has(b.id) ||
    typeof b.minChapterTurn !== 'number' ||
    nextChapterTurnNumber >= b.minChapterTurn ||
    Boolean(params.unlockNextBeat && b.id === nextPendingBeatId);

  const unlockedPlaces = new Set<string>();
  if (chapter.defaultPlace?.trim()) {
    unlockedPlaces.add(chapter.defaultPlace.trim().toLowerCase());
  }
  for (const b of activeBeats) {
    if (!b.place?.trim()) continue;
    if (isBeatUnlocked(b)) {
      unlockedPlaces.add(b.place.trim().toLowerCase());
    }
  }

  const locked: string[] = [];
  const seen = new Set<string>();
  for (const b of activeBeats) {
    if (!b.place?.trim() || completedSet.has(b.id)) continue;
    if (!isBeatUnlocked(b)) {
      const norm = b.place.trim().toLowerCase();
      if (!unlockedPlaces.has(norm) && !seen.has(norm)) {
        seen.add(norm);
        locked.push(b.place.trim());
      }
    }
  }
  return locked;
}

export function isPlaceLockedByFutureBeat(params: {
  proposedPlace?: string;
  lockedPlaces: string[];
}): boolean {
  const proposed = params.proposedPlace?.trim().toLowerCase();
  if (!proposed || params.lockedPlaces.length === 0) return false;
  return params.lockedPlaces.some((locked) => {
    const normLocked = locked.toLowerCase();
    if (proposed === normLocked || proposed.includes(normLocked) || normLocked.includes(proposed)) {
      return true;
    }
    const lockedWords = normLocked.split(/\s+/).filter((w) => w.length >= 4);
    const significantTail = lockedWords[lockedWords.length - 1];
    return Boolean(significantTail && new RegExp(`\\b${significantTail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(proposed));
  });
}

export function characterHasSprites(
  character?: Pick<WorldCharacterConfig, 'sprites'> | null
): boolean {
  if (!character?.sprites) return false;
  return Object.values(character.sprites).some(
    (url) => typeof url === 'string' && url.trim().length > 0
  );
}

const EXPLICIT_SPEAKER_LINE_RE =
  /^\s*(?:\*{1,2})?([A-Za-z][A-Za-z0-9\s.'-]{0,40}|[\u4e00-\u9fff]{1,12})(?:\*{1,2})?\s*[:：]\s*(.+)$/;
const QUOTED_SPEECH_RE = /(?:"([^"\n]+)"|“([^”\n]+)”)/g;

function extractQuotedLength(text: string): number {
  let total = 0;
  for (const m of text.matchAll(QUOTED_SPEECH_RE)) {
    const inner = (m[1] || m[2] || '').trim();
    total += inner.length;
  }
  return total;
}

function findSingleReferencedCharacterInAttribution(
  paragraph: string,
  characters: WorldCharacterConfig[]
): WorldCharacterConfig | undefined {
  const attributionText = paragraph.replace(QUOTED_SPEECH_RE, ' ');
  const lower = attributionText.toLowerCase();
  const matched: WorldCharacterConfig[] = [];

  for (const ch of characters) {
    const candidates = [ch.name, ch.alias || '', ch.hiddenNameAlias || '']
      .flatMap((raw) => {
        const clean = raw.trim();
        if (!clean) return [];
        const parts = clean.split(/\s+/).filter((w) => w.length >= 3);
        return [clean, ...parts];
      })
      .map((s) => s.toLowerCase())
      .filter((s, idx, arr) => s.length >= 3 && arr.indexOf(s) === idx);

    const found = candidates.some((token) => {
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`\\b${escaped}\\b`, 'i').test(lower);
    });
    if (found) matched.push(ch);
  }

  return matched.length === 1 ? matched[0] : undefined;
}

/**
 * Extracts all known cast character IDs who actually speak dialogue in a prose block
 * (via explicit `Name: "..."` headers or single-character prose dialogue attributions).
 * Matches `name`, `alias`, and masked `hiddenNameAlias`.
 */
export function extractSpokenCharacterIdsFromProse(
  prose: string,
  characters: WorldCharacterConfig[]
): string[] {
  if (!prose?.trim() || !characters || characters.length === 0) return [];
  const found = new Set<string>();
  const lines = prose.split(/\r?\n+/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const explicitMatch = line.match(EXPLICIT_SPEAKER_LINE_RE);
    if (explicitMatch) {
      const label = explicitMatch[1].trim();
      const rest = explicitMatch[2].trim();
      const resolved = resolveSpeakerAvatar({ displaySpeaker: label, characters });
      if (resolved.matchedCharacter?.id && (extractQuotedLength(rest) > 0 || rest.length > 0)) {
        found.add(resolved.matchedCharacter.id);
        continue;
      }
    }

    if (extractQuotedLength(line) > 0) {
      const proseChar = findSingleReferencedCharacterInAttribution(line, characters);
      if (proseChar) {
        found.add(proseChar.id);
      }
    }
  }
  return Array.from(found);
}

/**
 * Single source of truth for resolving initial scene-level present character IDs
 * (used by session creation, chapter transition, pre-turn fallback, and root rewind):
 * 1. If `chapter.initialPresentCharacterIds` is explicitly set, use its living subset within the chapter cast.
 * 2. Else for multi-route worlds (2+ romanceable characters) with opening prose, prefer living cast members who speak in the opening prose.
 * 3. Else fall back to the living chapter cast (`castCharacterIds`, or all living characters in single-act worlds).
 */
export function resolveInitialPresentCharacterIds(params: {
  config: WorldConfig;
  chapter?: WorldChapterConfig;
  flags?: Record<string, string | boolean>;
  openingProse?: string;
}): string[] {
  const flags = params.flags || {};
  const chapterCastSet = params.chapter?.castCharacterIds?.length
    ? new Set(params.chapter.castCharacterIds)
    : null;
  const allowedCastIds = (params.config.characters || [])
    .filter((c) => (!chapterCastSet || chapterCastSet.has(c.id)) && flags[`${c.id}_status`] !== 'dead')
    .map((c) => c.id);
  const allowedSet = new Set(allowedCastIds);

  if (params.chapter?.initialPresentCharacterIds && params.chapter.initialPresentCharacterIds.length > 0) {
    const filtered = Array.from(
      new Set(params.chapter.initialPresentCharacterIds.filter((id) => allowedSet.has(id)))
    );
    if (filtered.length > 0) return filtered;
  }

  const romanceableCount = (params.config.characters || []).filter((c) => c.romanceable).length;
  if (romanceableCount >= 2 && params.openingProse?.trim()) {
    const spoken = extractSpokenCharacterIdsFromProse(
      params.openingProse,
      params.config.characters || []
    ).filter((id) => allowedSet.has(id));
    if (spoken.length > 0) return spoken;
  }

  return allowedCastIds;
}

/**
 * Determines the primary speaker of a turn directly from the generated prose (NOT blindly trusting
 * LLM meta.speaker), and resolves which cast member should stand on the visual stage:
 * - Counts spoken dialogue length per speaker from `Name: "..."` lines (reusing `resolveSpeakerAvatar`)
 *   and single-character prose dialogue attributions.
 * - If the primary speaker is a cast member WITH sprites, that character stands on stage.
 * - If the primary speaker has NO sprites (or is an unlisted NPC), the stage keeps the lead character.
 * - If NOBODY speaks in the turn, the stage keeps the previous turn's character.
 */
export function resolvePrimaryTurnSpeaker(params: {
  prose: string;
  characters: WorldCharacterConfig[];
  previousStageCharacterId?: string;
  metaSpeaker?: string;
}): {
  primarySpeakerName: string;
  primaryCharacter?: WorldCharacterConfig;
  stageCharacter: WorldCharacterConfig;
  hasSpokenLines: boolean;
} {
  const characters = params.characters || [];
  const lead = characters[0];
  const fallbackStageChar =
    (params.previousStageCharacterId
      ? characters.find(
          (c) =>
            c.id === params.previousStageCharacterId &&
            (c.id === lead?.id || characterHasSprites(c))
        )
      : undefined) || lead;

  if (!lead) {
    const emptyChar: WorldCharacterConfig = {
      id: 'lead',
      name: params.metaSpeaker?.trim() || 'Narrator',
      role: '',
      persona: '',
      greeting: '',
      coverR2Key: '',
      sprites: {},
    };
    return {
      primarySpeakerName: emptyChar.name,
      stageCharacter: emptyChar,
      hasSpokenLines: false,
    };
  }

  const counts = new Map<
    string,
    { score: number; speakerName: string; character?: WorldCharacterConfig }
  >();
  let totalQuotedLines = 0;

  const addScore = (
    key: string,
    score: number,
    speakerName: string,
    character?: WorldCharacterConfig
  ) => {
    if (score <= 0) return;
    const prev = counts.get(key);
    if (prev) {
      prev.score += score;
    } else {
      counts.set(key, { score, speakerName, character });
    }
  };

  const lines = (params.prose || '').split(/\r?\n+/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const explicitMatch = line.match(EXPLICIT_SPEAKER_LINE_RE);
    if (explicitMatch) {
      const label = explicitMatch[1].trim();
      const rest = explicitMatch[2].trim();
      const resolved = resolveSpeakerAvatar({ displaySpeaker: label, characters });
      const matchedChar = resolved.matchedCharacter
        ? characters.find((c) => c.id === resolved.matchedCharacter?.id)
        : undefined;
      const quotedLen = extractQuotedLength(rest);
      if (matchedChar || quotedLen > 0) {
        totalQuotedLines += 1;
        const score = quotedLen > 0 ? quotedLen : rest.length;
        const key = matchedChar ? `char:${matchedChar.id}` : `npc:${label.toLowerCase()}`;
        addScore(key, score, matchedChar ? matchedChar.name : label, matchedChar);
        continue;
      }
    }

    const quotedLen = extractQuotedLength(line);
    if (quotedLen > 0) {
      totalQuotedLines += 1;
      const proseChar = findSingleReferencedCharacterInAttribution(line, characters);
      if (proseChar) {
        addScore(`char:${proseChar.id}`, quotedLen, proseChar.name, proseChar);
      }
    }
  }

  let best: { score: number; speakerName: string; character?: WorldCharacterConfig } | null = null;
  for (const entry of counts.values()) {
    if (!best || entry.score > best.score) {
      best = entry;
    }
  }

  // Only allow metaSpeaker tiebreaker when prose actually contained quoted dialogue without an
  // explicit attribution — NEVER when nobody spoke in the turn.
  if (!best && totalQuotedLines > 0 && params.metaSpeaker?.trim()) {
    const resolved = resolveSpeakerAvatar({
      displaySpeaker: params.metaSpeaker.trim(),
      characters,
    });
    const matchedChar = resolved.matchedCharacter
      ? characters.find((c) => c.id === resolved.matchedCharacter?.id)
      : undefined;
    if (matchedChar) {
      best = { score: 1, speakerName: matchedChar.name, character: matchedChar };
    } else {
      best = { score: 1, speakerName: params.metaSpeaker.trim() };
    }
  }

  // Nobody spoke this turn -> keep previous stage character!
  if (!best) {
    return {
      primarySpeakerName: fallbackStageChar.name,
      primaryCharacter: fallbackStageChar,
      stageCharacter: fallbackStageChar,
      hasSpokenLines: false,
    };
  }

  const stageCharacter =
    best.character && characterHasSprites(best.character) ? best.character : lead;

  return {
    primarySpeakerName: best.speakerName,
    primaryCharacter: best.character,
    stageCharacter,
    hasSpokenLines: true,
  };
}
