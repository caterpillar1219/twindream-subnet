var __defProp = Object.defineProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// src/cli.ts
import fs from "node:fs";

// src/lib/art-library.ts
var DEFAULT_LEAD_ART = "/art/covers/default-lead.svg";

// src/lib/story/state.ts
function getInitialStats(statsConfig) {
  const result = {};
  for (const stat2 of statsConfig) {
    result[stat2.id] = stat2.initial;
  }
  return result;
}
function applyStatDeltas(currentStats, deltas, statsConfig) {
  const nextStats = { ...currentStats };
  const appliedDeltas = {};
  for (const stat2 of statsConfig) {
    const base = typeof currentStats[stat2.id] === "number" ? currentStats[stat2.id] : stat2.initial;
    const rawDelta = deltas[stat2.id] ?? 0;
    const clamped = Math.max(stat2.min, Math.min(stat2.max, base + rawDelta));
    nextStats[stat2.id] = clamped;
    const actualDelta = clamped - base;
    if (actualDelta !== 0) {
      appliedDeltas[stat2.id] = actualDelta;
    }
  }
  return { nextStats, appliedDeltas };
}
var RARITY_RANK = {
  SSR: 4,
  SR: 3,
  R: 2,
  N: 1
};
function getEligibleEndings(params) {
  const unlockedSet = new Set(params.alreadyUnlockedIds);
  const candidates = [];
  const flags = params.storyFlags || {};
  params.endings.forEach((ending2, index) => {
    if (!params.allowReunlock && unlockedSet.has(ending2.id)) return;
    const minTurn = ending2.trigger.minTurn ?? 1;
    if (params.turnCount < minTurn) return;
    if (typeof ending2.trigger.minChapter === "number" && typeof params.chapterNumber === "number" && params.chapterNumber < ending2.trigger.minChapter) {
      return;
    }
    if (!matchesRuleConditions({
      flags,
      stats: params.statsAfter,
      bonds: params.bondsAfter,
      whenFlags: { ...ending2.trigger.requireFlags, ...ending2.trigger.whenFlags },
      forbidFlags: ending2.trigger.forbidFlags,
      requireStats: ending2.trigger.requireStats,
      requireBonds: ending2.trigger.requireBonds,
      flagCount: ending2.trigger.flagCount,
      minEvidenceCount: ending2.trigger.minEvidenceCount,
      maxEvidenceCount: ending2.trigger.maxEvidenceCount
    })) {
      return;
    }
    candidates.push({ ending: ending2, index });
  });
  candidates.sort((a, b) => {
    const rarityDiff = RARITY_RANK[b.ending.rarity] - RARITY_RANK[a.ending.rarity];
    if (rarityDiff !== 0) return rarityDiff;
    return a.index - b.index;
  });
  return candidates.map((c) => c.ending);
}
function evaluateEndingTrigger(params) {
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
function flagsMatchCondition(flags, condition) {
  if (!condition) return true;
  return Object.entries(condition).every(([k, expected]) => flags[k] === expected);
}
function matchesRuleConditions(params) {
  if (!flagsMatchCondition(params.flags, params.whenFlags)) return false;
  if (params.forbidFlags) {
    for (const [fk, forbiddenVal] of Object.entries(params.forbidFlags)) {
      if (params.flags[fk] === forbiddenVal) return false;
    }
  }
  if (params.flagCount && params.flagCount.keys.length > 0) {
    const matchedKeys = params.flagCount.keys.filter((k) => params.flags[k] === true).length;
    if (typeof params.flagCount.min === "number" && matchedKeys < params.flagCount.min) {
      return false;
    }
    if (typeof params.flagCount.max === "number" && matchedKeys > params.flagCount.max) {
      return false;
    }
  }
  if (typeof params.minEvidenceCount === "number" || typeof params.maxEvidenceCount === "number") {
    const evidenceCount = countEvidenceFlags(params.flags);
    if (typeof params.minEvidenceCount === "number" && evidenceCount < params.minEvidenceCount) {
      return false;
    }
    if (typeof params.maxEvidenceCount === "number" && evidenceCount > params.maxEvidenceCount) {
      return false;
    }
  }
  if (params.requireStats) {
    const stats = params.stats || {};
    for (const [statId, bound] of Object.entries(params.requireStats)) {
      const val = stats[statId] ?? 0;
      if (typeof bound === "number") {
        if (val < bound) return false;
      } else if (bound && typeof bound === "object") {
        if (typeof bound.min === "number" && val < bound.min) return false;
        if (typeof bound.max === "number" && val > bound.max) return false;
      }
    }
  }
  if (params.requireBonds) {
    const bonds = params.bonds || {};
    for (const [charId, bound] of Object.entries(params.requireBonds)) {
      const val = bonds[charId] ?? 0;
      if (typeof bound === "number") {
        if (val < bound) return false;
      } else if (bound && typeof bound === "object") {
        if (typeof bound.min === "number" && val < bound.min) return false;
        if (typeof bound.max === "number" && val > bound.max) return false;
      }
    }
  }
  return true;
}
function evaluateDerivedFlags(params) {
  if (!params.rules || params.rules.length === 0) return params.currentFlags;
  const nextFlags = { ...params.currentFlags };
  for (const rule of params.rules) {
    if (nextFlags[rule.flagKey] !== void 0) continue;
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
      maxEvidenceCount: rule.maxEvidenceCount
    });
    nextFlags[rule.flagKey] = passed ? rule.trueValue : rule.falseValue;
  }
  return nextFlags;
}
function hasUndecidedRoute(chapter2, flags) {
  const undecided = (chapter2?.derivedFlags || []).map((r) => r.flagKey).filter((key) => flags[key] === void 0);
  if (undecided.length === 0) return false;
  return [...chapter2?.beats || [], ...chapter2?.events || []].some(
    (item) => undecided.some((key) => item.whenFlags && key in item.whenFlags)
  );
}
function countEvidenceFlags(flags) {
  let count = 0;
  for (const [k, v] of Object.entries(flags)) {
    if (k.startsWith("proof_") && v === true) count += 1;
  }
  return count;
}
function normalizeForQuoteCheck(text2) {
  return text2.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}
function evidenceQuoteMatchesInput(quote, userInput) {
  if (!userInput || !userInput.trim()) return true;
  if (!quote || !quote.trim()) return false;
  const normInput = normalizeForQuoteCheck(userInput);
  const normQuote = normalizeForQuoteCheck(quote);
  if (!normQuote || normQuote.length < 4) return false;
  if (normInput.includes(normQuote)) return true;
  const quoteWords = normQuote.split(" ").filter((w) => w.length >= 3);
  if (quoteWords.length === 0) return false;
  const inputWordSet = new Set(normInput.split(" "));
  const matched = quoteWords.filter((w) => inputWordSet.has(w)).length;
  return matched / quoteWords.length >= 0.65;
}
function resolveChapterEvents(params) {
  const rules = [
    ...params.chapter?.events || [],
    ...params.globalEvents || []
  ];
  const ruleById = /* @__PURE__ */ new Map();
  for (const r of rules) ruleById.set(r.id, r);
  const triggeredSet = new Set(params.priorTriggeredEvents);
  const completedBeatsSet = new Set(params.priorCompletedBeats);
  const nextStoryFlags = { ...params.priorStoryFlags };
  const nextBadEndWarnings = { ...params.priorBadEndWarnings };
  const nextDeferredDeltas = [...params.priorDeferredDeltas];
  const computedDeltas = {};
  const computedBondDeltas = {};
  const unlockMemoryCardIds = [];
  let lockedRouteCharacterId;
  const activeGroupWinner = /* @__PURE__ */ new Map();
  for (const priorId of triggeredSet) {
    const r = ruleById.get(priorId);
    if (r?.exclusiveGroup) {
      const existing = activeGroupWinner.get(r.exclusiveGroup);
      if (!existing || (r.exclusivePriority ?? 0) > (existing.exclusivePriority ?? 0)) {
        activeGroupWinner.set(r.exclusiveGroup, r);
      }
    }
  }
  let triggeredBadEndId;
  let warnedBadEndId;
  let triggeredEndingId;
  const chapterBeats = (params.chapter?.beats || []).filter(
    (b) => matchesRuleConditions({
      flags: nextStoryFlags,
      stats: params.currentStats,
      bonds: params.currentBonds,
      whenFlags: b.whenFlags,
      forbidFlags: b.forbidFlags,
      requireStats: b.requireStats,
      requireBonds: b.requireBonds,
      flagCount: b.flagCount,
      minEvidenceCount: b.minEvidenceCount,
      maxEvidenceCount: b.maxEvidenceCount
    })
  );
  const beatById = new Map(chapterBeats.map((b) => [b.id, b]));
  const nextPendingBeatId = chapterBeats.find((b) => !completedBeatsSet.has(b.id))?.id;
  const currentTurnNum = params.chapterTurnNumber ?? 99;
  const isBeatTimeUnlocked = (beat2) => !beat2 || typeof beat2.minChapterTurn !== "number" || currentTurnNum >= beat2.minChapterTurn || Boolean(params.pacingUnlocked && beat2.id === nextPendingBeatId);
  let beatAdvancedThisTurn = false;
  const sortedReported = [...params.reportedEvents].sort((a, b) => {
    const pa = ruleById.get(a)?.exclusivePriority ?? 0;
    const pb = ruleById.get(b)?.exclusivePriority ?? 0;
    return pb - pa;
  });
  for (const rawId of sortedReported) {
    const rule = ruleById.get(rawId);
    if (!rule) continue;
    if (!matchesRuleConditions({
      flags: nextStoryFlags,
      stats: params.currentStats,
      bonds: params.currentBonds,
      whenFlags: rule.whenFlags,
      forbidFlags: rule.forbidFlags,
      requireStats: rule.requireStats,
      requireBonds: rule.requireBonds,
      flagCount: rule.flagCount,
      minEvidenceCount: rule.minEvidenceCount,
      maxEvidenceCount: rule.maxEvidenceCount
    })) {
      continue;
    }
    const hasVerifiedQuote = !rule.requireEvidenceQuote || !params.userInput || !params.userInput.trim() || evidenceQuoteMatchesInput(params.reportedEventEvidence?.[rule.id], params.userInput);
    if (!hasVerifiedQuote) {
      continue;
    }
    if (rule.requiresCompletedBeatId && !completedBeatsSet.has(rule.requiresCompletedBeatId) && !(params.reportedBeatIds || []).includes(rule.requiresCompletedBeatId)) {
      const prereqBeat = beatById.get(rule.requiresCompletedBeatId);
      const prereqMinTurn = prereqBeat?.minChapterTurn ?? 3;
      const canAutoHealPrereq = Boolean(rule.requireEvidenceQuote && params.reportedEventEvidence?.[rule.id]) && (currentTurnNum >= prereqMinTurn || Boolean(params.pacingUnlocked && rule.requiresCompletedBeatId === nextPendingBeatId));
      if (!canAutoHealPrereq) {
        continue;
      }
      completedBeatsSet.add(rule.requiresCompletedBeatId);
    }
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
          continue;
        }
        if (existingWinner.setFlags) {
          for (const fk of Object.keys(existingWinner.setFlags)) {
            if (!rule.setFlags || !(fk in rule.setFlags)) {
              delete nextStoryFlags[fk];
            }
          }
        }
        if (existingWinner.deltas && typeof existingWinner.deferredUntilChapter !== "number") {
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
      if (typeof rule.deferredUntilChapter === "number") {
        nextDeferredDeltas.push({
          unlockChapter: rule.deferredUntilChapter,
          deltas: { ...rule.deltas },
          sourceEvent: rule.id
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
  const activeKeyChoiceEventsNow = (params.chapter?.events || []).filter(
    (e) => e.isKeyChoice && matchesRuleConditions({
      flags: nextStoryFlags,
      stats: params.currentStats,
      bonds: params.currentBonds,
      whenFlags: e.whenFlags,
      forbidFlags: e.forbidFlags,
      requireStats: e.requireStats,
      requireBonds: e.requireBonds,
      flagCount: e.flagCount,
      minEvidenceCount: e.minEvidenceCount,
      maxEvidenceCount: e.maxEvidenceCount
    })
  );
  const activeKeyGroups = /* @__PURE__ */ new Set();
  const resolvedKeyGroups = /* @__PURE__ */ new Set();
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
  const keyChoiceResolved = hasUndecidedRoute(params.chapter, nextStoryFlags) ? false : activeKeyChoiceEventsNow.length === 0 ? true : Array.from(activeKeyGroups).every((g) => resolvedKeyGroups.has(g)) && (!hasUngroupedKeyChoice || resolvedUngroupedKeyChoice);
  if (!beatAdvancedThisTurn) {
    for (const reportedBeatId of params.reportedBeatIds || []) {
      if (completedBeatsSet.has(reportedBeatId)) continue;
      const beat2 = beatById.get(reportedBeatId);
      if (!beat2) continue;
      const unlocked = isBeatTimeUnlocked(beat2);
      if (unlocked) {
        completedBeatsSet.add(beat2.id);
        break;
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
    keyChoiceResolved
  };
}
function getActiveKeyChoiceEvents(params) {
  const { chapter: chapter2, completedBeats, triggeredEvents, stagingBeatId } = params;
  const flags = params.storyFlags || {};
  const stats = params.currentStats;
  const bonds = params.currentBonds;
  if (!chapter2?.events || chapter2.events.length === 0) return [];
  const triggeredSet = new Set(triggeredEvents);
  const resolvedGroups = /* @__PURE__ */ new Set();
  for (const e of chapter2.events) {
    if (e.isKeyChoice && e.exclusiveGroup && triggeredSet.has(e.id)) {
      resolvedGroups.add(e.exclusiveGroup);
    }
  }
  const availableBeats = new Set(completedBeats);
  if (stagingBeatId) availableBeats.add(stagingBeatId);
  const stagingBeat = stagingBeatId ? chapter2.beats?.find(
    (b) => b.id === stagingBeatId && matchesRuleConditions({
      flags,
      stats,
      bonds,
      whenFlags: b.whenFlags,
      forbidFlags: b.forbidFlags,
      requireStats: b.requireStats,
      requireBonds: b.requireBonds,
      minEvidenceCount: b.minEvidenceCount,
      maxEvidenceCount: b.maxEvidenceCount
    })
  ) : void 0;
  return chapter2.events.filter((e) => {
    if (!e.isKeyChoice) return false;
    if (triggeredSet.has(e.id)) return false;
    if (e.exclusiveGroup && resolvedGroups.has(e.exclusiveGroup)) return false;
    if (!matchesRuleConditions({
      flags,
      stats,
      bonds,
      whenFlags: e.whenFlags,
      forbidFlags: e.forbidFlags,
      requireStats: e.requireStats,
      requireBonds: e.requireBonds,
      flagCount: e.flagCount,
      minEvidenceCount: e.minEvidenceCount,
      maxEvidenceCount: e.maxEvidenceCount
    })) {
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
function characterHasSprites(character2) {
  if (!character2?.sprites) return false;
  return Object.values(character2.sprites).some(
    (url) => typeof url === "string" && url.trim().length > 0
  );
}

// src/lib/story/knowledge.ts
var COMMON_TITLE_TOKENS = /* @__PURE__ */ new Set([
  "lord",
  "lady",
  "sir",
  "miss",
  "mrs",
  "mr",
  "dr",
  "doctor",
  "captain",
  "general",
  "chief",
  "director",
  "inspector",
  "detective",
  "sergeant",
  "professor",
  "brother",
  "sister",
  "father",
  "mother",
  "elder",
  "master",
  "the"
]);
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function buildTermRegex(term) {
  const clean = term.trim();
  const escaped = escapeRegExp(clean);
  const startBoundary = /^[a-zA-Z0-9]/.test(clean) ? "\\b" : "";
  const endBoundary = /[a-zA-Z0-9]$/.test(clean) ? "\\b" : "";
  return new RegExp(`${startBoundary}${escaped}${endBoundary}`, "gi");
}
function getActiveCastIdsForChapter(config, currentChapter, flags = {}) {
  const allowed = currentChapter?.castCharacterIds?.length ? new Set(currentChapter.castCharacterIds) : null;
  return config.characters.filter((c) => (!allowed || allowed.has(c.id)) && flags[`${c.id}_status`] !== "dead").map((c) => c.id);
}
function maskUnrevealedNamesInText(text2, unrevealedNames) {
  if (!text2 || unrevealedNames.length === 0) return text2;
  const patterns = [];
  for (const item of unrevealedNames) {
    const full = item.trueName.trim();
    const alias = item.alias.trim();
    if (!full || !alias || full.toLowerCase() === alias.toLowerCase()) continue;
    patterns.push({ from: full, to: alias });
    const parts = full.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      for (const part of parts) {
        const clean = part.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, "");
        if (clean.length >= 4 && !COMMON_TITLE_TOKENS.has(clean.toLowerCase()) && clean.toLowerCase() !== alias.toLowerCase() && !alias.toLowerCase().includes(clean.toLowerCase())) {
          patterns.push({ from: clean, to: alias });
        }
      }
    }
  }
  patterns.sort((a, b) => b.from.length - a.from.length);
  let out = text2;
  for (const { from, to } of patterns) {
    out = out.replace(buildTermRegex(from), to);
  }
  return out;
}
function findLeakedSpoilerTerms(text2, unrevealedSecrets) {
  if (!text2 || unrevealedSecrets.length === 0) return [];
  const hits = [];
  const seen = /* @__PURE__ */ new Set();
  for (const secret of unrevealedSecrets) {
    for (const rawTerm of secret.spoilerTerms || []) {
      const term = rawTerm.trim();
      if (term.length < 2) continue;
      const re = buildTermRegex(term);
      if (re.test(text2)) {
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

// src/lib/story/multi-route.ts
function getRomanceableCharacters(config) {
  return (config.characters || []).filter((c) => Boolean(c.romanceable));
}
function isMultiRouteWorld(config) {
  return getRomanceableCharacters(config).length >= 2;
}
function getInitialCharacterBonds(config) {
  const bonds = {};
  for (const ch of config.characters || []) {
    if (ch.romanceable || ch.bondConfig) {
      bonds[ch.id] = ch.bondConfig?.initial ?? 0;
    }
  }
  return bonds;
}
function stageGateSatisfied(stage, flags) {
  if (!stage) return true;
  if (stage.requireFlags && !flagsMatchCondition(flags, stage.requireFlags)) {
    return false;
  }
  if (stage.requireAnyFlags && stage.requireAnyFlags.length > 0) {
    const anyHit = stage.requireAnyFlags.some((key) => {
      const v = flags[key];
      return v !== void 0 && v !== false && v !== "";
    });
    if (!anyHit) return false;
  }
  return true;
}
function applyCharacterBondDeltas(params) {
  const nextBonds = { ...params.currentBonds };
  const appliedDeltas = {};
  const blockedReasons = {};
  const nextChapterPositiveGains = { ...params.chapterPositiveGains || {} };
  const nextChapterBondPhases = {
    ...params.chapterBondPhases || {}
  };
  const activeSet = Array.isArray(params.activeCastIds) ? new Set(params.activeCastIds) : null;
  for (const ch of params.characters) {
    if (!ch.romanceable && !ch.bondConfig) continue;
    const rawDelta = params.proposedDeltas[ch.id];
    if (typeof rawDelta !== "number" || rawDelta === 0) continue;
    const min = ch.bondConfig?.min ?? 0;
    const max = ch.bondConfig?.max ?? 4;
    const maxPosStep = Math.max(1, ch.bondConfig?.maxPositiveStepPerTurn ?? 1);
    const maxChapterStep = ch.bondConfig?.maxPositiveStepPerChapter;
    const allowCrossPhase = Boolean(ch.bondConfig?.allowCrossPhaseIcebreaker);
    const cur = typeof params.currentBonds[ch.id] === "number" ? params.currentBonds[ch.id] : ch.bondConfig?.initial ?? 0;
    if (rawDelta > 0) {
      if (activeSet && !activeSet.has(ch.id)) {
        blockedReasons[ch.id] = "not_present";
        continue;
      }
      let remainingChapterAllowance = Number.POSITIVE_INFINITY;
      if (typeof maxChapterStep === "number" && maxChapterStep >= 1) {
        const usedInChapter = Math.max(0, nextChapterPositiveGains[ch.id] ?? 0);
        const prevPhase = nextChapterBondPhases[ch.id];
        const canUseCrossPhaseIcebreaker = Boolean(
          allowCrossPhase && cur < 2 && params.currentTimePhase && prevPhase && prevPhase !== "both" && prevPhase !== params.currentTimePhase
        );
        if (usedInChapter < maxChapterStep) {
          remainingChapterAllowance = Math.max(0, maxChapterStep - usedInChapter);
        } else if (canUseCrossPhaseIcebreaker) {
          remainingChapterAllowance = 1;
        } else {
          blockedReasons[ch.id] = "chapter_cap";
          continue;
        }
      }
      const cappedStep = Math.min(maxPosStep, remainingChapterAllowance, Math.floor(rawDelta));
      let candidate = cur;
      for (let step = 1; step <= cappedStep; step++) {
        const nextLevel = Math.min(max, candidate + 1);
        if (nextLevel === candidate) break;
        const targetStage = ch.bondConfig?.stages?.find((s) => s.level === nextLevel);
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
            nextChapterBondPhases[ch.id] = prevPhase && prevPhase !== params.currentTimePhase ? "both" : params.currentTimePhase;
          }
        }
      }
    } else {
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
    nextChapterBondPhases
  };
}
function resolveNextChapterIndex(params) {
  const { chapters, currentChapterIndex } = params;
  const current = chapters[currentChapterIndex];
  if (!current) return -1;
  for (let i = currentChapterIndex + 1; i < chapters.length; i++) {
    const candidate = chapters[i];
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
      flagCount: candidate.enterWhen.flagCount
    });
    if (ok) return i;
  }
  return -1;
}

// src/lib/story/explore-story.ts
var FREE_STAT_STEP = 5;
function toRoute(state) {
  const steps = [];
  for (let s = state.route; s; s = s.prev) steps.push({ chapter: s.chapter, turn: s.turn, eventId: s.eventId });
  return {
    steps: steps.reverse(),
    stats: { ...state.stats },
    ...Object.keys(state.bonds).length > 0 ? { bonds: { ...state.bonds } } : {},
    totalTurns: state.totalTurns
  };
}
var isActive = (item, flags, stats, bonds) => matchesRuleConditions({
  flags,
  stats,
  bonds,
  whenFlags: { ...item.requireFlags, ...item.whenFlags },
  forbidFlags: item.forbidFlags,
  requireStats: item.requireStats,
  requireBonds: item.requireBonds,
  flagCount: item.flagCount,
  minEvidenceCount: item.minEvidenceCount,
  maxEvidenceCount: item.maxEvidenceCount
});
function chapterConditions(ch) {
  return [
    ...ch.enterWhen ? [ch.enterWhen] : [],
    ...ch.beats || [],
    ...ch.events || [],
    ...ch.derivedFlags || [],
    ...ch.passiveFallbackByFlag || []
  ];
}
function relevanceFrom(config, minChapterNumber, targetBondFocus) {
  const flags = /* @__PURE__ */ new Set();
  const stats = /* @__PURE__ */ new Set();
  const bonds = /* @__PURE__ */ new Set();
  let countsProofFlags = false;
  const blocks = [
    ...(config.chapters || []).filter((c) => c.number >= minChapterNumber).flatMap(chapterConditions),
    ...config.globalEvents || [],
    ...config.endings.map((e) => e.trigger)
  ];
  for (const b of blocks) {
    for (const map of [b.whenFlags, b.requireFlags, b.forbidFlags]) Object.keys(map || {}).forEach((k) => flags.add(k));
    b.flagCount?.keys.forEach((k) => flags.add(k));
    Object.keys(b.requireStats || {}).forEach((k) => stats.add(k));
    Object.keys(b.requireBonds || {}).forEach((k) => {
      if (!targetBondFocus || targetBondFocus.has(k)) bonds.add(k);
    });
    if (b.minEvidenceCount !== void 0 || b.maxEvidenceCount !== void 0) countsProofFlags = true;
  }
  for (const ch of config.characters || []) {
    if (!bonds.has(ch.id)) continue;
    for (const stage of ch.bondConfig?.stages || []) {
      for (const k of Object.keys(stage.requireFlags || {})) flags.add(k);
      for (const k of stage.requireAnyFlags || []) flags.add(k);
    }
  }
  return { flags, stats, bonds, countsProofFlags };
}
function flagSignature(state, rel) {
  return Object.keys(state.flags).filter((k) => rel.flags.has(k) || rel.countsProofFlags && k.startsWith("proof_")).sort().map((k) => `${k}=${state.flags[k]}`).join(",");
}
function stateKey(state, rel, trackStall = false) {
  return [
    flagSignature(state, rel),
    [...rel.stats].map((s) => state.stats[s]).join(","),
    [...rel.bonds].sort().map((b) => state.bonds[b] ?? 0).join(","),
    state.deferred.map((d) => d.sourceEvent).sort().join(","),
    [...state.triggered].sort().join(","),
    state.beats.join(","),
    ...trackStall ? [String(Math.min(2, state.stalledTurns))] : []
  ].join("|");
}
function fitness(c, state) {
  let score = 0;
  for (const [k, v] of Object.entries({ ...c.whenFlags, ...c.requireFlags })) {
    if (state.flags[k] === v) score += 2;
    else if (state.flags[k] !== void 0) score -= 6;
  }
  for (const [k, v] of Object.entries(c.forbidFlags || {})) if (state.flags[k] === v) score -= 6;
  if (c.flagCount) {
    const have = c.flagCount.keys.filter((k) => state.flags[k] === true).length;
    if (c.flagCount.min !== void 0) score -= Math.max(0, c.flagCount.min - have) * 2;
    if (c.flagCount.max !== void 0) score -= Math.max(0, have - c.flagCount.max) * 4;
  }
  for (const [k, bound] of Object.entries(c.requireStats || {})) {
    const { min, max } = typeof bound === "number" ? { min: bound, max: void 0 } : bound;
    if (min !== void 0) score -= Math.max(0, min - (state.stats[k] ?? 0)) / 8;
    if (max !== void 0) score -= Math.max(0, (state.stats[k] ?? 0) - max) / 8;
  }
  for (const [k, bound] of Object.entries(c.requireBonds || {})) {
    const { min, max } = typeof bound === "number" ? { min: bound, max: void 0 } : bound;
    const val = state.bonds[k] ?? 0;
    if (min !== void 0) score -= Math.max(0, min - val) * 3;
    if (max !== void 0) score -= Math.max(0, val - max) * 3;
  }
  return score;
}
function unmet(c, state) {
  const out = [];
  for (const [k, v] of Object.entries({ ...c.whenFlags, ...c.requireFlags })) {
    if (state.flags[k] !== v) out.push(`${k} must be ${JSON.stringify(v)} (was ${JSON.stringify(state.flags[k]) ?? "never set"})`);
  }
  for (const [k, v] of Object.entries(c.forbidFlags || {})) {
    if (state.flags[k] === v) out.push(`${k} must not be ${JSON.stringify(v)}`);
  }
  if (c.flagCount && !matchesRuleConditions({ flags: state.flags, flagCount: c.flagCount })) {
    const have = c.flagCount.keys.filter((k) => state.flags[k] === true).length;
    out.push(`needs ${c.flagCount.min ?? 0}${c.flagCount.max !== void 0 ? `-${c.flagCount.max}` : "+"} of [${c.flagCount.keys.join(", ")}] (had ${have})`);
  }
  for (const [k, bound] of Object.entries(c.requireStats || {})) {
    const { min, max } = typeof bound === "number" ? { min: bound, max: void 0 } : bound;
    const value = state.stats[k] ?? 0;
    if (min !== void 0 && value < min) out.push(`${k} needs ${min} (best was ${value})`);
    if (max !== void 0 && value > max) out.push(`${k} must be at most ${max} (was ${value})`);
  }
  for (const [k, bound] of Object.entries(c.requireBonds || {})) {
    const { min, max } = typeof bound === "number" ? { min: bound, max: void 0 } : bound;
    const value = state.bonds[k] ?? 0;
    if (min !== void 0 && value < min) out.push(`bond[${k}] needs ${min} (best was ${value})`);
    if (max !== void 0 && value > max) out.push(`bond[${k}] must be at most ${max} (was ${value})`);
  }
  return out;
}
function sample(states, limit, rel, score) {
  if (states.length <= limit) return states;
  const picked = /* @__PURE__ */ new Set();
  if (score) {
    const ranked = states.map((s) => ({ s, v: score(s) })).sort((a, b) => b.v - a.v);
    for (const { s } of ranked.slice(0, Math.floor(limit * 0.7))) picked.add(s);
  }
  const groups = /* @__PURE__ */ new Map();
  for (const s of states) {
    const key = `${flagSignature(s, rel)}|${s.beats.length}`;
    const g = groups.get(key);
    if (g) g.push(s);
    else groups.set(key, [s]);
  }
  const room = limit - picked.size;
  const perGroup = Math.max(1, Math.floor(room / groups.size));
  const dimensions = [
    ...[...rel.stats].map((id) => (s) => s.stats[id] ?? 0),
    ...[...rel.bonds].map((id) => (s) => s.bonds[id] ?? 0)
  ];
  for (const group of groups.values()) {
    if (picked.size >= limit) break;
    for (let i = 0; i < perGroup; i += 1) {
      const dim = dimensions[i % Math.max(1, dimensions.length)];
      const ordered = dim ? [...group].sort((a, b) => dim(a) - dim(b)) : group;
      const slot = Math.floor(i / Math.max(1, dimensions.length));
      const slots = Math.max(1, Math.ceil(perGroup / Math.max(1, dimensions.length)));
      const at = slot === 0 ? 0 : slot === 1 ? ordered.length - 1 : Math.floor(slot / slots * (ordered.length - 1));
      picked.add(ordered[at]);
      if (perGroup > 40 && i > 40) {
        for (let j = 0; j < perGroup; j += 1) picked.add(ordered[Math.floor(j / perGroup * ordered.length)]);
        break;
      }
    }
  }
  return [...picked].slice(0, limit);
}
function buildSearchGoal(config, ending2) {
  const chapters = config.chapters || [];
  let source;
  let hostChapter;
  for (const ch of chapters) {
    const found = (ch.events || []).find((e) => e.triggersEndingId === ending2.id);
    if (found) {
      source = found;
      hostChapter = ch;
      break;
    }
  }
  if (!hostChapter && ending2.routeCharacterId) {
    hostChapter = chapters.find((c) => c.isFinale && c.routeCharacterId === ending2.routeCharacterId);
  }
  if (!hostChapter) {
    hostChapter = chapters.find((c) => c.isFinale && c.passiveFallback?.endingId === ending2.id);
  }
  const focus = /* @__PURE__ */ new Set();
  if (ending2.routeCharacterId) focus.add(ending2.routeCharacterId);
  if (hostChapter?.routeCharacterId) focus.add(hostChapter.routeCharacterId);
  for (const k of Object.keys(ending2.trigger.requireBonds || {})) focus.add(k);
  for (const k of Object.keys(source?.requireBonds || {})) focus.add(k);
  for (const k of Object.keys(hostChapter?.enterWhen?.requireBonds || {})) focus.add(k);
  const routeLockEvents = chapters.flatMap((c) => c.events || []).filter((e) => {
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
    ending: ending2,
    source,
    hostChapter,
    routeLockEvents,
    targetBondFocus: isMultiRouteWorld(config) ? focus : void 0
  };
}
function exploreStory(config, options = {}) {
  const multiRoute = isMultiRouteWorld(config);
  const broadLimit = options.maxStatesPerTurn ?? (multiRoute ? 350 : 500);
  const guidedLimit = Math.min(options.maxStatesPerTurn ?? (multiRoute ? 200 : 500), multiRoute ? 220 : 500);
  const chapters = config.chapters || [];
  const result = {
    endings: /* @__PURE__ */ new Map(),
    availableEvents: /* @__PURE__ */ new Set(),
    stagedBeats: /* @__PURE__ */ new Set(),
    chapters: chapters.map((c) => ({ number: c.number, entered: false, unfinishedAfter: [], singleOption: [] })),
    wrongEndings: /* @__PURE__ */ new Map(),
    closest: /* @__PURE__ */ new Map(),
    statesExplored: 0,
    complete: true
  };
  if (chapters.length === 0) return result;
  runPass(config, broadLimit, result);
  if (!result.complete) {
    for (const ending2 of config.endings) {
      if (result.endings.has(ending2.id) || ending2.category === "bad") continue;
      const goal = buildSearchGoal(config, ending2);
      runPass(config, guidedLimit, result, goal);
    }
  }
  return result;
}
function runPass(config, limit, result, goal) {
  const chapters = config.chapters || [];
  const mainEndings = config.endings.filter((e) => e.category !== "bad");
  const globalIds = new Set((config.globalEvents || []).map((e) => e.id));
  const targetCharsForGoal = goal?.targetBondFocus ? config.characters.filter((c) => goal.targetBondFocus.has(c.id)) : [];
  const score = goal ? (s) => {
    let v = fitness(goal.ending.trigger, s);
    if (goal.source) v += fitness(goal.source, s);
    if (goal.hostChapter?.enterWhen) v += fitness(goal.hostChapter.enterWhen, s) * 1.5;
    for (const lockEv of goal.routeLockEvents) {
      v += fitness(lockEv, s) * 0.8;
    }
    for (const ch of targetCharsForGoal) {
      v += (s.bonds[ch.id] ?? 0) * 2.5;
      for (const st of ch.bondConfig?.stages || []) {
        if (st.requireFlags) {
          for (const [fk, fv] of Object.entries(st.requireFlags)) {
            if (s.flags[fk] === fv) v += 1.5;
          }
        }
        if (st.requireAnyFlags?.some((fk) => s.flags[fk] !== void 0 && s.flags[fk] !== false && s.flags[fk] !== "")) {
          v += 1.5;
        }
      }
    }
    return v;
  } : void 0;
  const reach = (id, state) => {
    if (!result.endings.has(id)) result.endings.set(id, toRoute(state));
  };
  const closenessId = (config.stats.find((s) => s.role === "closeness") || config.stats[0]).id;
  const closenessOf = (stats) => stats[closenessId] ?? 0;
  const relCache = /* @__PURE__ */ new Map();
  const getRel = (minChapterNumber) => {
    const cached = relCache.get(minChapterNumber);
    if (cached) return cached;
    const computed = relevanceFrom(config, minChapterNumber, goal?.targetBondFocus);
    relCache.set(minChapterNumber, computed);
    return computed;
  };
  const initialState = {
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
    stalledTurns: 0
  };
  const enteringByIndex = chapters.map(() => /* @__PURE__ */ new Map());
  enteringByIndex[0].set("init", initialState);
  chapters.forEach((chapter2, index) => {
    const rawEntering = [...enteringByIndex[index].values()];
    if (rawEntering.length === 0) return;
    const info = result.chapters[index];
    info.entered = true;
    const rel = getRel(chapter2.number);
    if (rawEntering.length > limit) result.complete = false;
    const entering = sample(rawEntering, limit, rel, score);
    const hasSubsequentChapter = chapters.some((c, j) => j > index && c.number > chapter2.number);
    const minTurns = chapter2.minTurnsInChapter ?? 4;
    const maxTurns = chapter2.maxTurnsInChapter ?? 12;
    const events = chapter2.events || [];
    const rules = [...events, ...config.globalEvents || []];
    const beatsDoneByChoice = new Set(events.filter((e) => e.isKeyChoice && e.completesBeatId).map((e) => e.completesBeatId));
    const finaleHasChoices = Boolean(chapter2.isFinale && events.some((e) => e.triggersEndingId));
    const finishedProperly = /* @__PURE__ */ new Set();
    const unfinished = /* @__PURE__ */ new Map();
    const routeOut = (out) => {
      const nextIdx = resolveNextChapterIndex({
        chapters,
        currentChapterIndex: index,
        flags: out.flags,
        stats: out.stats,
        bonds: out.bonds
      });
      if (nextIdx < 0) {
        if (!info.deadEndNoNextChapter) {
          info.deadEndNoNextChapter = toRoute(out);
        }
        return;
      }
      const nextCh = chapters[nextIdx];
      const moved = {
        ...out,
        chapterBondGains: {},
        chapterBondPhases: {},
        triggered: out.triggered.filter((id) => globalIds.has(id)),
        beats: [],
        turn: 0,
        stalledTurns: 0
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
    const chapterHasTimeLockedBeats = (chapter2.beats || []).some(
      (b) => typeof b.minChapterTurn === "number" && b.minChapterTurn > 1
    );
    let current = entering;
    for (let turn = 1; turn <= maxTurns && current.length > 0; turn += 1) {
      const nextStates = /* @__PURE__ */ new Map();
      for (const state of current) {
        result.statesExplored += 1;
        const flags = evaluateDerivedFlags({
          rules: chapter2.derivedFlags,
          currentStats: state.stats,
          currentBonds: state.bonds,
          currentFlags: state.flags,
          chapterTurnNumber: turn
        });
        const beats = (chapter2.beats || []).filter((b) => isActive(b, flags, state.stats, state.bonds));
        const nextBeat = beats.find((b) => !state.beats.includes(b.id));
        const pacingUnlocked = state.stalledTurns >= 2;
        const staged = nextBeat && (pacingUnlocked || nextBeat.minChapterTurn === void 0 || turn >= nextBeat.minChapterTurn) ? nextBeat : void 0;
        if (staged) result.stagedBeats.add(staged.id);
        const reportedBeats = staged && !beatsDoneByChoice.has(staged.id) ? [staged.id] : [];
        const choices = getActiveKeyChoiceEvents({
          chapter: chapter2,
          completedBeats: state.beats,
          triggeredEvents: state.triggered,
          stagingBeatId: staged?.id,
          storyFlags: flags,
          currentStats: state.stats,
          currentBonds: state.bonds
        });
        choices.forEach((c) => result.availableEvents.add(c.id));
        if (choices.length === 1) {
          const seen = info.singleOption.find((o) => o.eventId === choices[0].id);
          const closeness = closenessOf(state.stats);
          const routeBond = chapter2.routeCharacterId ? state.bonds[chapter2.routeCharacterId] : void 0;
          if (!seen) info.singleOption.push({ eventId: choices[0].id, closeness, routeBond, route: toRoute({ ...state, flags }) });
          else if (closeness > seen.closeness || routeBond !== void 0 && (seen.routeBond ?? -Infinity) < routeBond) {
            Object.assign(seen, { closeness, routeBond, route: toRoute({ ...state, flags }) });
          }
        }
        const badEnd = (e) => {
          result.availableEvents.add(e.id);
          if (turn >= maxTurns) return;
          reach(e.triggersBadEndId, {
            ...state,
            totalTurns: state.totalTurns + 2,
            route: { prev: state.route, chapter: chapter2.number, turn, eventId: e.id }
          });
        };
        choices.filter((e) => e.triggersBadEndId).forEach(badEnd);
        const doneOrStaged = /* @__PURE__ */ new Set([...state.beats, ...reportedBeats]);
        const optional = rules.filter((e) => {
          if (e.isKeyChoice || !isActive(e, flags, state.stats, state.bonds)) return false;
          if (e.requiresCompletedBeatId && !doneOrStaged.has(e.requiresCompletedBeatId)) return false;
          if (e.triggersBadEndId) {
            badEnd(e);
            return false;
          }
          if (e.oneTime !== false && state.triggered.includes(e.id)) return false;
          result.availableEvents.add(e.id);
          const hasEffect = Object.keys(e.deltas || {}).some((s) => rel.stats.has(s)) || Object.keys(e.bondDeltas || {}).some((b) => rel.bonds.has(b)) || Object.keys(e.setFlags || {}).some((f) => rel.flags.has(f) || rel.countsProofFlags && f.startsWith("proof_")) || Boolean(e.completesBeatId || e.clearDeferredSourceEvent || e.triggersEndingId || e.exclusiveGroup || e.lockRouteCharacterId);
          return hasEffect;
        });
        const play = (event2, freeDeltas, freeFlags) => {
          const resolved = resolveChapterEvents({
            reportedEvents: event2 ? [event2.id] : [],
            reportedBeatIds: reportedBeats,
            chapterTurnNumber: turn,
            chapter: chapter2,
            globalEvents: config.globalEvents,
            currentStats: state.stats,
            currentBonds: state.bonds,
            priorTriggeredEvents: state.triggered,
            priorCompletedBeats: state.beats,
            priorStoryFlags: { ...flags, ...freeFlags },
            priorBadEndWarnings: {},
            priorDeferredDeltas: state.deferred,
            pacingUnlocked
          });
          if (event2 && !resolved.nextTriggeredEvents.includes(event2.id)) return;
          const chapterCast = getActiveCastIdsForChapter(config, chapter2, resolved.nextStoryFlags);
          const simTimePhase = chapter2.defaultTimeOfDay === "night" ? "night" : turn <= Math.ceil(maxTurns / 2) ? "day" : "night";
          const bondStep = applyCharacterBondDeltas({
            characters: config.characters,
            currentBonds: state.bonds,
            proposedDeltas: resolved.computedBondDeltas,
            storyFlags: resolved.nextStoryFlags,
            activeCastIds: chapterCast,
            chapterPositiveGains: state.chapterBondGains,
            chapterBondPhases: state.chapterBondPhases,
            currentTimePhase: simTimePhase
          });
          const progressedThisTurn = Boolean(event2) || resolved.nextCompletedBeats.length > state.beats.length || resolved.nextTriggeredEvents.length > state.triggered.length || Boolean(freeDeltas && Object.values(freeDeltas).some((v) => v !== 0));
          const after = {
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
            route: event2 ? { prev: state.route, chapter: chapter2.number, turn, eventId: event2.id } : state.route
          };
          const lastTurn = turn >= maxTurns;
          const useFallback = () => {
            const byFlag = chapter2.passiveFallbackByFlag?.find((f) => flagsMatchCondition(after.flags, f.whenFlags));
            for (const [k, v] of Object.entries((byFlag || chapter2.passiveFallback)?.setFlags || {})) {
              if (after.flags[k] === void 0) after.flags = { ...after.flags, [k]: v };
            }
          };
          let wanted = resolved.triggeredEndingId;
          const passive = Boolean(!wanted && chapter2.isFinale && lastTurn && !resolved.keyChoiceResolved);
          if (passive) {
            useFallback();
            wanted = chapter2.passiveFallback?.endingId;
          }
          if (wanted) {
            const exact = evaluateEndingTrigger({
              endings: mainEndings,
              statsAfter: after.stats,
              bondsAfter: after.bonds,
              turnCount: after.totalTurns,
              alreadyUnlockedIds: [],
              chapterNumber: chapter2.number,
              storyFlags: after.flags,
              requestedEndingId: wanted,
              allowReunlock: true
            });
            const got = exact || mainEndings.find((e) => e.id === chapter2.passiveFallback?.endingId);
            if (!passive && event2 && got?.id !== wanted && !result.wrongEndings.has(event2.id)) {
              result.wrongEndings.set(event2.id, { eventId: event2.id, wanted, got: got?.id, route: toRoute(after) });
            }
            if (got) {
              reach(got.id, after);
              if (event2 && chapter2.isFinale) info.earliestProperEnd = Math.min(info.earliestProperEnd ?? Infinity, turn);
              if (got.terminal || chapter2.isFinale) return;
            }
          } else if (!finaleHasChoices) {
            const open = getEligibleEndings({
              endings: mainEndings,
              statsAfter: after.stats,
              bondsAfter: after.bonds,
              turnCount: after.totalTurns,
              alreadyUnlockedIds: [],
              chapterNumber: chapter2.number,
              storyFlags: after.flags
            });
            for (const e of open) reach(e.id, after);
            if (chapter2.isFinale && open.length > 0) {
              if (resolved.keyChoiceResolved && after.beats.length >= beats.length) return;
            }
          }
          if (chapter2.isFinale) {
            for (const e of mainEndings) {
              if (result.endings.has(e.id)) continue;
              const source = events.find((x) => x.triggersEndingId === e.id);
              const missing = [.../* @__PURE__ */ new Set([...unmet(e.trigger, after), ...source ? unmet(source, after) : []])];
              const best = result.closest.get(e.id);
              if (!best || missing.length < best.missing.length) result.closest.set(e.id, { missing, route: toRoute(after) });
            }
          }
          const activeBeats = (chapter2.beats || []).filter((b) => isActive(b, after.flags, state.stats, after.bonds));
          const missingBeats = activeBeats.filter((b) => b.required !== false && !after.beats.includes(b.id)).map((b) => b.id);
          const requiredDone = !hasUndecidedRoute(chapter2, after.flags) && missingBeats.length === 0;
          const ready = turn >= minTurns && resolved.keyChoiceResolved && requiredDone;
          const choicesMade = events.filter((e) => e.isKeyChoice && after.triggered.includes(e.id)).map((e) => e.id);
          const immediate = Boolean(chapter2.immediateAdvanceOnTrigger && resolved.keyChoiceResolved && hasSubsequentChapter);
          if (immediate && choicesMade.length === 0 && missingBeats.length > 0 && !info.endsWithoutChoice) {
            info.endsWithoutChoice = toRoute(after);
          }
          const combo = choicesMade.join("+");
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
            if (lastTurn && chapter2.isFinale) {
              const couldEnd = !finaleHasChoices && getEligibleEndings({
                endings: mainEndings,
                statsAfter: after.stats,
                bondsAfter: after.bonds,
                turnCount: after.totalTurns,
                alreadyUnlockedIds: [],
                chapterNumber: chapter2.number,
                storyFlags: after.flags
              }).length > 0;
              if (!couldEnd) {
                if (!info.finaleNeverEnds) info.finaleNeverEnds = toRoute(after);
                if (!result.finaleNeverEnds) result.finaleNeverEnds = toRoute(after);
              }
            }
            if (!chapter2.isFinale && hasSubsequentChapter) {
              const out = { ...after };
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
          const stallMattersNext = chapterHasTimeLockedBeats && Boolean(
            nextPendingBeatAfter && typeof nextPendingBeatAfter.minChapterTurn === "number" && turn + 1 < nextPendingBeatAfter.minChapterTurn
          );
          const key = stateKey(after, rel, stallMattersNext);
          if (!nextStates.has(key)) nextStates.set(key, after);
        };
        play();
        for (const e of [...choices.filter((c) => !c.triggersBadEndId), ...optional]) play(e);
        if (events.length === 0) {
          for (const s of config.stats) {
            play(void 0, { [s.id]: FREE_STAT_STEP });
            play(void 0, { [s.id]: -FREE_STAT_STEP });
          }
          for (const hint of chapter2.flagHints || []) {
            if (state.flags[hint.key] === void 0) play(void 0, void 0, { [hint.key]: true });
          }
        }
      }
      const all = [...nextStates.values()];
      if (all.length > limit) result.complete = false;
      current = sample(all, limit, rel, score);
    }
    for (const [combo, entry] of unfinished) {
      if (!finishedProperly.has(combo) && !info.unfinishedAfter.some((u) => u.choices.join("+") === combo)) {
        info.unfinishedAfter.push(entry);
      }
    }
  });
}

// src/lib/story/player-role.ts
var PERSONA_NAMES_BY_PRONOUNS = {
  "she/her": ["Aria", "Clara", "Evelyn", "Elena", "Nora", "Sloane", "Celeste"],
  "he/him": ["Marcus", "Owen", "Daniel", "Theo", "Adrian", "Nathan", "Liam"],
  "they/them": ["Quinn", "Sage", "Avery", "Morgan", "Ellis", "Jordan", "Parker"]
};
var ALL_BUILTIN_PERSONA_NAMES = new Set(
  Object.values(PERSONA_NAMES_BY_PRONOUNS).flatMap((list) => list.map((n) => n.toLowerCase()))
);
var ANY_PRONOUN_PLAYER_GENDER_PATTERNS = [
  /\byour\s+(?:skirts?|dress(?:es)?|gowns?|heels|blouses?|corsets?|bodices?|lipstick|beard|mustache|moustache|stubble|tuxedo)\b/gi,
  /\byou(?:'re|\s+are)\s+(?:a\s+|an\s+|the\s+)?(?:woman|man|girl|boy|lady|gentleman|heiress|daughter|son|wife|husband|bride|groom|queen|king|princess|prince)\b/gi,
  /\b(?:good\s+girl|good\s+boy|my\s+lady|my\s+lord|young\s+lady|little\s+lady)\b/gi,
  /\b(?:miss|mr\.?|mrs\.?|ms\.?)\s+(?:\{\{?player\}?\}|player)\b/gi
];
function findAnyPronounGenderLeaks(text2) {
  if (!text2) return [];
  const hits = [];
  const seen = /* @__PURE__ */ new Set();
  for (const pattern of ANY_PRONOUN_PLAYER_GENDER_PATTERNS) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text2)) !== null) {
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

// node_modules/zod/v3/external.js
var external_exports = {};
__export(external_exports, {
  BRAND: () => BRAND,
  DIRTY: () => DIRTY,
  EMPTY_PATH: () => EMPTY_PATH,
  INVALID: () => INVALID,
  NEVER: () => NEVER,
  OK: () => OK,
  ParseStatus: () => ParseStatus,
  Schema: () => ZodType,
  ZodAny: () => ZodAny,
  ZodArray: () => ZodArray,
  ZodBigInt: () => ZodBigInt,
  ZodBoolean: () => ZodBoolean,
  ZodBranded: () => ZodBranded,
  ZodCatch: () => ZodCatch,
  ZodDate: () => ZodDate,
  ZodDefault: () => ZodDefault,
  ZodDiscriminatedUnion: () => ZodDiscriminatedUnion,
  ZodEffects: () => ZodEffects,
  ZodEnum: () => ZodEnum,
  ZodError: () => ZodError,
  ZodFirstPartyTypeKind: () => ZodFirstPartyTypeKind,
  ZodFunction: () => ZodFunction,
  ZodIntersection: () => ZodIntersection,
  ZodIssueCode: () => ZodIssueCode,
  ZodLazy: () => ZodLazy,
  ZodLiteral: () => ZodLiteral,
  ZodMap: () => ZodMap,
  ZodNaN: () => ZodNaN,
  ZodNativeEnum: () => ZodNativeEnum,
  ZodNever: () => ZodNever,
  ZodNull: () => ZodNull,
  ZodNullable: () => ZodNullable,
  ZodNumber: () => ZodNumber,
  ZodObject: () => ZodObject,
  ZodOptional: () => ZodOptional,
  ZodParsedType: () => ZodParsedType,
  ZodPipeline: () => ZodPipeline,
  ZodPromise: () => ZodPromise,
  ZodReadonly: () => ZodReadonly,
  ZodRecord: () => ZodRecord,
  ZodSchema: () => ZodType,
  ZodSet: () => ZodSet,
  ZodString: () => ZodString,
  ZodSymbol: () => ZodSymbol,
  ZodTransformer: () => ZodEffects,
  ZodTuple: () => ZodTuple,
  ZodType: () => ZodType,
  ZodUndefined: () => ZodUndefined,
  ZodUnion: () => ZodUnion,
  ZodUnknown: () => ZodUnknown,
  ZodVoid: () => ZodVoid,
  addIssueToContext: () => addIssueToContext,
  any: () => anyType,
  array: () => arrayType,
  bigint: () => bigIntType,
  boolean: () => booleanType,
  coerce: () => coerce,
  custom: () => custom,
  date: () => dateType,
  datetimeRegex: () => datetimeRegex,
  defaultErrorMap: () => en_default,
  discriminatedUnion: () => discriminatedUnionType,
  effect: () => effectsType,
  enum: () => enumType,
  function: () => functionType,
  getErrorMap: () => getErrorMap,
  getParsedType: () => getParsedType,
  instanceof: () => instanceOfType,
  intersection: () => intersectionType,
  isAborted: () => isAborted,
  isAsync: () => isAsync,
  isDirty: () => isDirty,
  isValid: () => isValid,
  late: () => late,
  lazy: () => lazyType,
  literal: () => literalType,
  makeIssue: () => makeIssue,
  map: () => mapType,
  nan: () => nanType,
  nativeEnum: () => nativeEnumType,
  never: () => neverType,
  null: () => nullType,
  nullable: () => nullableType,
  number: () => numberType,
  object: () => objectType,
  objectUtil: () => objectUtil,
  oboolean: () => oboolean,
  onumber: () => onumber,
  optional: () => optionalType,
  ostring: () => ostring,
  pipeline: () => pipelineType,
  preprocess: () => preprocessType,
  promise: () => promiseType,
  quotelessJson: () => quotelessJson,
  record: () => recordType,
  set: () => setType,
  setErrorMap: () => setErrorMap,
  strictObject: () => strictObjectType,
  string: () => stringType,
  symbol: () => symbolType,
  transformer: () => effectsType,
  tuple: () => tupleType,
  undefined: () => undefinedType,
  union: () => unionType,
  unknown: () => unknownType,
  util: () => util,
  void: () => voidType
});

// node_modules/zod/v3/helpers/util.js
var util;
(function(util2) {
  util2.assertEqual = (_) => {
  };
  function assertIs(_arg) {
  }
  util2.assertIs = assertIs;
  function assertNever(_x) {
    throw new Error();
  }
  util2.assertNever = assertNever;
  util2.arrayToEnum = (items) => {
    const obj = {};
    for (const item of items) {
      obj[item] = item;
    }
    return obj;
  };
  util2.getValidEnumValues = (obj) => {
    const validKeys = util2.objectKeys(obj).filter((k) => typeof obj[obj[k]] !== "number");
    const filtered = {};
    for (const k of validKeys) {
      filtered[k] = obj[k];
    }
    return util2.objectValues(filtered);
  };
  util2.objectValues = (obj) => {
    return util2.objectKeys(obj).map(function(e) {
      return obj[e];
    });
  };
  util2.objectKeys = typeof Object.keys === "function" ? (obj) => Object.keys(obj) : (object) => {
    const keys = [];
    for (const key in object) {
      if (Object.prototype.hasOwnProperty.call(object, key)) {
        keys.push(key);
      }
    }
    return keys;
  };
  util2.find = (arr, checker) => {
    for (const item of arr) {
      if (checker(item))
        return item;
    }
    return void 0;
  };
  util2.isInteger = typeof Number.isInteger === "function" ? (val) => Number.isInteger(val) : (val) => typeof val === "number" && Number.isFinite(val) && Math.floor(val) === val;
  function joinValues(array, separator = " | ") {
    return array.map((val) => typeof val === "string" ? `'${val}'` : val).join(separator);
  }
  util2.joinValues = joinValues;
  util2.jsonStringifyReplacer = (_, value) => {
    if (typeof value === "bigint") {
      return value.toString();
    }
    return value;
  };
})(util || (util = {}));
var objectUtil;
(function(objectUtil2) {
  objectUtil2.mergeShapes = (first, second) => {
    return {
      ...first,
      ...second
      // second overwrites first
    };
  };
})(objectUtil || (objectUtil = {}));
var ZodParsedType = util.arrayToEnum([
  "string",
  "nan",
  "number",
  "integer",
  "float",
  "boolean",
  "date",
  "bigint",
  "symbol",
  "function",
  "undefined",
  "null",
  "array",
  "object",
  "unknown",
  "promise",
  "void",
  "never",
  "map",
  "set"
]);
var getParsedType = (data) => {
  const t = typeof data;
  switch (t) {
    case "undefined":
      return ZodParsedType.undefined;
    case "string":
      return ZodParsedType.string;
    case "number":
      return Number.isNaN(data) ? ZodParsedType.nan : ZodParsedType.number;
    case "boolean":
      return ZodParsedType.boolean;
    case "function":
      return ZodParsedType.function;
    case "bigint":
      return ZodParsedType.bigint;
    case "symbol":
      return ZodParsedType.symbol;
    case "object":
      if (Array.isArray(data)) {
        return ZodParsedType.array;
      }
      if (data === null) {
        return ZodParsedType.null;
      }
      if (data.then && typeof data.then === "function" && data.catch && typeof data.catch === "function") {
        return ZodParsedType.promise;
      }
      if (typeof Map !== "undefined" && data instanceof Map) {
        return ZodParsedType.map;
      }
      if (typeof Set !== "undefined" && data instanceof Set) {
        return ZodParsedType.set;
      }
      if (typeof Date !== "undefined" && data instanceof Date) {
        return ZodParsedType.date;
      }
      return ZodParsedType.object;
    default:
      return ZodParsedType.unknown;
  }
};

// node_modules/zod/v3/ZodError.js
var ZodIssueCode = util.arrayToEnum([
  "invalid_type",
  "invalid_literal",
  "custom",
  "invalid_union",
  "invalid_union_discriminator",
  "invalid_enum_value",
  "unrecognized_keys",
  "invalid_arguments",
  "invalid_return_type",
  "invalid_date",
  "invalid_string",
  "too_small",
  "too_big",
  "invalid_intersection_types",
  "not_multiple_of",
  "not_finite"
]);
var quotelessJson = (obj) => {
  const json = JSON.stringify(obj, null, 2);
  return json.replace(/"([^"]+)":/g, "$1:");
};
var ZodError = class _ZodError extends Error {
  get errors() {
    return this.issues;
  }
  constructor(issues) {
    super();
    this.issues = [];
    this.addIssue = (sub) => {
      this.issues = [...this.issues, sub];
    };
    this.addIssues = (subs = []) => {
      this.issues = [...this.issues, ...subs];
    };
    const actualProto = new.target.prototype;
    if (Object.setPrototypeOf) {
      Object.setPrototypeOf(this, actualProto);
    } else {
      this.__proto__ = actualProto;
    }
    this.name = "ZodError";
    this.issues = issues;
  }
  format(_mapper) {
    const mapper = _mapper || function(issue) {
      return issue.message;
    };
    const fieldErrors = { _errors: [] };
    const processError = (error) => {
      for (const issue of error.issues) {
        if (issue.code === "invalid_union") {
          issue.unionErrors.map(processError);
        } else if (issue.code === "invalid_return_type") {
          processError(issue.returnTypeError);
        } else if (issue.code === "invalid_arguments") {
          processError(issue.argumentsError);
        } else if (issue.path.length === 0) {
          fieldErrors._errors.push(mapper(issue));
        } else {
          let curr = fieldErrors;
          let i = 0;
          while (i < issue.path.length) {
            const el = issue.path[i];
            const terminal = i === issue.path.length - 1;
            if (!terminal) {
              curr[el] = curr[el] || { _errors: [] };
            } else {
              curr[el] = curr[el] || { _errors: [] };
              curr[el]._errors.push(mapper(issue));
            }
            curr = curr[el];
            i++;
          }
        }
      }
    };
    processError(this);
    return fieldErrors;
  }
  static assert(value) {
    if (!(value instanceof _ZodError)) {
      throw new Error(`Not a ZodError: ${value}`);
    }
  }
  toString() {
    return this.message;
  }
  get message() {
    return JSON.stringify(this.issues, util.jsonStringifyReplacer, 2);
  }
  get isEmpty() {
    return this.issues.length === 0;
  }
  flatten(mapper = (issue) => issue.message) {
    const fieldErrors = {};
    const formErrors = [];
    for (const sub of this.issues) {
      if (sub.path.length > 0) {
        const firstEl = sub.path[0];
        fieldErrors[firstEl] = fieldErrors[firstEl] || [];
        fieldErrors[firstEl].push(mapper(sub));
      } else {
        formErrors.push(mapper(sub));
      }
    }
    return { formErrors, fieldErrors };
  }
  get formErrors() {
    return this.flatten();
  }
};
ZodError.create = (issues) => {
  const error = new ZodError(issues);
  return error;
};

// node_modules/zod/v3/locales/en.js
var errorMap = (issue, _ctx) => {
  let message;
  switch (issue.code) {
    case ZodIssueCode.invalid_type:
      if (issue.received === ZodParsedType.undefined) {
        message = "Required";
      } else {
        message = `Expected ${issue.expected}, received ${issue.received}`;
      }
      break;
    case ZodIssueCode.invalid_literal:
      message = `Invalid literal value, expected ${JSON.stringify(issue.expected, util.jsonStringifyReplacer)}`;
      break;
    case ZodIssueCode.unrecognized_keys:
      message = `Unrecognized key(s) in object: ${util.joinValues(issue.keys, ", ")}`;
      break;
    case ZodIssueCode.invalid_union:
      message = `Invalid input`;
      break;
    case ZodIssueCode.invalid_union_discriminator:
      message = `Invalid discriminator value. Expected ${util.joinValues(issue.options)}`;
      break;
    case ZodIssueCode.invalid_enum_value:
      message = `Invalid enum value. Expected ${util.joinValues(issue.options)}, received '${issue.received}'`;
      break;
    case ZodIssueCode.invalid_arguments:
      message = `Invalid function arguments`;
      break;
    case ZodIssueCode.invalid_return_type:
      message = `Invalid function return type`;
      break;
    case ZodIssueCode.invalid_date:
      message = `Invalid date`;
      break;
    case ZodIssueCode.invalid_string:
      if (typeof issue.validation === "object") {
        if ("includes" in issue.validation) {
          message = `Invalid input: must include "${issue.validation.includes}"`;
          if (typeof issue.validation.position === "number") {
            message = `${message} at one or more positions greater than or equal to ${issue.validation.position}`;
          }
        } else if ("startsWith" in issue.validation) {
          message = `Invalid input: must start with "${issue.validation.startsWith}"`;
        } else if ("endsWith" in issue.validation) {
          message = `Invalid input: must end with "${issue.validation.endsWith}"`;
        } else {
          util.assertNever(issue.validation);
        }
      } else if (issue.validation !== "regex") {
        message = `Invalid ${issue.validation}`;
      } else {
        message = "Invalid";
      }
      break;
    case ZodIssueCode.too_small:
      if (issue.type === "array")
        message = `Array must contain ${issue.exact ? "exactly" : issue.inclusive ? `at least` : `more than`} ${issue.minimum} element(s)`;
      else if (issue.type === "string")
        message = `String must contain ${issue.exact ? "exactly" : issue.inclusive ? `at least` : `over`} ${issue.minimum} character(s)`;
      else if (issue.type === "number")
        message = `Number must be ${issue.exact ? `exactly equal to ` : issue.inclusive ? `greater than or equal to ` : `greater than `}${issue.minimum}`;
      else if (issue.type === "bigint")
        message = `Number must be ${issue.exact ? `exactly equal to ` : issue.inclusive ? `greater than or equal to ` : `greater than `}${issue.minimum}`;
      else if (issue.type === "date")
        message = `Date must be ${issue.exact ? `exactly equal to ` : issue.inclusive ? `greater than or equal to ` : `greater than `}${new Date(Number(issue.minimum))}`;
      else
        message = "Invalid input";
      break;
    case ZodIssueCode.too_big:
      if (issue.type === "array")
        message = `Array must contain ${issue.exact ? `exactly` : issue.inclusive ? `at most` : `less than`} ${issue.maximum} element(s)`;
      else if (issue.type === "string")
        message = `String must contain ${issue.exact ? `exactly` : issue.inclusive ? `at most` : `under`} ${issue.maximum} character(s)`;
      else if (issue.type === "number")
        message = `Number must be ${issue.exact ? `exactly` : issue.inclusive ? `less than or equal to` : `less than`} ${issue.maximum}`;
      else if (issue.type === "bigint")
        message = `BigInt must be ${issue.exact ? `exactly` : issue.inclusive ? `less than or equal to` : `less than`} ${issue.maximum}`;
      else if (issue.type === "date")
        message = `Date must be ${issue.exact ? `exactly` : issue.inclusive ? `smaller than or equal to` : `smaller than`} ${new Date(Number(issue.maximum))}`;
      else
        message = "Invalid input";
      break;
    case ZodIssueCode.custom:
      message = `Invalid input`;
      break;
    case ZodIssueCode.invalid_intersection_types:
      message = `Intersection results could not be merged`;
      break;
    case ZodIssueCode.not_multiple_of:
      message = `Number must be a multiple of ${issue.multipleOf}`;
      break;
    case ZodIssueCode.not_finite:
      message = "Number must be finite";
      break;
    default:
      message = _ctx.defaultError;
      util.assertNever(issue);
  }
  return { message };
};
var en_default = errorMap;

// node_modules/zod/v3/errors.js
var overrideErrorMap = en_default;
function setErrorMap(map) {
  overrideErrorMap = map;
}
function getErrorMap() {
  return overrideErrorMap;
}

// node_modules/zod/v3/helpers/parseUtil.js
var makeIssue = (params) => {
  const { data, path, errorMaps, issueData } = params;
  const fullPath = [...path, ...issueData.path || []];
  const fullIssue = {
    ...issueData,
    path: fullPath
  };
  if (issueData.message !== void 0) {
    return {
      ...issueData,
      path: fullPath,
      message: issueData.message
    };
  }
  let errorMessage = "";
  const maps = errorMaps.filter((m) => !!m).slice().reverse();
  for (const map of maps) {
    errorMessage = map(fullIssue, { data, defaultError: errorMessage }).message;
  }
  return {
    ...issueData,
    path: fullPath,
    message: errorMessage
  };
};
var EMPTY_PATH = [];
function addIssueToContext(ctx, issueData) {
  const overrideMap = getErrorMap();
  const issue = makeIssue({
    issueData,
    data: ctx.data,
    path: ctx.path,
    errorMaps: [
      ctx.common.contextualErrorMap,
      // contextual error map is first priority
      ctx.schemaErrorMap,
      // then schema-bound map if available
      overrideMap,
      // then global override map
      overrideMap === en_default ? void 0 : en_default
      // then global default map
    ].filter((x) => !!x)
  });
  ctx.common.issues.push(issue);
}
var ParseStatus = class _ParseStatus {
  constructor() {
    this.value = "valid";
  }
  dirty() {
    if (this.value === "valid")
      this.value = "dirty";
  }
  abort() {
    if (this.value !== "aborted")
      this.value = "aborted";
  }
  static mergeArray(status, results) {
    const arrayValue = [];
    for (const s of results) {
      if (s.status === "aborted")
        return INVALID;
      if (s.status === "dirty")
        status.dirty();
      arrayValue.push(s.value);
    }
    return { status: status.value, value: arrayValue };
  }
  static async mergeObjectAsync(status, pairs) {
    const syncPairs = [];
    for (const pair of pairs) {
      const key = await pair.key;
      const value = await pair.value;
      syncPairs.push({
        key,
        value
      });
    }
    return _ParseStatus.mergeObjectSync(status, syncPairs);
  }
  static mergeObjectSync(status, pairs) {
    const finalObject = {};
    for (const pair of pairs) {
      const { key, value } = pair;
      if (key.status === "aborted")
        return INVALID;
      if (value.status === "aborted")
        return INVALID;
      if (key.status === "dirty")
        status.dirty();
      if (value.status === "dirty")
        status.dirty();
      if (key.value !== "__proto__" && (typeof value.value !== "undefined" || pair.alwaysSet)) {
        finalObject[key.value] = value.value;
      }
    }
    return { status: status.value, value: finalObject };
  }
};
var INVALID = Object.freeze({
  status: "aborted"
});
var DIRTY = (value) => ({ status: "dirty", value });
var OK = (value) => ({ status: "valid", value });
var isAborted = (x) => x.status === "aborted";
var isDirty = (x) => x.status === "dirty";
var isValid = (x) => x.status === "valid";
var isAsync = (x) => typeof Promise !== "undefined" && x instanceof Promise;

// node_modules/zod/v3/helpers/errorUtil.js
var errorUtil;
(function(errorUtil2) {
  errorUtil2.errToObj = (message) => typeof message === "string" ? { message } : message || {};
  errorUtil2.toString = (message) => typeof message === "string" ? message : message?.message;
})(errorUtil || (errorUtil = {}));

// node_modules/zod/v3/types.js
var ParseInputLazyPath = class {
  constructor(parent, value, path, key) {
    this._cachedPath = [];
    this.parent = parent;
    this.data = value;
    this._path = path;
    this._key = key;
  }
  get path() {
    if (!this._cachedPath.length) {
      if (Array.isArray(this._key)) {
        this._cachedPath.push(...this._path, ...this._key);
      } else {
        this._cachedPath.push(...this._path, this._key);
      }
    }
    return this._cachedPath;
  }
};
var handleResult = (ctx, result) => {
  if (isValid(result)) {
    return { success: true, data: result.value };
  } else {
    if (!ctx.common.issues.length) {
      throw new Error("Validation failed but no issues detected.");
    }
    return {
      success: false,
      get error() {
        if (this._error)
          return this._error;
        const error = new ZodError(ctx.common.issues);
        this._error = error;
        return this._error;
      }
    };
  }
};
function processCreateParams(params) {
  if (!params)
    return {};
  const { errorMap: errorMap2, invalid_type_error, required_error, description } = params;
  if (errorMap2 && (invalid_type_error || required_error)) {
    throw new Error(`Can't use "invalid_type_error" or "required_error" in conjunction with custom error map.`);
  }
  if (errorMap2)
    return { errorMap: errorMap2, description };
  const customMap = (iss, ctx) => {
    const { message } = params;
    if (iss.code === "invalid_enum_value") {
      return { message: message ?? ctx.defaultError };
    }
    if (typeof ctx.data === "undefined") {
      return { message: message ?? required_error ?? ctx.defaultError };
    }
    if (iss.code !== "invalid_type")
      return { message: ctx.defaultError };
    return { message: message ?? invalid_type_error ?? ctx.defaultError };
  };
  return { errorMap: customMap, description };
}
var ZodType = class {
  get description() {
    return this._def.description;
  }
  _getType(input) {
    return getParsedType(input.data);
  }
  _getOrReturnCtx(input, ctx) {
    return ctx || {
      common: input.parent.common,
      data: input.data,
      parsedType: getParsedType(input.data),
      schemaErrorMap: this._def.errorMap,
      path: input.path,
      parent: input.parent
    };
  }
  _processInputParams(input) {
    return {
      status: new ParseStatus(),
      ctx: {
        common: input.parent.common,
        data: input.data,
        parsedType: getParsedType(input.data),
        schemaErrorMap: this._def.errorMap,
        path: input.path,
        parent: input.parent
      }
    };
  }
  _parseSync(input) {
    const result = this._parse(input);
    if (isAsync(result)) {
      throw new Error("Synchronous parse encountered promise.");
    }
    return result;
  }
  _parseAsync(input) {
    const result = this._parse(input);
    return Promise.resolve(result);
  }
  parse(data, params) {
    const result = this.safeParse(data, params);
    if (result.success)
      return result.data;
    throw result.error;
  }
  safeParse(data, params) {
    const ctx = {
      common: {
        issues: [],
        async: params?.async ?? false,
        contextualErrorMap: params?.errorMap
      },
      path: params?.path || [],
      schemaErrorMap: this._def.errorMap,
      parent: null,
      data,
      parsedType: getParsedType(data)
    };
    const result = this._parseSync({ data, path: ctx.path, parent: ctx });
    return handleResult(ctx, result);
  }
  "~validate"(data) {
    const ctx = {
      common: {
        issues: [],
        async: !!this["~standard"].async
      },
      path: [],
      schemaErrorMap: this._def.errorMap,
      parent: null,
      data,
      parsedType: getParsedType(data)
    };
    if (!this["~standard"].async) {
      try {
        const result = this._parseSync({ data, path: [], parent: ctx });
        return isValid(result) ? {
          value: result.value
        } : {
          issues: ctx.common.issues
        };
      } catch (err) {
        if (err?.message?.toLowerCase()?.includes("encountered")) {
          this["~standard"].async = true;
        }
        ctx.common = {
          issues: [],
          async: true
        };
      }
    }
    return this._parseAsync({ data, path: [], parent: ctx }).then((result) => isValid(result) ? {
      value: result.value
    } : {
      issues: ctx.common.issues
    });
  }
  async parseAsync(data, params) {
    const result = await this.safeParseAsync(data, params);
    if (result.success)
      return result.data;
    throw result.error;
  }
  async safeParseAsync(data, params) {
    const ctx = {
      common: {
        issues: [],
        contextualErrorMap: params?.errorMap,
        async: true
      },
      path: params?.path || [],
      schemaErrorMap: this._def.errorMap,
      parent: null,
      data,
      parsedType: getParsedType(data)
    };
    const maybeAsyncResult = this._parse({ data, path: ctx.path, parent: ctx });
    const result = await (isAsync(maybeAsyncResult) ? maybeAsyncResult : Promise.resolve(maybeAsyncResult));
    return handleResult(ctx, result);
  }
  refine(check, message) {
    const getIssueProperties = (val) => {
      if (typeof message === "string" || typeof message === "undefined") {
        return { message };
      } else if (typeof message === "function") {
        return message(val);
      } else {
        return message;
      }
    };
    return this._refinement((val, ctx) => {
      const result = check(val);
      const setError = () => ctx.addIssue({
        code: ZodIssueCode.custom,
        ...getIssueProperties(val)
      });
      if (typeof Promise !== "undefined" && result instanceof Promise) {
        return result.then((data) => {
          if (!data) {
            setError();
            return false;
          } else {
            return true;
          }
        });
      }
      if (!result) {
        setError();
        return false;
      } else {
        return true;
      }
    });
  }
  refinement(check, refinementData) {
    return this._refinement((val, ctx) => {
      if (!check(val)) {
        ctx.addIssue(typeof refinementData === "function" ? refinementData(val, ctx) : refinementData);
        return false;
      } else {
        return true;
      }
    });
  }
  _refinement(refinement) {
    return new ZodEffects({
      schema: this,
      typeName: ZodFirstPartyTypeKind.ZodEffects,
      effect: { type: "refinement", refinement }
    });
  }
  superRefine(refinement) {
    return this._refinement(refinement);
  }
  constructor(def) {
    this.spa = this.safeParseAsync;
    this._def = def;
    this.parse = this.parse.bind(this);
    this.safeParse = this.safeParse.bind(this);
    this.parseAsync = this.parseAsync.bind(this);
    this.safeParseAsync = this.safeParseAsync.bind(this);
    this.spa = this.spa.bind(this);
    this.refine = this.refine.bind(this);
    this.refinement = this.refinement.bind(this);
    this.superRefine = this.superRefine.bind(this);
    this.optional = this.optional.bind(this);
    this.nullable = this.nullable.bind(this);
    this.nullish = this.nullish.bind(this);
    this.array = this.array.bind(this);
    this.promise = this.promise.bind(this);
    this.or = this.or.bind(this);
    this.and = this.and.bind(this);
    this.transform = this.transform.bind(this);
    this.brand = this.brand.bind(this);
    this.default = this.default.bind(this);
    this.catch = this.catch.bind(this);
    this.describe = this.describe.bind(this);
    this.pipe = this.pipe.bind(this);
    this.readonly = this.readonly.bind(this);
    this.isNullable = this.isNullable.bind(this);
    this.isOptional = this.isOptional.bind(this);
    this["~standard"] = {
      version: 1,
      vendor: "zod",
      validate: (data) => this["~validate"](data)
    };
  }
  optional() {
    return ZodOptional.create(this, this._def);
  }
  nullable() {
    return ZodNullable.create(this, this._def);
  }
  nullish() {
    return this.nullable().optional();
  }
  array() {
    return ZodArray.create(this);
  }
  promise() {
    return ZodPromise.create(this, this._def);
  }
  or(option) {
    return ZodUnion.create([this, option], this._def);
  }
  and(incoming) {
    return ZodIntersection.create(this, incoming, this._def);
  }
  transform(transform) {
    return new ZodEffects({
      ...processCreateParams(this._def),
      schema: this,
      typeName: ZodFirstPartyTypeKind.ZodEffects,
      effect: { type: "transform", transform }
    });
  }
  default(def) {
    const defaultValueFunc = typeof def === "function" ? def : () => def;
    return new ZodDefault({
      ...processCreateParams(this._def),
      innerType: this,
      defaultValue: defaultValueFunc,
      typeName: ZodFirstPartyTypeKind.ZodDefault
    });
  }
  brand() {
    return new ZodBranded({
      typeName: ZodFirstPartyTypeKind.ZodBranded,
      type: this,
      ...processCreateParams(this._def)
    });
  }
  catch(def) {
    const catchValueFunc = typeof def === "function" ? def : () => def;
    return new ZodCatch({
      ...processCreateParams(this._def),
      innerType: this,
      catchValue: catchValueFunc,
      typeName: ZodFirstPartyTypeKind.ZodCatch
    });
  }
  describe(description) {
    const This = this.constructor;
    return new This({
      ...this._def,
      description
    });
  }
  pipe(target) {
    return ZodPipeline.create(this, target);
  }
  readonly() {
    return ZodReadonly.create(this);
  }
  isOptional() {
    return this.safeParse(void 0).success;
  }
  isNullable() {
    return this.safeParse(null).success;
  }
};
var cuidRegex = /^c[^\s-]{8,}$/i;
var cuid2Regex = /^[0-9a-z]+$/;
var ulidRegex = /^[0-9A-HJKMNP-TV-Z]{26}$/i;
var uuidRegex = /^[0-9a-fA-F]{8}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{12}$/i;
var nanoidRegex = /^[a-z0-9_-]{21}$/i;
var jwtRegex = /^[A-Za-z0-9-_]+\.[A-Za-z0-9-_]+\.[A-Za-z0-9-_]*$/;
var durationRegex = /^[-+]?P(?!$)(?:(?:[-+]?\d+Y)|(?:[-+]?\d+[.,]\d+Y$))?(?:(?:[-+]?\d+M)|(?:[-+]?\d+[.,]\d+M$))?(?:(?:[-+]?\d+W)|(?:[-+]?\d+[.,]\d+W$))?(?:(?:[-+]?\d+D)|(?:[-+]?\d+[.,]\d+D$))?(?:T(?=[\d+-])(?:(?:[-+]?\d+H)|(?:[-+]?\d+[.,]\d+H$))?(?:(?:[-+]?\d+M)|(?:[-+]?\d+[.,]\d+M$))?(?:[-+]?\d+(?:[.,]\d+)?S)?)??$/;
var emailRegex = /^(?!\.)(?!.*\.\.)([A-Z0-9_'+\-\.]*)[A-Z0-9_+-]@([A-Z0-9][A-Z0-9\-]*\.)+[A-Z]{2,}$/i;
var _emojiRegex = `^(\\p{Extended_Pictographic}|\\p{Emoji_Component})+$`;
var emojiRegex;
var ipv4Regex = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
var ipv4CidrRegex = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/(3[0-2]|[12]?[0-9])$/;
var ipv6Regex = /^(([0-9a-fA-F]{1,4}:){7,7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:)|fe80:(:[0-9a-fA-F]{0,4}){0,4}%[0-9a-zA-Z]{1,}|::(ffff(:0{1,4}){0,1}:){0,1}((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])|([0-9a-fA-F]{1,4}:){1,4}:((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9]))$/;
var ipv6CidrRegex = /^(([0-9a-fA-F]{1,4}:){7,7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:)|fe80:(:[0-9a-fA-F]{0,4}){0,4}%[0-9a-zA-Z]{1,}|::(ffff(:0{1,4}){0,1}:){0,1}((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])|([0-9a-fA-F]{1,4}:){1,4}:((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9]))\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/;
var base64Regex = /^([0-9a-zA-Z+/]{4})*(([0-9a-zA-Z+/]{2}==)|([0-9a-zA-Z+/]{3}=))?$/;
var base64urlRegex = /^([0-9a-zA-Z-_]{4})*(([0-9a-zA-Z-_]{2}(==)?)|([0-9a-zA-Z-_]{3}(=)?))?$/;
var dateRegexSource = `((\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-((0[13578]|1[02])-(0[1-9]|[12]\\d|3[01])|(0[469]|11)-(0[1-9]|[12]\\d|30)|(02)-(0[1-9]|1\\d|2[0-8])))`;
var dateRegex = new RegExp(`^${dateRegexSource}$`);
function timeRegexSource(args) {
  let secondsRegexSource = `[0-5]\\d`;
  if (args.precision) {
    secondsRegexSource = `${secondsRegexSource}\\.\\d{${args.precision}}`;
  } else if (args.precision == null) {
    secondsRegexSource = `${secondsRegexSource}(\\.\\d+)?`;
  }
  const secondsQuantifier = args.precision ? "+" : "?";
  return `([01]\\d|2[0-3]):[0-5]\\d(:${secondsRegexSource})${secondsQuantifier}`;
}
function timeRegex(args) {
  return new RegExp(`^${timeRegexSource(args)}$`);
}
function datetimeRegex(args) {
  let regex = `${dateRegexSource}T${timeRegexSource(args)}`;
  const opts = [];
  opts.push(args.local ? `Z?` : `Z`);
  if (args.offset)
    opts.push(`([+-]\\d{2}:?\\d{2})`);
  regex = `${regex}(${opts.join("|")})`;
  return new RegExp(`^${regex}$`);
}
function isValidIP(ip, version) {
  if ((version === "v4" || !version) && ipv4Regex.test(ip)) {
    return true;
  }
  if ((version === "v6" || !version) && ipv6Regex.test(ip)) {
    return true;
  }
  return false;
}
function isValidJWT(jwt, alg) {
  if (!jwtRegex.test(jwt))
    return false;
  try {
    const [header] = jwt.split(".");
    if (!header)
      return false;
    const base64 = header.replace(/-/g, "+").replace(/_/g, "/").padEnd(header.length + (4 - header.length % 4) % 4, "=");
    const decoded = JSON.parse(atob(base64));
    if (typeof decoded !== "object" || decoded === null)
      return false;
    if ("typ" in decoded && decoded?.typ !== "JWT")
      return false;
    if (!decoded.alg)
      return false;
    if (alg && decoded.alg !== alg)
      return false;
    return true;
  } catch {
    return false;
  }
}
function isValidCidr(ip, version) {
  if ((version === "v4" || !version) && ipv4CidrRegex.test(ip)) {
    return true;
  }
  if ((version === "v6" || !version) && ipv6CidrRegex.test(ip)) {
    return true;
  }
  return false;
}
var ZodString = class _ZodString extends ZodType {
  _parse(input) {
    if (this._def.coerce) {
      input.data = String(input.data);
    }
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.string) {
      const ctx2 = this._getOrReturnCtx(input);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.string,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    const status = new ParseStatus();
    let ctx = void 0;
    for (const check of this._def.checks) {
      if (check.kind === "min") {
        if (input.data.length < check.value) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            minimum: check.value,
            type: "string",
            inclusive: true,
            exact: false,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "max") {
        if (input.data.length > check.value) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            maximum: check.value,
            type: "string",
            inclusive: true,
            exact: false,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "length") {
        const tooBig = input.data.length > check.value;
        const tooSmall = input.data.length < check.value;
        if (tooBig || tooSmall) {
          ctx = this._getOrReturnCtx(input, ctx);
          if (tooBig) {
            addIssueToContext(ctx, {
              code: ZodIssueCode.too_big,
              maximum: check.value,
              type: "string",
              inclusive: true,
              exact: true,
              message: check.message
            });
          } else if (tooSmall) {
            addIssueToContext(ctx, {
              code: ZodIssueCode.too_small,
              minimum: check.value,
              type: "string",
              inclusive: true,
              exact: true,
              message: check.message
            });
          }
          status.dirty();
        }
      } else if (check.kind === "email") {
        if (!emailRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "email",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "emoji") {
        if (!emojiRegex) {
          emojiRegex = new RegExp(_emojiRegex, "u");
        }
        if (!emojiRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "emoji",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "uuid") {
        if (!uuidRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "uuid",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "nanoid") {
        if (!nanoidRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "nanoid",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "cuid") {
        if (!cuidRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "cuid",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "cuid2") {
        if (!cuid2Regex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "cuid2",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "ulid") {
        if (!ulidRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "ulid",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "url") {
        try {
          new URL(input.data);
        } catch {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "url",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "regex") {
        check.regex.lastIndex = 0;
        const testResult = check.regex.test(input.data);
        if (!testResult) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "regex",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "trim") {
        input.data = input.data.trim();
      } else if (check.kind === "includes") {
        if (!input.data.includes(check.value, check.position)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: { includes: check.value, position: check.position },
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "toLowerCase") {
        input.data = input.data.toLowerCase();
      } else if (check.kind === "toUpperCase") {
        input.data = input.data.toUpperCase();
      } else if (check.kind === "startsWith") {
        if (!input.data.startsWith(check.value)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: { startsWith: check.value },
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "endsWith") {
        if (!input.data.endsWith(check.value)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: { endsWith: check.value },
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "datetime") {
        const regex = datetimeRegex(check);
        if (!regex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: "datetime",
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "date") {
        const regex = dateRegex;
        if (!regex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: "date",
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "time") {
        const regex = timeRegex(check);
        if (!regex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: "time",
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "duration") {
        if (!durationRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "duration",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "ip") {
        if (!isValidIP(input.data, check.version)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "ip",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "jwt") {
        if (!isValidJWT(input.data, check.alg)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "jwt",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "cidr") {
        if (!isValidCidr(input.data, check.version)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "cidr",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "base64") {
        if (!base64Regex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "base64",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "base64url") {
        if (!base64urlRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "base64url",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else {
        util.assertNever(check);
      }
    }
    return { status: status.value, value: input.data };
  }
  _regex(regex, validation, message) {
    return this.refinement((data) => regex.test(data), {
      validation,
      code: ZodIssueCode.invalid_string,
      ...errorUtil.errToObj(message)
    });
  }
  _addCheck(check) {
    return new _ZodString({
      ...this._def,
      checks: [...this._def.checks, check]
    });
  }
  email(message) {
    return this._addCheck({ kind: "email", ...errorUtil.errToObj(message) });
  }
  url(message) {
    return this._addCheck({ kind: "url", ...errorUtil.errToObj(message) });
  }
  emoji(message) {
    return this._addCheck({ kind: "emoji", ...errorUtil.errToObj(message) });
  }
  uuid(message) {
    return this._addCheck({ kind: "uuid", ...errorUtil.errToObj(message) });
  }
  nanoid(message) {
    return this._addCheck({ kind: "nanoid", ...errorUtil.errToObj(message) });
  }
  cuid(message) {
    return this._addCheck({ kind: "cuid", ...errorUtil.errToObj(message) });
  }
  cuid2(message) {
    return this._addCheck({ kind: "cuid2", ...errorUtil.errToObj(message) });
  }
  ulid(message) {
    return this._addCheck({ kind: "ulid", ...errorUtil.errToObj(message) });
  }
  base64(message) {
    return this._addCheck({ kind: "base64", ...errorUtil.errToObj(message) });
  }
  base64url(message) {
    return this._addCheck({
      kind: "base64url",
      ...errorUtil.errToObj(message)
    });
  }
  jwt(options) {
    return this._addCheck({ kind: "jwt", ...errorUtil.errToObj(options) });
  }
  ip(options) {
    return this._addCheck({ kind: "ip", ...errorUtil.errToObj(options) });
  }
  cidr(options) {
    return this._addCheck({ kind: "cidr", ...errorUtil.errToObj(options) });
  }
  datetime(options) {
    if (typeof options === "string") {
      return this._addCheck({
        kind: "datetime",
        precision: null,
        offset: false,
        local: false,
        message: options
      });
    }
    return this._addCheck({
      kind: "datetime",
      precision: typeof options?.precision === "undefined" ? null : options?.precision,
      offset: options?.offset ?? false,
      local: options?.local ?? false,
      ...errorUtil.errToObj(options?.message)
    });
  }
  date(message) {
    return this._addCheck({ kind: "date", message });
  }
  time(options) {
    if (typeof options === "string") {
      return this._addCheck({
        kind: "time",
        precision: null,
        message: options
      });
    }
    return this._addCheck({
      kind: "time",
      precision: typeof options?.precision === "undefined" ? null : options?.precision,
      ...errorUtil.errToObj(options?.message)
    });
  }
  duration(message) {
    return this._addCheck({ kind: "duration", ...errorUtil.errToObj(message) });
  }
  regex(regex, message) {
    return this._addCheck({
      kind: "regex",
      regex,
      ...errorUtil.errToObj(message)
    });
  }
  includes(value, options) {
    return this._addCheck({
      kind: "includes",
      value,
      position: options?.position,
      ...errorUtil.errToObj(options?.message)
    });
  }
  startsWith(value, message) {
    return this._addCheck({
      kind: "startsWith",
      value,
      ...errorUtil.errToObj(message)
    });
  }
  endsWith(value, message) {
    return this._addCheck({
      kind: "endsWith",
      value,
      ...errorUtil.errToObj(message)
    });
  }
  min(minLength, message) {
    return this._addCheck({
      kind: "min",
      value: minLength,
      ...errorUtil.errToObj(message)
    });
  }
  max(maxLength, message) {
    return this._addCheck({
      kind: "max",
      value: maxLength,
      ...errorUtil.errToObj(message)
    });
  }
  length(len, message) {
    return this._addCheck({
      kind: "length",
      value: len,
      ...errorUtil.errToObj(message)
    });
  }
  /**
   * Equivalent to `.min(1)`
   */
  nonempty(message) {
    return this.min(1, errorUtil.errToObj(message));
  }
  trim() {
    return new _ZodString({
      ...this._def,
      checks: [...this._def.checks, { kind: "trim" }]
    });
  }
  toLowerCase() {
    return new _ZodString({
      ...this._def,
      checks: [...this._def.checks, { kind: "toLowerCase" }]
    });
  }
  toUpperCase() {
    return new _ZodString({
      ...this._def,
      checks: [...this._def.checks, { kind: "toUpperCase" }]
    });
  }
  get isDatetime() {
    return !!this._def.checks.find((ch) => ch.kind === "datetime");
  }
  get isDate() {
    return !!this._def.checks.find((ch) => ch.kind === "date");
  }
  get isTime() {
    return !!this._def.checks.find((ch) => ch.kind === "time");
  }
  get isDuration() {
    return !!this._def.checks.find((ch) => ch.kind === "duration");
  }
  get isEmail() {
    return !!this._def.checks.find((ch) => ch.kind === "email");
  }
  get isURL() {
    return !!this._def.checks.find((ch) => ch.kind === "url");
  }
  get isEmoji() {
    return !!this._def.checks.find((ch) => ch.kind === "emoji");
  }
  get isUUID() {
    return !!this._def.checks.find((ch) => ch.kind === "uuid");
  }
  get isNANOID() {
    return !!this._def.checks.find((ch) => ch.kind === "nanoid");
  }
  get isCUID() {
    return !!this._def.checks.find((ch) => ch.kind === "cuid");
  }
  get isCUID2() {
    return !!this._def.checks.find((ch) => ch.kind === "cuid2");
  }
  get isULID() {
    return !!this._def.checks.find((ch) => ch.kind === "ulid");
  }
  get isIP() {
    return !!this._def.checks.find((ch) => ch.kind === "ip");
  }
  get isCIDR() {
    return !!this._def.checks.find((ch) => ch.kind === "cidr");
  }
  get isBase64() {
    return !!this._def.checks.find((ch) => ch.kind === "base64");
  }
  get isBase64url() {
    return !!this._def.checks.find((ch) => ch.kind === "base64url");
  }
  get minLength() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min;
  }
  get maxLength() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max;
  }
};
ZodString.create = (params) => {
  return new ZodString({
    checks: [],
    typeName: ZodFirstPartyTypeKind.ZodString,
    coerce: params?.coerce ?? false,
    ...processCreateParams(params)
  });
};
function floatSafeRemainder(val, step) {
  const valDecCount = (val.toString().split(".")[1] || "").length;
  const stepDecCount = (step.toString().split(".")[1] || "").length;
  const decCount = valDecCount > stepDecCount ? valDecCount : stepDecCount;
  const valInt = Number.parseInt(val.toFixed(decCount).replace(".", ""));
  const stepInt = Number.parseInt(step.toFixed(decCount).replace(".", ""));
  return valInt % stepInt / 10 ** decCount;
}
var ZodNumber = class _ZodNumber extends ZodType {
  constructor() {
    super(...arguments);
    this.min = this.gte;
    this.max = this.lte;
    this.step = this.multipleOf;
  }
  _parse(input) {
    if (this._def.coerce) {
      input.data = Number(input.data);
    }
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.number) {
      const ctx2 = this._getOrReturnCtx(input);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.number,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    let ctx = void 0;
    const status = new ParseStatus();
    for (const check of this._def.checks) {
      if (check.kind === "int") {
        if (!util.isInteger(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: "integer",
            received: "float",
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "min") {
        const tooSmall = check.inclusive ? input.data < check.value : input.data <= check.value;
        if (tooSmall) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            minimum: check.value,
            type: "number",
            inclusive: check.inclusive,
            exact: false,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "max") {
        const tooBig = check.inclusive ? input.data > check.value : input.data >= check.value;
        if (tooBig) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            maximum: check.value,
            type: "number",
            inclusive: check.inclusive,
            exact: false,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "multipleOf") {
        if (floatSafeRemainder(input.data, check.value) !== 0) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.not_multiple_of,
            multipleOf: check.value,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "finite") {
        if (!Number.isFinite(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.not_finite,
            message: check.message
          });
          status.dirty();
        }
      } else {
        util.assertNever(check);
      }
    }
    return { status: status.value, value: input.data };
  }
  gte(value, message) {
    return this.setLimit("min", value, true, errorUtil.toString(message));
  }
  gt(value, message) {
    return this.setLimit("min", value, false, errorUtil.toString(message));
  }
  lte(value, message) {
    return this.setLimit("max", value, true, errorUtil.toString(message));
  }
  lt(value, message) {
    return this.setLimit("max", value, false, errorUtil.toString(message));
  }
  setLimit(kind, value, inclusive, message) {
    return new _ZodNumber({
      ...this._def,
      checks: [
        ...this._def.checks,
        {
          kind,
          value,
          inclusive,
          message: errorUtil.toString(message)
        }
      ]
    });
  }
  _addCheck(check) {
    return new _ZodNumber({
      ...this._def,
      checks: [...this._def.checks, check]
    });
  }
  int(message) {
    return this._addCheck({
      kind: "int",
      message: errorUtil.toString(message)
    });
  }
  positive(message) {
    return this._addCheck({
      kind: "min",
      value: 0,
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  negative(message) {
    return this._addCheck({
      kind: "max",
      value: 0,
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  nonpositive(message) {
    return this._addCheck({
      kind: "max",
      value: 0,
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  nonnegative(message) {
    return this._addCheck({
      kind: "min",
      value: 0,
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  multipleOf(value, message) {
    return this._addCheck({
      kind: "multipleOf",
      value,
      message: errorUtil.toString(message)
    });
  }
  finite(message) {
    return this._addCheck({
      kind: "finite",
      message: errorUtil.toString(message)
    });
  }
  safe(message) {
    return this._addCheck({
      kind: "min",
      inclusive: true,
      value: Number.MIN_SAFE_INTEGER,
      message: errorUtil.toString(message)
    })._addCheck({
      kind: "max",
      inclusive: true,
      value: Number.MAX_SAFE_INTEGER,
      message: errorUtil.toString(message)
    });
  }
  get minValue() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min;
  }
  get maxValue() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max;
  }
  get isInt() {
    return !!this._def.checks.find((ch) => ch.kind === "int" || ch.kind === "multipleOf" && util.isInteger(ch.value));
  }
  get isFinite() {
    let max = null;
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "finite" || ch.kind === "int" || ch.kind === "multipleOf") {
        return true;
      } else if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      } else if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return Number.isFinite(min) && Number.isFinite(max);
  }
};
ZodNumber.create = (params) => {
  return new ZodNumber({
    checks: [],
    typeName: ZodFirstPartyTypeKind.ZodNumber,
    coerce: params?.coerce || false,
    ...processCreateParams(params)
  });
};
var ZodBigInt = class _ZodBigInt extends ZodType {
  constructor() {
    super(...arguments);
    this.min = this.gte;
    this.max = this.lte;
  }
  _parse(input) {
    if (this._def.coerce) {
      try {
        input.data = BigInt(input.data);
      } catch {
        return this._getInvalidInput(input);
      }
    }
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.bigint) {
      return this._getInvalidInput(input);
    }
    let ctx = void 0;
    const status = new ParseStatus();
    for (const check of this._def.checks) {
      if (check.kind === "min") {
        const tooSmall = check.inclusive ? input.data < check.value : input.data <= check.value;
        if (tooSmall) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            type: "bigint",
            minimum: check.value,
            inclusive: check.inclusive,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "max") {
        const tooBig = check.inclusive ? input.data > check.value : input.data >= check.value;
        if (tooBig) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            type: "bigint",
            maximum: check.value,
            inclusive: check.inclusive,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "multipleOf") {
        if (input.data % check.value !== BigInt(0)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.not_multiple_of,
            multipleOf: check.value,
            message: check.message
          });
          status.dirty();
        }
      } else {
        util.assertNever(check);
      }
    }
    return { status: status.value, value: input.data };
  }
  _getInvalidInput(input) {
    const ctx = this._getOrReturnCtx(input);
    addIssueToContext(ctx, {
      code: ZodIssueCode.invalid_type,
      expected: ZodParsedType.bigint,
      received: ctx.parsedType
    });
    return INVALID;
  }
  gte(value, message) {
    return this.setLimit("min", value, true, errorUtil.toString(message));
  }
  gt(value, message) {
    return this.setLimit("min", value, false, errorUtil.toString(message));
  }
  lte(value, message) {
    return this.setLimit("max", value, true, errorUtil.toString(message));
  }
  lt(value, message) {
    return this.setLimit("max", value, false, errorUtil.toString(message));
  }
  setLimit(kind, value, inclusive, message) {
    return new _ZodBigInt({
      ...this._def,
      checks: [
        ...this._def.checks,
        {
          kind,
          value,
          inclusive,
          message: errorUtil.toString(message)
        }
      ]
    });
  }
  _addCheck(check) {
    return new _ZodBigInt({
      ...this._def,
      checks: [...this._def.checks, check]
    });
  }
  positive(message) {
    return this._addCheck({
      kind: "min",
      value: BigInt(0),
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  negative(message) {
    return this._addCheck({
      kind: "max",
      value: BigInt(0),
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  nonpositive(message) {
    return this._addCheck({
      kind: "max",
      value: BigInt(0),
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  nonnegative(message) {
    return this._addCheck({
      kind: "min",
      value: BigInt(0),
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  multipleOf(value, message) {
    return this._addCheck({
      kind: "multipleOf",
      value,
      message: errorUtil.toString(message)
    });
  }
  get minValue() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min;
  }
  get maxValue() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max;
  }
};
ZodBigInt.create = (params) => {
  return new ZodBigInt({
    checks: [],
    typeName: ZodFirstPartyTypeKind.ZodBigInt,
    coerce: params?.coerce ?? false,
    ...processCreateParams(params)
  });
};
var ZodBoolean = class extends ZodType {
  _parse(input) {
    if (this._def.coerce) {
      input.data = Boolean(input.data);
    }
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.boolean) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.boolean,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input.data);
  }
};
ZodBoolean.create = (params) => {
  return new ZodBoolean({
    typeName: ZodFirstPartyTypeKind.ZodBoolean,
    coerce: params?.coerce || false,
    ...processCreateParams(params)
  });
};
var ZodDate = class _ZodDate extends ZodType {
  _parse(input) {
    if (this._def.coerce) {
      input.data = new Date(input.data);
    }
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.date) {
      const ctx2 = this._getOrReturnCtx(input);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.date,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    if (Number.isNaN(input.data.getTime())) {
      const ctx2 = this._getOrReturnCtx(input);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_date
      });
      return INVALID;
    }
    const status = new ParseStatus();
    let ctx = void 0;
    for (const check of this._def.checks) {
      if (check.kind === "min") {
        if (input.data.getTime() < check.value) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            message: check.message,
            inclusive: true,
            exact: false,
            minimum: check.value,
            type: "date"
          });
          status.dirty();
        }
      } else if (check.kind === "max") {
        if (input.data.getTime() > check.value) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            message: check.message,
            inclusive: true,
            exact: false,
            maximum: check.value,
            type: "date"
          });
          status.dirty();
        }
      } else {
        util.assertNever(check);
      }
    }
    return {
      status: status.value,
      value: new Date(input.data.getTime())
    };
  }
  _addCheck(check) {
    return new _ZodDate({
      ...this._def,
      checks: [...this._def.checks, check]
    });
  }
  min(minDate, message) {
    return this._addCheck({
      kind: "min",
      value: minDate.getTime(),
      message: errorUtil.toString(message)
    });
  }
  max(maxDate, message) {
    return this._addCheck({
      kind: "max",
      value: maxDate.getTime(),
      message: errorUtil.toString(message)
    });
  }
  get minDate() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min != null ? new Date(min) : null;
  }
  get maxDate() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max != null ? new Date(max) : null;
  }
};
ZodDate.create = (params) => {
  return new ZodDate({
    checks: [],
    coerce: params?.coerce || false,
    typeName: ZodFirstPartyTypeKind.ZodDate,
    ...processCreateParams(params)
  });
};
var ZodSymbol = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.symbol) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.symbol,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input.data);
  }
};
ZodSymbol.create = (params) => {
  return new ZodSymbol({
    typeName: ZodFirstPartyTypeKind.ZodSymbol,
    ...processCreateParams(params)
  });
};
var ZodUndefined = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.undefined) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.undefined,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input.data);
  }
};
ZodUndefined.create = (params) => {
  return new ZodUndefined({
    typeName: ZodFirstPartyTypeKind.ZodUndefined,
    ...processCreateParams(params)
  });
};
var ZodNull = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.null) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.null,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input.data);
  }
};
ZodNull.create = (params) => {
  return new ZodNull({
    typeName: ZodFirstPartyTypeKind.ZodNull,
    ...processCreateParams(params)
  });
};
var ZodAny = class extends ZodType {
  constructor() {
    super(...arguments);
    this._any = true;
  }
  _parse(input) {
    return OK(input.data);
  }
};
ZodAny.create = (params) => {
  return new ZodAny({
    typeName: ZodFirstPartyTypeKind.ZodAny,
    ...processCreateParams(params)
  });
};
var ZodUnknown = class extends ZodType {
  constructor() {
    super(...arguments);
    this._unknown = true;
  }
  _parse(input) {
    return OK(input.data);
  }
};
ZodUnknown.create = (params) => {
  return new ZodUnknown({
    typeName: ZodFirstPartyTypeKind.ZodUnknown,
    ...processCreateParams(params)
  });
};
var ZodNever = class extends ZodType {
  _parse(input) {
    const ctx = this._getOrReturnCtx(input);
    addIssueToContext(ctx, {
      code: ZodIssueCode.invalid_type,
      expected: ZodParsedType.never,
      received: ctx.parsedType
    });
    return INVALID;
  }
};
ZodNever.create = (params) => {
  return new ZodNever({
    typeName: ZodFirstPartyTypeKind.ZodNever,
    ...processCreateParams(params)
  });
};
var ZodVoid = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.undefined) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.void,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input.data);
  }
};
ZodVoid.create = (params) => {
  return new ZodVoid({
    typeName: ZodFirstPartyTypeKind.ZodVoid,
    ...processCreateParams(params)
  });
};
var ZodArray = class _ZodArray extends ZodType {
  _parse(input) {
    const { ctx, status } = this._processInputParams(input);
    const def = this._def;
    if (ctx.parsedType !== ZodParsedType.array) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.array,
        received: ctx.parsedType
      });
      return INVALID;
    }
    if (def.exactLength !== null) {
      const tooBig = ctx.data.length > def.exactLength.value;
      const tooSmall = ctx.data.length < def.exactLength.value;
      if (tooBig || tooSmall) {
        addIssueToContext(ctx, {
          code: tooBig ? ZodIssueCode.too_big : ZodIssueCode.too_small,
          minimum: tooSmall ? def.exactLength.value : void 0,
          maximum: tooBig ? def.exactLength.value : void 0,
          type: "array",
          inclusive: true,
          exact: true,
          message: def.exactLength.message
        });
        status.dirty();
      }
    }
    if (def.minLength !== null) {
      if (ctx.data.length < def.minLength.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_small,
          minimum: def.minLength.value,
          type: "array",
          inclusive: true,
          exact: false,
          message: def.minLength.message
        });
        status.dirty();
      }
    }
    if (def.maxLength !== null) {
      if (ctx.data.length > def.maxLength.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_big,
          maximum: def.maxLength.value,
          type: "array",
          inclusive: true,
          exact: false,
          message: def.maxLength.message
        });
        status.dirty();
      }
    }
    if (ctx.common.async) {
      return Promise.all([...ctx.data].map((item, i) => {
        return def.type._parseAsync(new ParseInputLazyPath(ctx, item, ctx.path, i));
      })).then((result2) => {
        return ParseStatus.mergeArray(status, result2);
      });
    }
    const result = [...ctx.data].map((item, i) => {
      return def.type._parseSync(new ParseInputLazyPath(ctx, item, ctx.path, i));
    });
    return ParseStatus.mergeArray(status, result);
  }
  get element() {
    return this._def.type;
  }
  min(minLength, message) {
    return new _ZodArray({
      ...this._def,
      minLength: { value: minLength, message: errorUtil.toString(message) }
    });
  }
  max(maxLength, message) {
    return new _ZodArray({
      ...this._def,
      maxLength: { value: maxLength, message: errorUtil.toString(message) }
    });
  }
  length(len, message) {
    return new _ZodArray({
      ...this._def,
      exactLength: { value: len, message: errorUtil.toString(message) }
    });
  }
  nonempty(message) {
    return this.min(1, message);
  }
};
ZodArray.create = (schema, params) => {
  return new ZodArray({
    type: schema,
    minLength: null,
    maxLength: null,
    exactLength: null,
    typeName: ZodFirstPartyTypeKind.ZodArray,
    ...processCreateParams(params)
  });
};
function deepPartialify(schema) {
  if (schema instanceof ZodObject) {
    const newShape = {};
    for (const key in schema.shape) {
      const fieldSchema = schema.shape[key];
      newShape[key] = ZodOptional.create(deepPartialify(fieldSchema));
    }
    return new ZodObject({
      ...schema._def,
      shape: () => newShape
    });
  } else if (schema instanceof ZodArray) {
    return new ZodArray({
      ...schema._def,
      type: deepPartialify(schema.element)
    });
  } else if (schema instanceof ZodOptional) {
    return ZodOptional.create(deepPartialify(schema.unwrap()));
  } else if (schema instanceof ZodNullable) {
    return ZodNullable.create(deepPartialify(schema.unwrap()));
  } else if (schema instanceof ZodTuple) {
    return ZodTuple.create(schema.items.map((item) => deepPartialify(item)));
  } else {
    return schema;
  }
}
var ZodObject = class _ZodObject extends ZodType {
  constructor() {
    super(...arguments);
    this._cached = null;
    this.nonstrict = this.passthrough;
    this.augment = this.extend;
  }
  _getCached() {
    if (this._cached !== null)
      return this._cached;
    const shape = this._def.shape();
    const keys = util.objectKeys(shape);
    this._cached = { shape, keys };
    return this._cached;
  }
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.object) {
      const ctx2 = this._getOrReturnCtx(input);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.object,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    const { status, ctx } = this._processInputParams(input);
    const { shape, keys: shapeKeys } = this._getCached();
    const extraKeys = [];
    if (!(this._def.catchall instanceof ZodNever && this._def.unknownKeys === "strip")) {
      for (const key in ctx.data) {
        if (!shapeKeys.includes(key)) {
          extraKeys.push(key);
        }
      }
    }
    const pairs = [];
    for (const key of shapeKeys) {
      const keyValidator = shape[key];
      const value = ctx.data[key];
      pairs.push({
        key: { status: "valid", value: key },
        value: keyValidator._parse(new ParseInputLazyPath(ctx, value, ctx.path, key)),
        alwaysSet: key in ctx.data
      });
    }
    if (this._def.catchall instanceof ZodNever) {
      const unknownKeys = this._def.unknownKeys;
      if (unknownKeys === "passthrough") {
        for (const key of extraKeys) {
          pairs.push({
            key: { status: "valid", value: key },
            value: { status: "valid", value: ctx.data[key] }
          });
        }
      } else if (unknownKeys === "strict") {
        if (extraKeys.length > 0) {
          addIssueToContext(ctx, {
            code: ZodIssueCode.unrecognized_keys,
            keys: extraKeys
          });
          status.dirty();
        }
      } else if (unknownKeys === "strip") {
      } else {
        throw new Error(`Internal ZodObject error: invalid unknownKeys value.`);
      }
    } else {
      const catchall = this._def.catchall;
      for (const key of extraKeys) {
        const value = ctx.data[key];
        pairs.push({
          key: { status: "valid", value: key },
          value: catchall._parse(
            new ParseInputLazyPath(ctx, value, ctx.path, key)
            //, ctx.child(key), value, getParsedType(value)
          ),
          alwaysSet: key in ctx.data
        });
      }
    }
    if (ctx.common.async) {
      return Promise.resolve().then(async () => {
        const syncPairs = [];
        for (const pair of pairs) {
          const key = await pair.key;
          const value = await pair.value;
          syncPairs.push({
            key,
            value,
            alwaysSet: pair.alwaysSet
          });
        }
        return syncPairs;
      }).then((syncPairs) => {
        return ParseStatus.mergeObjectSync(status, syncPairs);
      });
    } else {
      return ParseStatus.mergeObjectSync(status, pairs);
    }
  }
  get shape() {
    return this._def.shape();
  }
  strict(message) {
    errorUtil.errToObj;
    return new _ZodObject({
      ...this._def,
      unknownKeys: "strict",
      ...message !== void 0 ? {
        errorMap: (issue, ctx) => {
          const defaultError = this._def.errorMap?.(issue, ctx).message ?? ctx.defaultError;
          if (issue.code === "unrecognized_keys")
            return {
              message: errorUtil.errToObj(message).message ?? defaultError
            };
          return {
            message: defaultError
          };
        }
      } : {}
    });
  }
  strip() {
    return new _ZodObject({
      ...this._def,
      unknownKeys: "strip"
    });
  }
  passthrough() {
    return new _ZodObject({
      ...this._def,
      unknownKeys: "passthrough"
    });
  }
  // const AugmentFactory =
  //   <Def extends ZodObjectDef>(def: Def) =>
  //   <Augmentation extends ZodRawShape>(
  //     augmentation: Augmentation
  //   ): ZodObject<
  //     extendShape<ReturnType<Def["shape"]>, Augmentation>,
  //     Def["unknownKeys"],
  //     Def["catchall"]
  //   > => {
  //     return new ZodObject({
  //       ...def,
  //       shape: () => ({
  //         ...def.shape(),
  //         ...augmentation,
  //       }),
  //     }) as any;
  //   };
  extend(augmentation) {
    return new _ZodObject({
      ...this._def,
      shape: () => ({
        ...this._def.shape(),
        ...augmentation
      })
    });
  }
  /**
   * Prior to zod@1.0.12 there was a bug in the
   * inferred type of merged objects. Please
   * upgrade if you are experiencing issues.
   */
  merge(merging) {
    const merged = new _ZodObject({
      unknownKeys: merging._def.unknownKeys,
      catchall: merging._def.catchall,
      shape: () => ({
        ...this._def.shape(),
        ...merging._def.shape()
      }),
      typeName: ZodFirstPartyTypeKind.ZodObject
    });
    return merged;
  }
  // merge<
  //   Incoming extends AnyZodObject,
  //   Augmentation extends Incoming["shape"],
  //   NewOutput extends {
  //     [k in keyof Augmentation | keyof Output]: k extends keyof Augmentation
  //       ? Augmentation[k]["_output"]
  //       : k extends keyof Output
  //       ? Output[k]
  //       : never;
  //   },
  //   NewInput extends {
  //     [k in keyof Augmentation | keyof Input]: k extends keyof Augmentation
  //       ? Augmentation[k]["_input"]
  //       : k extends keyof Input
  //       ? Input[k]
  //       : never;
  //   }
  // >(
  //   merging: Incoming
  // ): ZodObject<
  //   extendShape<T, ReturnType<Incoming["_def"]["shape"]>>,
  //   Incoming["_def"]["unknownKeys"],
  //   Incoming["_def"]["catchall"],
  //   NewOutput,
  //   NewInput
  // > {
  //   const merged: any = new ZodObject({
  //     unknownKeys: merging._def.unknownKeys,
  //     catchall: merging._def.catchall,
  //     shape: () =>
  //       objectUtil.mergeShapes(this._def.shape(), merging._def.shape()),
  //     typeName: ZodFirstPartyTypeKind.ZodObject,
  //   }) as any;
  //   return merged;
  // }
  setKey(key, schema) {
    return this.augment({ [key]: schema });
  }
  // merge<Incoming extends AnyZodObject>(
  //   merging: Incoming
  // ): //ZodObject<T & Incoming["_shape"], UnknownKeys, Catchall> = (merging) => {
  // ZodObject<
  //   extendShape<T, ReturnType<Incoming["_def"]["shape"]>>,
  //   Incoming["_def"]["unknownKeys"],
  //   Incoming["_def"]["catchall"]
  // > {
  //   // const mergedShape = objectUtil.mergeShapes(
  //   //   this._def.shape(),
  //   //   merging._def.shape()
  //   // );
  //   const merged: any = new ZodObject({
  //     unknownKeys: merging._def.unknownKeys,
  //     catchall: merging._def.catchall,
  //     shape: () =>
  //       objectUtil.mergeShapes(this._def.shape(), merging._def.shape()),
  //     typeName: ZodFirstPartyTypeKind.ZodObject,
  //   }) as any;
  //   return merged;
  // }
  catchall(index) {
    return new _ZodObject({
      ...this._def,
      catchall: index
    });
  }
  pick(mask) {
    const shape = {};
    for (const key of util.objectKeys(mask)) {
      if (mask[key] && this.shape[key]) {
        shape[key] = this.shape[key];
      }
    }
    return new _ZodObject({
      ...this._def,
      shape: () => shape
    });
  }
  omit(mask) {
    const shape = {};
    for (const key of util.objectKeys(this.shape)) {
      if (!mask[key]) {
        shape[key] = this.shape[key];
      }
    }
    return new _ZodObject({
      ...this._def,
      shape: () => shape
    });
  }
  /**
   * @deprecated
   */
  deepPartial() {
    return deepPartialify(this);
  }
  partial(mask) {
    const newShape = {};
    for (const key of util.objectKeys(this.shape)) {
      const fieldSchema = this.shape[key];
      if (mask && !mask[key]) {
        newShape[key] = fieldSchema;
      } else {
        newShape[key] = fieldSchema.optional();
      }
    }
    return new _ZodObject({
      ...this._def,
      shape: () => newShape
    });
  }
  required(mask) {
    const newShape = {};
    for (const key of util.objectKeys(this.shape)) {
      if (mask && !mask[key]) {
        newShape[key] = this.shape[key];
      } else {
        const fieldSchema = this.shape[key];
        let newField = fieldSchema;
        while (newField instanceof ZodOptional) {
          newField = newField._def.innerType;
        }
        newShape[key] = newField;
      }
    }
    return new _ZodObject({
      ...this._def,
      shape: () => newShape
    });
  }
  keyof() {
    return createZodEnum(util.objectKeys(this.shape));
  }
};
ZodObject.create = (shape, params) => {
  return new ZodObject({
    shape: () => shape,
    unknownKeys: "strip",
    catchall: ZodNever.create(),
    typeName: ZodFirstPartyTypeKind.ZodObject,
    ...processCreateParams(params)
  });
};
ZodObject.strictCreate = (shape, params) => {
  return new ZodObject({
    shape: () => shape,
    unknownKeys: "strict",
    catchall: ZodNever.create(),
    typeName: ZodFirstPartyTypeKind.ZodObject,
    ...processCreateParams(params)
  });
};
ZodObject.lazycreate = (shape, params) => {
  return new ZodObject({
    shape,
    unknownKeys: "strip",
    catchall: ZodNever.create(),
    typeName: ZodFirstPartyTypeKind.ZodObject,
    ...processCreateParams(params)
  });
};
var ZodUnion = class extends ZodType {
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    const options = this._def.options;
    function handleResults(results) {
      for (const result of results) {
        if (result.result.status === "valid") {
          return result.result;
        }
      }
      for (const result of results) {
        if (result.result.status === "dirty") {
          ctx.common.issues.push(...result.ctx.common.issues);
          return result.result;
        }
      }
      const unionErrors = results.map((result) => new ZodError(result.ctx.common.issues));
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_union,
        unionErrors
      });
      return INVALID;
    }
    if (ctx.common.async) {
      return Promise.all(options.map(async (option) => {
        const childCtx = {
          ...ctx,
          common: {
            ...ctx.common,
            issues: []
          },
          parent: null
        };
        return {
          result: await option._parseAsync({
            data: ctx.data,
            path: ctx.path,
            parent: childCtx
          }),
          ctx: childCtx
        };
      })).then(handleResults);
    } else {
      let dirty = void 0;
      const issues = [];
      for (const option of options) {
        const childCtx = {
          ...ctx,
          common: {
            ...ctx.common,
            issues: []
          },
          parent: null
        };
        const result = option._parseSync({
          data: ctx.data,
          path: ctx.path,
          parent: childCtx
        });
        if (result.status === "valid") {
          return result;
        } else if (result.status === "dirty" && !dirty) {
          dirty = { result, ctx: childCtx };
        }
        if (childCtx.common.issues.length) {
          issues.push(childCtx.common.issues);
        }
      }
      if (dirty) {
        ctx.common.issues.push(...dirty.ctx.common.issues);
        return dirty.result;
      }
      const unionErrors = issues.map((issues2) => new ZodError(issues2));
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_union,
        unionErrors
      });
      return INVALID;
    }
  }
  get options() {
    return this._def.options;
  }
};
ZodUnion.create = (types, params) => {
  return new ZodUnion({
    options: types,
    typeName: ZodFirstPartyTypeKind.ZodUnion,
    ...processCreateParams(params)
  });
};
var getDiscriminator = (type) => {
  if (type instanceof ZodLazy) {
    return getDiscriminator(type.schema);
  } else if (type instanceof ZodEffects) {
    return getDiscriminator(type.innerType());
  } else if (type instanceof ZodLiteral) {
    return [type.value];
  } else if (type instanceof ZodEnum) {
    return type.options;
  } else if (type instanceof ZodNativeEnum) {
    return util.objectValues(type.enum);
  } else if (type instanceof ZodDefault) {
    return getDiscriminator(type._def.innerType);
  } else if (type instanceof ZodUndefined) {
    return [void 0];
  } else if (type instanceof ZodNull) {
    return [null];
  } else if (type instanceof ZodOptional) {
    return [void 0, ...getDiscriminator(type.unwrap())];
  } else if (type instanceof ZodNullable) {
    return [null, ...getDiscriminator(type.unwrap())];
  } else if (type instanceof ZodBranded) {
    return getDiscriminator(type.unwrap());
  } else if (type instanceof ZodReadonly) {
    return getDiscriminator(type.unwrap());
  } else if (type instanceof ZodCatch) {
    return getDiscriminator(type._def.innerType);
  } else {
    return [];
  }
};
var ZodDiscriminatedUnion = class _ZodDiscriminatedUnion extends ZodType {
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.object) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.object,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const discriminator = this.discriminator;
    const discriminatorValue = ctx.data[discriminator];
    const option = this.optionsMap.get(discriminatorValue);
    if (!option) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_union_discriminator,
        options: Array.from(this.optionsMap.keys()),
        path: [discriminator]
      });
      return INVALID;
    }
    if (ctx.common.async) {
      return option._parseAsync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      });
    } else {
      return option._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      });
    }
  }
  get discriminator() {
    return this._def.discriminator;
  }
  get options() {
    return this._def.options;
  }
  get optionsMap() {
    return this._def.optionsMap;
  }
  /**
   * The constructor of the discriminated union schema. Its behaviour is very similar to that of the normal z.union() constructor.
   * However, it only allows a union of objects, all of which need to share a discriminator property. This property must
   * have a different value for each object in the union.
   * @param discriminator the name of the discriminator property
   * @param types an array of object schemas
   * @param params
   */
  static create(discriminator, options, params) {
    const optionsMap = /* @__PURE__ */ new Map();
    for (const type of options) {
      const discriminatorValues = getDiscriminator(type.shape[discriminator]);
      if (!discriminatorValues.length) {
        throw new Error(`A discriminator value for key \`${discriminator}\` could not be extracted from all schema options`);
      }
      for (const value of discriminatorValues) {
        if (optionsMap.has(value)) {
          throw new Error(`Discriminator property ${String(discriminator)} has duplicate value ${String(value)}`);
        }
        optionsMap.set(value, type);
      }
    }
    return new _ZodDiscriminatedUnion({
      typeName: ZodFirstPartyTypeKind.ZodDiscriminatedUnion,
      discriminator,
      options,
      optionsMap,
      ...processCreateParams(params)
    });
  }
};
function mergeValues(a, b) {
  const aType = getParsedType(a);
  const bType = getParsedType(b);
  if (a === b) {
    return { valid: true, data: a };
  } else if (aType === ZodParsedType.object && bType === ZodParsedType.object) {
    const bKeys = util.objectKeys(b);
    const sharedKeys = util.objectKeys(a).filter((key) => bKeys.indexOf(key) !== -1);
    const newObj = { ...a, ...b };
    for (const key of sharedKeys) {
      const sharedValue = mergeValues(a[key], b[key]);
      if (!sharedValue.valid) {
        return { valid: false };
      }
      newObj[key] = sharedValue.data;
    }
    return { valid: true, data: newObj };
  } else if (aType === ZodParsedType.array && bType === ZodParsedType.array) {
    if (a.length !== b.length) {
      return { valid: false };
    }
    const newArray = [];
    for (let index = 0; index < a.length; index++) {
      const itemA = a[index];
      const itemB = b[index];
      const sharedValue = mergeValues(itemA, itemB);
      if (!sharedValue.valid) {
        return { valid: false };
      }
      newArray.push(sharedValue.data);
    }
    return { valid: true, data: newArray };
  } else if (aType === ZodParsedType.date && bType === ZodParsedType.date && +a === +b) {
    return { valid: true, data: a };
  } else {
    return { valid: false };
  }
}
var ZodIntersection = class extends ZodType {
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    const handleParsed = (parsedLeft, parsedRight) => {
      if (isAborted(parsedLeft) || isAborted(parsedRight)) {
        return INVALID;
      }
      const merged = mergeValues(parsedLeft.value, parsedRight.value);
      if (!merged.valid) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.invalid_intersection_types
        });
        return INVALID;
      }
      if (isDirty(parsedLeft) || isDirty(parsedRight)) {
        status.dirty();
      }
      return { status: status.value, value: merged.data };
    };
    if (ctx.common.async) {
      return Promise.all([
        this._def.left._parseAsync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        }),
        this._def.right._parseAsync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        })
      ]).then(([left, right]) => handleParsed(left, right));
    } else {
      return handleParsed(this._def.left._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      }), this._def.right._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      }));
    }
  }
};
ZodIntersection.create = (left, right, params) => {
  return new ZodIntersection({
    left,
    right,
    typeName: ZodFirstPartyTypeKind.ZodIntersection,
    ...processCreateParams(params)
  });
};
var ZodTuple = class _ZodTuple extends ZodType {
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.array) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.array,
        received: ctx.parsedType
      });
      return INVALID;
    }
    if (ctx.data.length < this._def.items.length) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.too_small,
        minimum: this._def.items.length,
        inclusive: true,
        exact: false,
        type: "array"
      });
      return INVALID;
    }
    const rest = this._def.rest;
    if (!rest && ctx.data.length > this._def.items.length) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.too_big,
        maximum: this._def.items.length,
        inclusive: true,
        exact: false,
        type: "array"
      });
      status.dirty();
    }
    const items = [...ctx.data].map((item, itemIndex) => {
      const schema = this._def.items[itemIndex] || this._def.rest;
      if (!schema)
        return null;
      return schema._parse(new ParseInputLazyPath(ctx, item, ctx.path, itemIndex));
    }).filter((x) => !!x);
    if (ctx.common.async) {
      return Promise.all(items).then((results) => {
        return ParseStatus.mergeArray(status, results);
      });
    } else {
      return ParseStatus.mergeArray(status, items);
    }
  }
  get items() {
    return this._def.items;
  }
  rest(rest) {
    return new _ZodTuple({
      ...this._def,
      rest
    });
  }
};
ZodTuple.create = (schemas, params) => {
  if (!Array.isArray(schemas)) {
    throw new Error("You must pass an array of schemas to z.tuple([ ... ])");
  }
  return new ZodTuple({
    items: schemas,
    typeName: ZodFirstPartyTypeKind.ZodTuple,
    rest: null,
    ...processCreateParams(params)
  });
};
var ZodRecord = class _ZodRecord extends ZodType {
  get keySchema() {
    return this._def.keyType;
  }
  get valueSchema() {
    return this._def.valueType;
  }
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.object) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.object,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const pairs = [];
    const keyType = this._def.keyType;
    const valueType = this._def.valueType;
    for (const key in ctx.data) {
      pairs.push({
        key: keyType._parse(new ParseInputLazyPath(ctx, key, ctx.path, key)),
        value: valueType._parse(new ParseInputLazyPath(ctx, ctx.data[key], ctx.path, key)),
        alwaysSet: key in ctx.data
      });
    }
    if (ctx.common.async) {
      return ParseStatus.mergeObjectAsync(status, pairs);
    } else {
      return ParseStatus.mergeObjectSync(status, pairs);
    }
  }
  get element() {
    return this._def.valueType;
  }
  static create(first, second, third) {
    if (second instanceof ZodType) {
      return new _ZodRecord({
        keyType: first,
        valueType: second,
        typeName: ZodFirstPartyTypeKind.ZodRecord,
        ...processCreateParams(third)
      });
    }
    return new _ZodRecord({
      keyType: ZodString.create(),
      valueType: first,
      typeName: ZodFirstPartyTypeKind.ZodRecord,
      ...processCreateParams(second)
    });
  }
};
var ZodMap = class extends ZodType {
  get keySchema() {
    return this._def.keyType;
  }
  get valueSchema() {
    return this._def.valueType;
  }
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.map) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.map,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const keyType = this._def.keyType;
    const valueType = this._def.valueType;
    const pairs = [...ctx.data.entries()].map(([key, value], index) => {
      return {
        key: keyType._parse(new ParseInputLazyPath(ctx, key, ctx.path, [index, "key"])),
        value: valueType._parse(new ParseInputLazyPath(ctx, value, ctx.path, [index, "value"]))
      };
    });
    if (ctx.common.async) {
      const finalMap = /* @__PURE__ */ new Map();
      return Promise.resolve().then(async () => {
        for (const pair of pairs) {
          const key = await pair.key;
          const value = await pair.value;
          if (key.status === "aborted" || value.status === "aborted") {
            return INVALID;
          }
          if (key.status === "dirty" || value.status === "dirty") {
            status.dirty();
          }
          finalMap.set(key.value, value.value);
        }
        return { status: status.value, value: finalMap };
      });
    } else {
      const finalMap = /* @__PURE__ */ new Map();
      for (const pair of pairs) {
        const key = pair.key;
        const value = pair.value;
        if (key.status === "aborted" || value.status === "aborted") {
          return INVALID;
        }
        if (key.status === "dirty" || value.status === "dirty") {
          status.dirty();
        }
        finalMap.set(key.value, value.value);
      }
      return { status: status.value, value: finalMap };
    }
  }
};
ZodMap.create = (keyType, valueType, params) => {
  return new ZodMap({
    valueType,
    keyType,
    typeName: ZodFirstPartyTypeKind.ZodMap,
    ...processCreateParams(params)
  });
};
var ZodSet = class _ZodSet extends ZodType {
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.set) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.set,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const def = this._def;
    if (def.minSize !== null) {
      if (ctx.data.size < def.minSize.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_small,
          minimum: def.minSize.value,
          type: "set",
          inclusive: true,
          exact: false,
          message: def.minSize.message
        });
        status.dirty();
      }
    }
    if (def.maxSize !== null) {
      if (ctx.data.size > def.maxSize.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_big,
          maximum: def.maxSize.value,
          type: "set",
          inclusive: true,
          exact: false,
          message: def.maxSize.message
        });
        status.dirty();
      }
    }
    const valueType = this._def.valueType;
    function finalizeSet(elements2) {
      const parsedSet = /* @__PURE__ */ new Set();
      for (const element of elements2) {
        if (element.status === "aborted")
          return INVALID;
        if (element.status === "dirty")
          status.dirty();
        parsedSet.add(element.value);
      }
      return { status: status.value, value: parsedSet };
    }
    const elements = [...ctx.data.values()].map((item, i) => valueType._parse(new ParseInputLazyPath(ctx, item, ctx.path, i)));
    if (ctx.common.async) {
      return Promise.all(elements).then((elements2) => finalizeSet(elements2));
    } else {
      return finalizeSet(elements);
    }
  }
  min(minSize, message) {
    return new _ZodSet({
      ...this._def,
      minSize: { value: minSize, message: errorUtil.toString(message) }
    });
  }
  max(maxSize, message) {
    return new _ZodSet({
      ...this._def,
      maxSize: { value: maxSize, message: errorUtil.toString(message) }
    });
  }
  size(size, message) {
    return this.min(size, message).max(size, message);
  }
  nonempty(message) {
    return this.min(1, message);
  }
};
ZodSet.create = (valueType, params) => {
  return new ZodSet({
    valueType,
    minSize: null,
    maxSize: null,
    typeName: ZodFirstPartyTypeKind.ZodSet,
    ...processCreateParams(params)
  });
};
var ZodFunction = class _ZodFunction extends ZodType {
  constructor() {
    super(...arguments);
    this.validate = this.implement;
  }
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.function) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.function,
        received: ctx.parsedType
      });
      return INVALID;
    }
    function makeArgsIssue(args, error) {
      return makeIssue({
        data: args,
        path: ctx.path,
        errorMaps: [ctx.common.contextualErrorMap, ctx.schemaErrorMap, getErrorMap(), en_default].filter((x) => !!x),
        issueData: {
          code: ZodIssueCode.invalid_arguments,
          argumentsError: error
        }
      });
    }
    function makeReturnsIssue(returns, error) {
      return makeIssue({
        data: returns,
        path: ctx.path,
        errorMaps: [ctx.common.contextualErrorMap, ctx.schemaErrorMap, getErrorMap(), en_default].filter((x) => !!x),
        issueData: {
          code: ZodIssueCode.invalid_return_type,
          returnTypeError: error
        }
      });
    }
    const params = { errorMap: ctx.common.contextualErrorMap };
    const fn = ctx.data;
    if (this._def.returns instanceof ZodPromise) {
      const me = this;
      return OK(async function(...args) {
        const error = new ZodError([]);
        const parsedArgs = await me._def.args.parseAsync(args, params).catch((e) => {
          error.addIssue(makeArgsIssue(args, e));
          throw error;
        });
        const result = await Reflect.apply(fn, this, parsedArgs);
        const parsedReturns = await me._def.returns._def.type.parseAsync(result, params).catch((e) => {
          error.addIssue(makeReturnsIssue(result, e));
          throw error;
        });
        return parsedReturns;
      });
    } else {
      const me = this;
      return OK(function(...args) {
        const parsedArgs = me._def.args.safeParse(args, params);
        if (!parsedArgs.success) {
          throw new ZodError([makeArgsIssue(args, parsedArgs.error)]);
        }
        const result = Reflect.apply(fn, this, parsedArgs.data);
        const parsedReturns = me._def.returns.safeParse(result, params);
        if (!parsedReturns.success) {
          throw new ZodError([makeReturnsIssue(result, parsedReturns.error)]);
        }
        return parsedReturns.data;
      });
    }
  }
  parameters() {
    return this._def.args;
  }
  returnType() {
    return this._def.returns;
  }
  args(...items) {
    return new _ZodFunction({
      ...this._def,
      args: ZodTuple.create(items).rest(ZodUnknown.create())
    });
  }
  returns(returnType) {
    return new _ZodFunction({
      ...this._def,
      returns: returnType
    });
  }
  implement(func) {
    const validatedFunc = this.parse(func);
    return validatedFunc;
  }
  strictImplement(func) {
    const validatedFunc = this.parse(func);
    return validatedFunc;
  }
  static create(args, returns, params) {
    return new _ZodFunction({
      args: args ? args : ZodTuple.create([]).rest(ZodUnknown.create()),
      returns: returns || ZodUnknown.create(),
      typeName: ZodFirstPartyTypeKind.ZodFunction,
      ...processCreateParams(params)
    });
  }
};
var ZodLazy = class extends ZodType {
  get schema() {
    return this._def.getter();
  }
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    const lazySchema = this._def.getter();
    return lazySchema._parse({ data: ctx.data, path: ctx.path, parent: ctx });
  }
};
ZodLazy.create = (getter, params) => {
  return new ZodLazy({
    getter,
    typeName: ZodFirstPartyTypeKind.ZodLazy,
    ...processCreateParams(params)
  });
};
var ZodLiteral = class extends ZodType {
  _parse(input) {
    if (input.data !== this._def.value) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        received: ctx.data,
        code: ZodIssueCode.invalid_literal,
        expected: this._def.value
      });
      return INVALID;
    }
    return { status: "valid", value: input.data };
  }
  get value() {
    return this._def.value;
  }
};
ZodLiteral.create = (value, params) => {
  return new ZodLiteral({
    value,
    typeName: ZodFirstPartyTypeKind.ZodLiteral,
    ...processCreateParams(params)
  });
};
function createZodEnum(values, params) {
  return new ZodEnum({
    values,
    typeName: ZodFirstPartyTypeKind.ZodEnum,
    ...processCreateParams(params)
  });
}
var ZodEnum = class _ZodEnum extends ZodType {
  _parse(input) {
    if (typeof input.data !== "string") {
      const ctx = this._getOrReturnCtx(input);
      const expectedValues = this._def.values;
      addIssueToContext(ctx, {
        expected: util.joinValues(expectedValues),
        received: ctx.parsedType,
        code: ZodIssueCode.invalid_type
      });
      return INVALID;
    }
    if (!this._cache) {
      this._cache = new Set(this._def.values);
    }
    if (!this._cache.has(input.data)) {
      const ctx = this._getOrReturnCtx(input);
      const expectedValues = this._def.values;
      addIssueToContext(ctx, {
        received: ctx.data,
        code: ZodIssueCode.invalid_enum_value,
        options: expectedValues
      });
      return INVALID;
    }
    return OK(input.data);
  }
  get options() {
    return this._def.values;
  }
  get enum() {
    const enumValues = {};
    for (const val of this._def.values) {
      enumValues[val] = val;
    }
    return enumValues;
  }
  get Values() {
    const enumValues = {};
    for (const val of this._def.values) {
      enumValues[val] = val;
    }
    return enumValues;
  }
  get Enum() {
    const enumValues = {};
    for (const val of this._def.values) {
      enumValues[val] = val;
    }
    return enumValues;
  }
  extract(values, newDef = this._def) {
    return _ZodEnum.create(values, {
      ...this._def,
      ...newDef
    });
  }
  exclude(values, newDef = this._def) {
    return _ZodEnum.create(this.options.filter((opt) => !values.includes(opt)), {
      ...this._def,
      ...newDef
    });
  }
};
ZodEnum.create = createZodEnum;
var ZodNativeEnum = class extends ZodType {
  _parse(input) {
    const nativeEnumValues = util.getValidEnumValues(this._def.values);
    const ctx = this._getOrReturnCtx(input);
    if (ctx.parsedType !== ZodParsedType.string && ctx.parsedType !== ZodParsedType.number) {
      const expectedValues = util.objectValues(nativeEnumValues);
      addIssueToContext(ctx, {
        expected: util.joinValues(expectedValues),
        received: ctx.parsedType,
        code: ZodIssueCode.invalid_type
      });
      return INVALID;
    }
    if (!this._cache) {
      this._cache = new Set(util.getValidEnumValues(this._def.values));
    }
    if (!this._cache.has(input.data)) {
      const expectedValues = util.objectValues(nativeEnumValues);
      addIssueToContext(ctx, {
        received: ctx.data,
        code: ZodIssueCode.invalid_enum_value,
        options: expectedValues
      });
      return INVALID;
    }
    return OK(input.data);
  }
  get enum() {
    return this._def.values;
  }
};
ZodNativeEnum.create = (values, params) => {
  return new ZodNativeEnum({
    values,
    typeName: ZodFirstPartyTypeKind.ZodNativeEnum,
    ...processCreateParams(params)
  });
};
var ZodPromise = class extends ZodType {
  unwrap() {
    return this._def.type;
  }
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.promise && ctx.common.async === false) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.promise,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const promisified = ctx.parsedType === ZodParsedType.promise ? ctx.data : Promise.resolve(ctx.data);
    return OK(promisified.then((data) => {
      return this._def.type.parseAsync(data, {
        path: ctx.path,
        errorMap: ctx.common.contextualErrorMap
      });
    }));
  }
};
ZodPromise.create = (schema, params) => {
  return new ZodPromise({
    type: schema,
    typeName: ZodFirstPartyTypeKind.ZodPromise,
    ...processCreateParams(params)
  });
};
var ZodEffects = class extends ZodType {
  innerType() {
    return this._def.schema;
  }
  sourceType() {
    return this._def.schema._def.typeName === ZodFirstPartyTypeKind.ZodEffects ? this._def.schema.sourceType() : this._def.schema;
  }
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    const effect = this._def.effect || null;
    const checkCtx = {
      addIssue: (arg) => {
        addIssueToContext(ctx, arg);
        if (arg.fatal) {
          status.abort();
        } else {
          status.dirty();
        }
      },
      get path() {
        return ctx.path;
      }
    };
    checkCtx.addIssue = checkCtx.addIssue.bind(checkCtx);
    if (effect.type === "preprocess") {
      const processed = effect.transform(ctx.data, checkCtx);
      if (ctx.common.async) {
        return Promise.resolve(processed).then(async (processed2) => {
          if (status.value === "aborted")
            return INVALID;
          const result = await this._def.schema._parseAsync({
            data: processed2,
            path: ctx.path,
            parent: ctx
          });
          if (result.status === "aborted")
            return INVALID;
          if (result.status === "dirty")
            return DIRTY(result.value);
          if (status.value === "dirty")
            return DIRTY(result.value);
          return result;
        });
      } else {
        if (status.value === "aborted")
          return INVALID;
        const result = this._def.schema._parseSync({
          data: processed,
          path: ctx.path,
          parent: ctx
        });
        if (result.status === "aborted")
          return INVALID;
        if (result.status === "dirty")
          return DIRTY(result.value);
        if (status.value === "dirty")
          return DIRTY(result.value);
        return result;
      }
    }
    if (effect.type === "refinement") {
      const executeRefinement = (acc) => {
        const result = effect.refinement(acc, checkCtx);
        if (ctx.common.async) {
          return Promise.resolve(result);
        }
        if (result instanceof Promise) {
          throw new Error("Async refinement encountered during synchronous parse operation. Use .parseAsync instead.");
        }
        return acc;
      };
      if (ctx.common.async === false) {
        const inner = this._def.schema._parseSync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        });
        if (inner.status === "aborted")
          return INVALID;
        if (inner.status === "dirty")
          status.dirty();
        executeRefinement(inner.value);
        return { status: status.value, value: inner.value };
      } else {
        return this._def.schema._parseAsync({ data: ctx.data, path: ctx.path, parent: ctx }).then((inner) => {
          if (inner.status === "aborted")
            return INVALID;
          if (inner.status === "dirty")
            status.dirty();
          return executeRefinement(inner.value).then(() => {
            return { status: status.value, value: inner.value };
          });
        });
      }
    }
    if (effect.type === "transform") {
      if (ctx.common.async === false) {
        const base = this._def.schema._parseSync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        });
        if (!isValid(base))
          return INVALID;
        const result = effect.transform(base.value, checkCtx);
        if (result instanceof Promise) {
          throw new Error(`Asynchronous transform encountered during synchronous parse operation. Use .parseAsync instead.`);
        }
        return { status: status.value, value: result };
      } else {
        return this._def.schema._parseAsync({ data: ctx.data, path: ctx.path, parent: ctx }).then((base) => {
          if (!isValid(base))
            return INVALID;
          return Promise.resolve(effect.transform(base.value, checkCtx)).then((result) => ({
            status: status.value,
            value: result
          }));
        });
      }
    }
    util.assertNever(effect);
  }
};
ZodEffects.create = (schema, effect, params) => {
  return new ZodEffects({
    schema,
    typeName: ZodFirstPartyTypeKind.ZodEffects,
    effect,
    ...processCreateParams(params)
  });
};
ZodEffects.createWithPreprocess = (preprocess, schema, params) => {
  return new ZodEffects({
    schema,
    effect: { type: "preprocess", transform: preprocess },
    typeName: ZodFirstPartyTypeKind.ZodEffects,
    ...processCreateParams(params)
  });
};
var ZodOptional = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType === ZodParsedType.undefined) {
      return OK(void 0);
    }
    return this._def.innerType._parse(input);
  }
  unwrap() {
    return this._def.innerType;
  }
};
ZodOptional.create = (type, params) => {
  return new ZodOptional({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodOptional,
    ...processCreateParams(params)
  });
};
var ZodNullable = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType === ZodParsedType.null) {
      return OK(null);
    }
    return this._def.innerType._parse(input);
  }
  unwrap() {
    return this._def.innerType;
  }
};
ZodNullable.create = (type, params) => {
  return new ZodNullable({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodNullable,
    ...processCreateParams(params)
  });
};
var ZodDefault = class extends ZodType {
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    let data = ctx.data;
    if (ctx.parsedType === ZodParsedType.undefined) {
      data = this._def.defaultValue();
    }
    return this._def.innerType._parse({
      data,
      path: ctx.path,
      parent: ctx
    });
  }
  removeDefault() {
    return this._def.innerType;
  }
};
ZodDefault.create = (type, params) => {
  return new ZodDefault({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodDefault,
    defaultValue: typeof params.default === "function" ? params.default : () => params.default,
    ...processCreateParams(params)
  });
};
var ZodCatch = class extends ZodType {
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    const newCtx = {
      ...ctx,
      common: {
        ...ctx.common,
        issues: []
      }
    };
    const result = this._def.innerType._parse({
      data: newCtx.data,
      path: newCtx.path,
      parent: {
        ...newCtx
      }
    });
    if (isAsync(result)) {
      return result.then((result2) => {
        return {
          status: "valid",
          value: result2.status === "valid" ? result2.value : this._def.catchValue({
            get error() {
              return new ZodError(newCtx.common.issues);
            },
            input: newCtx.data
          })
        };
      });
    } else {
      return {
        status: "valid",
        value: result.status === "valid" ? result.value : this._def.catchValue({
          get error() {
            return new ZodError(newCtx.common.issues);
          },
          input: newCtx.data
        })
      };
    }
  }
  removeCatch() {
    return this._def.innerType;
  }
};
ZodCatch.create = (type, params) => {
  return new ZodCatch({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodCatch,
    catchValue: typeof params.catch === "function" ? params.catch : () => params.catch,
    ...processCreateParams(params)
  });
};
var ZodNaN = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.nan) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.nan,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return { status: "valid", value: input.data };
  }
};
ZodNaN.create = (params) => {
  return new ZodNaN({
    typeName: ZodFirstPartyTypeKind.ZodNaN,
    ...processCreateParams(params)
  });
};
var BRAND = Symbol("zod_brand");
var ZodBranded = class extends ZodType {
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    const data = ctx.data;
    return this._def.type._parse({
      data,
      path: ctx.path,
      parent: ctx
    });
  }
  unwrap() {
    return this._def.type;
  }
};
var ZodPipeline = class _ZodPipeline extends ZodType {
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    if (ctx.common.async) {
      const handleAsync = async () => {
        const inResult = await this._def.in._parseAsync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        });
        if (inResult.status === "aborted")
          return INVALID;
        if (inResult.status === "dirty") {
          status.dirty();
          return DIRTY(inResult.value);
        } else {
          return this._def.out._parseAsync({
            data: inResult.value,
            path: ctx.path,
            parent: ctx
          });
        }
      };
      return handleAsync();
    } else {
      const inResult = this._def.in._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      });
      if (inResult.status === "aborted")
        return INVALID;
      if (inResult.status === "dirty") {
        status.dirty();
        return {
          status: "dirty",
          value: inResult.value
        };
      } else {
        return this._def.out._parseSync({
          data: inResult.value,
          path: ctx.path,
          parent: ctx
        });
      }
    }
  }
  static create(a, b) {
    return new _ZodPipeline({
      in: a,
      out: b,
      typeName: ZodFirstPartyTypeKind.ZodPipeline
    });
  }
};
var ZodReadonly = class extends ZodType {
  _parse(input) {
    const result = this._def.innerType._parse(input);
    const freeze = (data) => {
      if (isValid(data)) {
        data.value = Object.freeze(data.value);
      }
      return data;
    };
    return isAsync(result) ? result.then((data) => freeze(data)) : freeze(result);
  }
  unwrap() {
    return this._def.innerType;
  }
};
ZodReadonly.create = (type, params) => {
  return new ZodReadonly({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodReadonly,
    ...processCreateParams(params)
  });
};
function cleanParams(params, data) {
  const p = typeof params === "function" ? params(data) : typeof params === "string" ? { message: params } : params;
  const p2 = typeof p === "string" ? { message: p } : p;
  return p2;
}
function custom(check, _params = {}, fatal) {
  if (check)
    return ZodAny.create().superRefine((data, ctx) => {
      const r = check(data);
      if (r instanceof Promise) {
        return r.then((r2) => {
          if (!r2) {
            const params = cleanParams(_params, data);
            const _fatal = params.fatal ?? fatal ?? true;
            ctx.addIssue({ code: "custom", ...params, fatal: _fatal });
          }
        });
      }
      if (!r) {
        const params = cleanParams(_params, data);
        const _fatal = params.fatal ?? fatal ?? true;
        ctx.addIssue({ code: "custom", ...params, fatal: _fatal });
      }
      return;
    });
  return ZodAny.create();
}
var late = {
  object: ZodObject.lazycreate
};
var ZodFirstPartyTypeKind;
(function(ZodFirstPartyTypeKind2) {
  ZodFirstPartyTypeKind2["ZodString"] = "ZodString";
  ZodFirstPartyTypeKind2["ZodNumber"] = "ZodNumber";
  ZodFirstPartyTypeKind2["ZodNaN"] = "ZodNaN";
  ZodFirstPartyTypeKind2["ZodBigInt"] = "ZodBigInt";
  ZodFirstPartyTypeKind2["ZodBoolean"] = "ZodBoolean";
  ZodFirstPartyTypeKind2["ZodDate"] = "ZodDate";
  ZodFirstPartyTypeKind2["ZodSymbol"] = "ZodSymbol";
  ZodFirstPartyTypeKind2["ZodUndefined"] = "ZodUndefined";
  ZodFirstPartyTypeKind2["ZodNull"] = "ZodNull";
  ZodFirstPartyTypeKind2["ZodAny"] = "ZodAny";
  ZodFirstPartyTypeKind2["ZodUnknown"] = "ZodUnknown";
  ZodFirstPartyTypeKind2["ZodNever"] = "ZodNever";
  ZodFirstPartyTypeKind2["ZodVoid"] = "ZodVoid";
  ZodFirstPartyTypeKind2["ZodArray"] = "ZodArray";
  ZodFirstPartyTypeKind2["ZodObject"] = "ZodObject";
  ZodFirstPartyTypeKind2["ZodUnion"] = "ZodUnion";
  ZodFirstPartyTypeKind2["ZodDiscriminatedUnion"] = "ZodDiscriminatedUnion";
  ZodFirstPartyTypeKind2["ZodIntersection"] = "ZodIntersection";
  ZodFirstPartyTypeKind2["ZodTuple"] = "ZodTuple";
  ZodFirstPartyTypeKind2["ZodRecord"] = "ZodRecord";
  ZodFirstPartyTypeKind2["ZodMap"] = "ZodMap";
  ZodFirstPartyTypeKind2["ZodSet"] = "ZodSet";
  ZodFirstPartyTypeKind2["ZodFunction"] = "ZodFunction";
  ZodFirstPartyTypeKind2["ZodLazy"] = "ZodLazy";
  ZodFirstPartyTypeKind2["ZodLiteral"] = "ZodLiteral";
  ZodFirstPartyTypeKind2["ZodEnum"] = "ZodEnum";
  ZodFirstPartyTypeKind2["ZodEffects"] = "ZodEffects";
  ZodFirstPartyTypeKind2["ZodNativeEnum"] = "ZodNativeEnum";
  ZodFirstPartyTypeKind2["ZodOptional"] = "ZodOptional";
  ZodFirstPartyTypeKind2["ZodNullable"] = "ZodNullable";
  ZodFirstPartyTypeKind2["ZodDefault"] = "ZodDefault";
  ZodFirstPartyTypeKind2["ZodCatch"] = "ZodCatch";
  ZodFirstPartyTypeKind2["ZodPromise"] = "ZodPromise";
  ZodFirstPartyTypeKind2["ZodBranded"] = "ZodBranded";
  ZodFirstPartyTypeKind2["ZodPipeline"] = "ZodPipeline";
  ZodFirstPartyTypeKind2["ZodReadonly"] = "ZodReadonly";
})(ZodFirstPartyTypeKind || (ZodFirstPartyTypeKind = {}));
var instanceOfType = (cls, params = {
  message: `Input not instance of ${cls.name}`
}) => custom((data) => data instanceof cls, params);
var stringType = ZodString.create;
var numberType = ZodNumber.create;
var nanType = ZodNaN.create;
var bigIntType = ZodBigInt.create;
var booleanType = ZodBoolean.create;
var dateType = ZodDate.create;
var symbolType = ZodSymbol.create;
var undefinedType = ZodUndefined.create;
var nullType = ZodNull.create;
var anyType = ZodAny.create;
var unknownType = ZodUnknown.create;
var neverType = ZodNever.create;
var voidType = ZodVoid.create;
var arrayType = ZodArray.create;
var objectType = ZodObject.create;
var strictObjectType = ZodObject.strictCreate;
var unionType = ZodUnion.create;
var discriminatedUnionType = ZodDiscriminatedUnion.create;
var intersectionType = ZodIntersection.create;
var tupleType = ZodTuple.create;
var recordType = ZodRecord.create;
var mapType = ZodMap.create;
var setType = ZodSet.create;
var functionType = ZodFunction.create;
var lazyType = ZodLazy.create;
var literalType = ZodLiteral.create;
var enumType = ZodEnum.create;
var nativeEnumType = ZodNativeEnum.create;
var promiseType = ZodPromise.create;
var effectsType = ZodEffects.create;
var optionalType = ZodOptional.create;
var nullableType = ZodNullable.create;
var preprocessType = ZodEffects.createWithPreprocess;
var pipelineType = ZodPipeline.create;
var ostring = () => stringType().optional();
var onumber = () => numberType().optional();
var oboolean = () => booleanType().optional();
var coerce = {
  string: ((arg) => ZodString.create({ ...arg, coerce: true })),
  number: ((arg) => ZodNumber.create({ ...arg, coerce: true })),
  boolean: ((arg) => ZodBoolean.create({
    ...arg,
    coerce: true
  })),
  bigint: ((arg) => ZodBigInt.create({ ...arg, coerce: true })),
  date: ((arg) => ZodDate.create({ ...arg, coerce: true }))
};
var NEVER = INVALID;

// src/db/schema.ts
var EMOTION_KEYS = [
  "neutral",
  "happy",
  "sad",
  "angry",
  "blush",
  "intense",
  "yearning",
  "surprised"
];

// src/lib/story/story-file.ts
var text = external_exports.string().trim().min(1, "must not be empty");
var flagMap = external_exports.record(external_exports.union([external_exports.string(), external_exports.boolean()]));
var statRules = external_exports.record(
  external_exports.union([external_exports.number(), external_exports.object({ min: external_exports.number().optional(), max: external_exports.number().optional() }).strict()])
);
var flagCount = external_exports.object({ keys: external_exports.array(text).min(1), min: external_exports.number().int().optional(), max: external_exports.number().int().optional() }).strict();
var timeOfDay = external_exports.enum(["day", "dusk", "night"]);
var conditions = {
  whenFlags: flagMap.optional(),
  forbidFlags: flagMap.optional(),
  requireStats: statRules.optional(),
  requireBonds: statRules.optional(),
  flagCount: flagCount.optional(),
  minEvidenceCount: external_exports.number().optional(),
  maxEvidenceCount: external_exports.number().optional()
};
var revealCondition = external_exports.object({
  whenFlags: flagMap.optional(),
  forbidFlags: flagMap.optional(),
  minChapter: external_exports.number().int().min(1).optional(),
  requireStats: statRules.optional(),
  requireBonds: statRules.optional(),
  flagCount: flagCount.optional()
}).strict();
var memoryCard = external_exports.object({
  badgeLabel: external_exports.string().optional(),
  title: text,
  tagline: text,
  prose: text,
  cgR2Key: external_exports.string().optional(),
  reciprocalPrompt: external_exports.string().optional(),
  triggerOnIntimateFade: external_exports.boolean().optional()
}).strict();
var secretEntry = external_exports.object({
  id: text,
  fact: text,
  knownBy: external_exports.array(text),
  spoilerTerms: external_exports.array(text).optional(),
  safeTruths: external_exports.array(text.max(240)).max(3).optional(),
  revealWhen: revealCondition.optional(),
  revealScope: external_exports.enum(["global", "pair"]).optional(),
  memoryCard: memoryCard.optional()
}).strict();
var bondStage = external_exports.object({
  level: external_exports.number().int(),
  label: text,
  behaviorPrompt: text,
  requireFlags: flagMap.optional(),
  requireAnyFlags: external_exports.array(text).optional()
}).strict();
var bondConfig = external_exports.object({
  min: external_exports.number().int(),
  max: external_exports.number().int(),
  initial: external_exports.number().int(),
  maxPositiveStepPerTurn: external_exports.number().int().min(1).optional(),
  maxPositiveStepPerChapter: external_exports.number().int().min(1).optional(),
  allowCrossPhaseIcebreaker: external_exports.boolean().optional(),
  stages: external_exports.array(bondStage)
}).strict();
var chapterEnterCondition = external_exports.object({
  whenFlags: flagMap.optional(),
  forbidFlags: flagMap.optional(),
  requireStats: statRules.optional(),
  requireBonds: statRules.optional(),
  flagCount: flagCount.optional()
}).strict();
var suggestion = external_exports.object({
  kind: external_exports.enum(["dialogue", "action", "thought", "defiant", "tender", "scheming", "choice"]),
  tone: external_exports.string().optional(),
  text
}).strict();
var character = external_exports.object({
  id: text,
  name: text,
  alias: external_exports.string().optional(),
  role: text,
  age: external_exports.string().optional(),
  persona: text,
  publicBio: external_exports.string().optional(),
  exampleDialogue: external_exports.string().optional(),
  greeting: external_exports.string(),
  // Supporting cast may have no picture yet: players then see their initial
  coverR2Key: external_exports.string(),
  faceRefR2Key: external_exports.string().optional(),
  sprites: external_exports.object(Object.fromEntries(EMOTION_KEYS.map((k) => [k, external_exports.string().optional()]))).strict(),
  hiddenNameAlias: external_exports.string().optional(),
  revealNameWhen: revealCondition.optional(),
  romanceable: external_exports.boolean().optional(),
  bondConfig: bondConfig.optional(),
  heatLevel: external_exports.enum(["slow_burn", "steamy", "dark_obsessive"]).optional(),
  intimacyStyle: external_exports.string().optional()
}).strict();
var stat = external_exports.object({
  id: text,
  label: text,
  min: external_exports.number(),
  max: external_exports.number(),
  initial: external_exports.number(),
  color: text,
  role: external_exports.enum(["closeness", "tension", "other"]).optional(),
  brackets: external_exports.array(external_exports.object({ min: external_exports.number(), max: external_exports.number(), label: text, levelPrompt: text }).strict()).optional()
}).strict();
var ending = external_exports.object({
  id: text,
  title: text,
  rarity: external_exports.enum(["N", "R", "SR", "SSR"]),
  category: external_exports.enum(["main", "bad"]).optional(),
  routeCharacterId: external_exports.string().optional(),
  summary: text,
  hint: external_exports.string().optional(),
  terminal: external_exports.boolean().optional(),
  cgR2Key: external_exports.string().optional(),
  cgCaption: external_exports.string().optional(),
  trigger: external_exports.object({
    minTurn: external_exports.number().int().optional(),
    minChapter: external_exports.number().int().optional(),
    flagCount: flagCount.optional(),
    minEvidenceCount: external_exports.number().optional(),
    maxEvidenceCount: external_exports.number().optional(),
    requireStats: statRules.optional(),
    requireBonds: statRules.optional(),
    whenFlags: flagMap.optional(),
    requireFlags: flagMap.optional(),
    forbidFlags: flagMap.optional()
  }).strict()
}).strict();
var opening = external_exports.object({
  id: text,
  title: text,
  place: text,
  clock: text,
  timeOfDay: timeOfDay.optional(),
  weather: text,
  bgR2Key: external_exports.string().optional(),
  narration: text,
  suggestions: external_exports.array(suggestion)
}).strict();
var beat = external_exports.object({
  id: text,
  summary: text,
  requiredQuote: external_exports.string().optional(),
  place: external_exports.string().optional(),
  isKeyChoice: external_exports.boolean().optional(),
  isSevere: external_exports.boolean().optional(),
  required: external_exports.boolean().optional(),
  minChapterTurn: external_exports.number().int().min(1).optional(),
  ...conditions
}).strict();
var event = external_exports.object({
  id: text,
  description: text,
  recapLine: external_exports.string().optional(),
  deltas: external_exports.record(external_exports.number()).optional(),
  bondDeltas: external_exports.record(external_exports.number()).optional(),
  setFlags: flagMap.optional(),
  lockRouteCharacterId: external_exports.string().optional(),
  unlockMemoryCardId: external_exports.string().optional(),
  deferredUntilChapter: external_exports.number().int().optional(),
  clearDeferredSourceEvent: external_exports.string().optional(),
  completesBeatId: external_exports.string().optional(),
  requiresCompletedBeatId: external_exports.string().optional(),
  requireEvidenceQuote: external_exports.boolean().optional(),
  isKeyChoice: external_exports.boolean().optional(),
  oneTime: external_exports.boolean().optional(),
  exclusiveGroup: external_exports.string().optional(),
  exclusivePriority: external_exports.number().optional(),
  triggersBadEndId: external_exports.string().optional(),
  triggersEndingId: external_exports.string().optional(),
  warningLine: external_exports.string().optional(),
  choiceSuggestion: suggestion.optional(),
  ...conditions
}).strict();
var derivedFlag = external_exports.object({
  flagKey: text,
  evaluateAtTurn: external_exports.number().int().min(1).optional(),
  trueValue: external_exports.union([external_exports.string(), external_exports.boolean()]),
  falseValue: external_exports.union([external_exports.string(), external_exports.boolean()]),
  requireStats: statRules.optional(),
  requireBonds: statRules.optional(),
  whenFlags: flagMap.optional(),
  requireFlags: flagMap.optional(),
  forbidFlags: flagMap.optional(),
  flagCount: flagCount.optional(),
  minEvidenceCount: external_exports.number().optional(),
  maxEvidenceCount: external_exports.number().optional()
}).strict();
var chapter = external_exports.object({
  id: text,
  number: external_exports.number().int().min(1),
  title: text,
  enterWhen: chapterEnterCondition.optional(),
  routeCharacterId: external_exports.string().optional(),
  timeSpan: text,
  defaultPlace: text,
  defaultClock: text,
  defaultWeather: external_exports.string().optional(),
  defaultTimeOfDay: timeOfDay.optional(),
  defaultBgR2Key: external_exports.string().optional(),
  allowedPlaces: external_exports.array(text).optional(),
  castCharacterIds: external_exports.array(text).optional(),
  initialPresentCharacterIds: external_exports.array(text).optional(),
  castInScene: external_exports.string().optional(),
  minTurnsInChapter: external_exports.number().int().min(1).optional(),
  targetTurns: external_exports.number().int().min(1).optional(),
  keyChoiceTurnPush: external_exports.number().int().min(1).optional(),
  maxTurnsInChapter: external_exports.number().int().min(1).optional(),
  goal: text,
  keyEvent: text,
  chapterHook: text,
  openingProse: external_exports.string().optional(),
  openingProseByFlag: external_exports.array(external_exports.object({ whenFlags: flagMap, prose: text }).strict()).optional(),
  openingSuggestions: external_exports.array(suggestion).optional(),
  chapterHookProse: external_exports.string().optional(),
  immediateAdvanceOnTrigger: external_exports.boolean().optional(),
  derivedFlags: external_exports.array(derivedFlag).optional(),
  forbidIntimacyWhenFlags: external_exports.array(flagMap).optional(),
  closingProseByFlag: external_exports.array(
    external_exports.object({ whenFlags: flagMap, prose: text, skipIfMentionedKeywords: external_exports.array(external_exports.string()).optional() }).strict()
  ).optional(),
  conditionalNotes: external_exports.array(external_exports.object({ ...conditions, note: text }).strict()).optional(),
  stopTriggerPhrases: external_exports.array(text).optional(),
  nextChapterTeaser: external_exports.string().optional(),
  evasionRules: external_exports.string().optional(),
  unlockBackstageTruth: external_exports.boolean().optional(),
  beats: external_exports.array(beat).optional(),
  events: external_exports.array(event).optional(),
  passiveFallback: external_exports.object({
    setFlags: flagMap.optional(),
    note: text,
    recapLine: external_exports.string().optional(),
    endingId: external_exports.string().optional()
  }).strict().optional(),
  passiveFallbackByFlag: external_exports.array(
    external_exports.object({ whenFlags: flagMap, setFlags: flagMap.optional(), note: text, recapLine: external_exports.string().optional() }).strict()
  ).optional(),
  keyCgR2Key: external_exports.string().optional(),
  keyCgCaption: external_exports.string().optional(),
  keyCgTriggerBeatId: external_exports.string().optional(),
  keyCgVariants: external_exports.array(
    external_exports.object({ whenFlags: flagMap, r2Key: text, caption: text, triggerBeatId: external_exports.string().optional() }).strict()
  ).optional(),
  keyChoiceHint: external_exports.string().optional(),
  flagHints: external_exports.array(external_exports.object({ key: text, description: text }).strict()).optional(),
  allowIntimateClimax: external_exports.boolean().optional(),
  isFinale: external_exports.boolean().optional()
}).strict();
var worldConfigSchema = external_exports.object({
  audience: external_exports.enum(["for_her", "for_him", "all"]).optional(),
  coverR2Key: external_exports.string().optional(),
  setting: external_exports.object({
    era: external_exports.string().optional(),
    genre: external_exports.string().optional(),
    missingThings: external_exports.array(external_exports.string()).optional(),
    artStyleId: external_exports.string().optional(),
    heatLevel: external_exports.enum(["slow_burn", "steamy", "dark_obsessive"]).optional(),
    soloIntimateOnly: external_exports.boolean().optional()
  }).strict().optional(),
  playerRole: external_exports.object({
    label: text.max(80),
    pronouns: external_exports.enum(["she/her", "he/him", "they/them", "any"]),
    defaultName: external_exports.string().max(40).optional(),
    appearance: external_exports.string().max(300).optional()
  }).strict().optional(),
  characters: external_exports.array(character).min(1, "needs at least one character"),
  stats: external_exports.array(stat).min(1, "needs at least one stat"),
  endings: external_exports.array(ending).min(1, "needs at least one ending"),
  lorebook: external_exports.array(
    external_exports.object({ id: external_exports.string().optional(), title: external_exports.string().optional(), keys: external_exports.array(text).min(1), content: text }).strict()
  ),
  opening,
  openings: external_exports.array(opening).optional(),
  scenes: external_exports.array(external_exports.object({ place: text, bgR2Key: text }).strict()).optional(),
  chapters: external_exports.array(chapter).optional(),
  secrets: external_exports.array(secretEntry).optional(),
  backstageTruth: external_exports.string().optional(),
  globalEvents: external_exports.array(event).optional(),
  flagRecapLabels: external_exports.record(external_exports.string()).optional(),
  reviews: external_exports.array(external_exports.any()).optional(),
  metrics: external_exports.any().optional()
}).strict();
var storyFileSchema = external_exports.object({
  title: text.max(80),
  tagline: text.max(140),
  synopsis: text.max(1200),
  tags: external_exports.array(text).min(1).max(8),
  config: worldConfigSchema
}).strict();

// src/lib/story/check-story.ts
var MAX_CARDS = 3;
var MAX_FINALE_CARDS = 4;
var MAX_LORE_CHARS = 3200;
var chapterName = (ch, i) => `chapters[${i}] "${ch.title}"`;
function checkStory(input) {
  const parsed = storyFileSchema.safeParse(input);
  if (!parsed.success) {
    const issues2 = parsed.error.issues.map((issue) => {
      const where = issue.path.reduce(
        (acc, p) => typeof p === "number" ? `${acc}[${p}]` : acc ? `${acc}.${p}` : String(p),
        ""
      );
      const message = issue.code === "unrecognized_keys" ? `unknown field ${issue.keys.map((k) => `"${k}"`).join(", ")}. Check the spelling, or remove it: the engine would ignore it` : issue.message;
      return { level: "error", where: where || "file", message };
    });
    return { ok: false, issues: issues2 };
  }
  const story = input;
  const issues = [...checkReferences(story.config), ...checkCraft(story)];
  if (issues.some((i) => i.level === "error")) return { ok: false, issues };
  const exploration = exploreStory(story.config);
  issues.push(...checkPlaythroughs(story.config, exploration));
  return { ok: !issues.some((i) => i.level === "error"), issues, exploration };
}
function conditionBlocks(config) {
  const blocks = [];
  const add = (where, chapterNumber, c, earlierOnly = false) => blocks.push({
    where,
    chapterNumber,
    earlierOnly,
    wantFlags: { ...c.whenFlags, ...c.requireFlags },
    avoidFlags: c.forbidFlags,
    stats: c.requireStats,
    bonds: c.requireBonds,
    flagCount: c.flagCount
  });
  const chapters = config.chapters || [];
  chapters.forEach((ch, i) => {
    const at = chapterName(ch, i);
    const num = ch.number;
    if (ch.enterWhen) add(`${at} > enterWhen`, num, ch.enterWhen, true);
    ch.beats?.forEach((b) => add(`${at} > beats > ${b.id}`, num, b));
    ch.events?.forEach((e) => add(`${at} > events > ${e.id}`, num, e));
    ch.derivedFlags?.forEach((d) => add(`${at} > derivedFlags > ${d.flagKey}`, num, d));
    ch.conditionalNotes?.forEach((n, j) => add(`${at} > conditionalNotes[${j}]`, num, n));
    ch.openingProseByFlag?.forEach((o, j) => add(`${at} > openingProseByFlag[${j}]`, num, o, true));
    ch.closingProseByFlag?.forEach((o, j) => add(`${at} > closingProseByFlag[${j}]`, num, o));
    ch.passiveFallbackByFlag?.forEach((o, j) => add(`${at} > passiveFallbackByFlag[${j}]`, num, o));
    ch.keyCgVariants?.forEach((o, j) => add(`${at} > keyCgVariants[${j}]`, num, o));
    ch.forbidIntimacyWhenFlags?.forEach((f, j) => add(`${at} > forbidIntimacyWhenFlags[${j}]`, num, { whenFlags: f }));
  });
  const maxChapterNumber = Math.max(1, chapters.reduce((m, c) => Math.max(m, c.number), 0));
  config.globalEvents?.forEach((e) => add(`globalEvents > ${e.id}`, maxChapterNumber, e));
  config.endings.forEach((e) => add(`endings > ${e.id} > trigger`, maxChapterNumber, e.trigger));
  config.secrets?.forEach((s) => {
    if (s.revealWhen) add(`secrets > ${s.id} > revealWhen`, maxChapterNumber, s.revealWhen);
  });
  config.characters.forEach((c) => {
    if (c.revealNameWhen) add(`characters > ${c.id} > revealNameWhen`, maxChapterNumber, c.revealNameWhen);
  });
  return blocks;
}
function collectFlagSources(config) {
  const sources = /* @__PURE__ */ new Map();
  const add = (chapterNumber, flags) => {
    for (const [key, value] of Object.entries(flags || {})) {
      const values = sources.get(key) || /* @__PURE__ */ new Map();
      values.set(value, Math.min(values.get(value) ?? Infinity, chapterNumber));
      sources.set(key, values);
    }
  };
  (config.chapters || []).forEach((ch) => {
    ch.events?.forEach((e) => add(ch.number, e.setFlags));
    ch.derivedFlags?.forEach((d) => {
      add(ch.number, { [d.flagKey]: d.trueValue });
      add(ch.number, { [d.flagKey]: d.falseValue });
    });
    add(ch.number, ch.passiveFallback?.setFlags);
    ch.passiveFallbackByFlag?.forEach((f) => add(ch.number, f.setFlags));
    if (!ch.events?.length) ch.flagHints?.forEach((f) => add(ch.number, { [f.key]: true }));
  });
  config.globalEvents?.forEach((e) => add(1, e.setFlags));
  return sources;
}
function checkReferences(config) {
  const issues = [];
  const error = (where, message) => issues.push({ level: "error", where, message });
  const warn = (where, message) => issues.push({ level: "warning", where, message });
  const chapters = config.chapters || [];
  const maxChapterNumber = chapters.reduce((m, c) => Math.max(m, c.number), 0);
  const stats = new Map(config.stats.map((s) => [s.id, s]));
  const endings = new Map(config.endings.map((e) => [e.id, e]));
  const charactersById = new Map(config.characters.map((c) => [c.id, c]));
  const characterIds = new Set(charactersById.keys());
  const secretsById = new Map((config.secrets || []).map((s) => [s.id, s]));
  const allEvents = [...chapters.flatMap((c) => c.events || []), ...config.globalEvents || []];
  const eventsById = new Map(allEvents.map((e) => [e.id, e]));
  const unique = (where, ids) => {
    const seen = /* @__PURE__ */ new Set();
    for (const id of ids) {
      if (seen.has(id)) error(where, `the id "${id}" is used more than once. Ids must be unique in the whole story`);
      seen.add(id);
    }
  };
  unique("characters", config.characters.map((c) => c.id));
  unique("stats", config.stats.map((s) => s.id));
  unique("endings", config.endings.map((e) => e.id));
  unique("openings", (config.openings || []).map((o) => o.id));
  unique("chapters", chapters.map((c) => c.id));
  unique("beats", chapters.flatMap((c) => (c.beats || []).map((b) => b.id)));
  unique("events", allEvents.map((e) => e.id));
  unique("secrets", (config.secrets || []).map((s) => s.id));
  for (const c of config.characters) {
    if (!c.age?.trim()) error(`characters > ${c.id}`, "age is missing. Every character must be an adult, 18 or older");
    else if (/\d/.test(c.age) && parseInt(c.age.replace(/^\D+/, ""), 10) < 18) {
      error(`characters > ${c.id}`, `age is "${c.age}". Every character must be 18 or older`);
    } else if (!/\d/.test(c.age) && !/adult/i.test(c.age)) {
      error(`characters > ${c.id}`, `age "${c.age}" must be a number or say "Adult", e.g. "26" or "Immortal (Adult)"`);
    }
  }
  if (!config.characters[0].coverR2Key.trim()) error(`characters > ${config.characters[0].id}`, 'the lead needs a coverR2Key. Use "/art/covers/default-lead.svg" until you have a picture');
  for (const s of config.stats) {
    const at = `stats > ${s.id}`;
    if (s.min >= s.max) error(at, `min (${s.min}) must be below max (${s.max})`);
    if (s.initial < s.min || s.initial > s.max) error(at, `initial (${s.initial}) is outside ${s.min}-${s.max}`);
    const brackets = [...s.brackets || []].sort((a, b) => a.min - b.min);
    if (brackets.length === 0) warn(at, "has no brackets, so the characters will not behave differently as it changes");
    brackets.forEach((b, i) => {
      const expected = i === 0 ? s.min : brackets[i - 1].max + 1;
      if (b.min > expected) error(at, `no bracket covers ${expected}-${b.min - 1}`);
      if (b.min < expected) error(at, `bracket "${b.label}" (${b.min}-${b.max}) ${i === 0 ? `starts below the minimum ${s.min}` : `overlaps "${brackets[i - 1].label}"`}`);
    });
    const top = brackets[brackets.length - 1];
    if (top && top.max !== s.max) error(at, `brackets must end at ${s.max}, but "${top.label}" ends at ${top.max}`);
  }
  if (!config.stats.some((s) => s.role === "closeness")) {
    warn("stats", 'no stat has "role": "closeness". The first stat will be treated as how close the two are');
  }
  const flagSources = collectFlagSources(config);
  for (const c of config.characters) {
    if (!c.bondConfig) continue;
    const at = `characters > ${c.id} > bondConfig`;
    const bMin = c.bondConfig.min ?? 0;
    const bMax = c.bondConfig.max ?? 4;
    const bInit = c.bondConfig.initial ?? 0;
    if (bMin >= bMax) error(at, `min (${bMin}) must be below max (${bMax})`);
    if (bInit < bMin || bInit > bMax) error(at, `initial (${bInit}) is outside ${bMin}-${bMax}`);
    if (c.bondConfig.maxPositiveStepPerTurn !== void 0 && c.bondConfig.maxPositiveStepPerTurn < 1) {
      error(at, "maxPositiveStepPerTurn must be at least 1");
    }
    const seenLevels = /* @__PURE__ */ new Set();
    for (const st of c.bondConfig.stages || []) {
      const stageAt = `${at} > stages[${st.level}]`;
      if (seenLevels.has(st.level)) error(stageAt, `duplicate bond stage level ${st.level}`);
      seenLevels.add(st.level);
      if (st.level < bMin || st.level > bMax) error(stageAt, `stage level ${st.level} is outside ${bMin}-${bMax}`);
      for (const [fk, fv] of Object.entries(st.requireFlags || {})) {
        const vals = flagSources.get(fk);
        if (!vals || !vals.has(fv)) {
          error(
            stageAt,
            `stage "${st.label}" requires ${fk} = ${JSON.stringify(fv)}, which is never set anywhere`
          );
        }
      }
      if (st.requireAnyFlags && st.requireAnyFlags.length > 0) {
        const setAny = st.requireAnyFlags.filter((fk) => {
          const vals = flagSources.get(fk);
          return vals && [...vals.keys()].some((v) => v !== false && v !== "");
        });
        if (setAny.length === 0) {
          error(
            stageAt,
            `stage "${st.label}" requires any of [${st.requireAnyFlags.join(", ")}], but none of those flags are ever set`
          );
        }
      }
    }
  }
  for (const block of conditionBlocks(config)) {
    for (const [id, bound] of Object.entries(block.stats || {})) {
      const s = stats.get(id);
      if (!s) {
        error(block.where, `requires the stat "${id}", which does not exist`);
        continue;
      }
      const { min, max } = typeof bound === "number" ? { min: bound, max: void 0 } : bound;
      if (min !== void 0 && min > s.max) error(block.where, `needs ${id} at ${min}, but it stops at ${s.max}`);
      if (max !== void 0 && max < s.min) error(block.where, `needs ${id} at most ${max}, but it starts at ${s.min}`);
      if (min !== void 0 && max !== void 0 && min > max) error(block.where, `${id} cannot be at least ${min} and at most ${max}`);
    }
    for (const [cid, bound] of Object.entries(block.bonds || {})) {
      const ch = charactersById.get(cid);
      if (!ch) {
        error(block.where, `requireBonds references unknown character "${cid}"`);
        continue;
      }
      if (!ch.romanceable && !ch.bondConfig) {
        error(block.where, `requireBonds references "${cid}", who has neither romanceable nor bondConfig`);
        continue;
      }
      const bMin = ch.bondConfig?.min ?? 0;
      const bMax = ch.bondConfig?.max ?? 4;
      const { min, max } = typeof bound === "number" ? { min: bound, max: void 0 } : bound;
      if (min !== void 0 && min > bMax) error(block.where, `needs bond[${cid}] at ${min}, but it stops at ${bMax}`);
      if (max !== void 0 && max < bMin) error(block.where, `needs bond[${cid}] at most ${max}, but it starts at ${bMin}`);
      if (min !== void 0 && max !== void 0 && min > max) error(block.where, `bond[${cid}] cannot be at least ${min} and at most ${max}`);
    }
    const canBeSet = (key, value) => {
      const first = flagSources.get(key)?.get(value);
      return first !== void 0 && (block.earlierOnly ? first < block.chapterNumber : first <= block.chapterNumber);
    };
    const explain = (key, value) => {
      const values = flagSources.get(key);
      if (!values) return `the flag "${key}" is never set anywhere`;
      if (!values.has(value)) return `the flag "${key}" is never set to ${JSON.stringify(value)}, only to ${[...values.keys()].map((v) => JSON.stringify(v)).join(" / ")}`;
      return `the flag "${key}" is only set to ${JSON.stringify(value)} later, in chapter ${values.get(value)}`;
    };
    for (const [key, value] of Object.entries(block.wantFlags || {})) {
      if (block.avoidFlags?.[key] === value) error(block.where, `both requires and forbids ${key} = ${JSON.stringify(value)}`);
      if (!canBeSet(key, value)) error(block.where, `can never be true: ${explain(key, value)}`);
    }
    for (const [key, value] of Object.entries(block.avoidFlags || {})) {
      if (!canBeSet(key, value)) warn(block.where, `forbids something that cannot happen yet: ${explain(key, value)}`);
    }
    if (block.flagCount) {
      const { keys, min, max } = block.flagCount;
      const usable = keys.filter((k) => canBeSet(k, true));
      for (const k of keys.filter((key) => !usable.includes(key))) warn(block.where, `flagCount counts "${k}", but ${explain(k, true)}`);
      if (min !== void 0 && usable.length < min) error(block.where, `needs ${min} of [${keys.join(", ")}], but only ${usable.length} can be set to true by then`);
      if (min !== void 0 && max !== void 0 && min > max) error(block.where, `flagCount min ${min} is above max ${max}`);
      if (min === void 0 && max === void 0) warn(block.where, "flagCount has neither min nor max, so it does nothing");
    }
  }
  const checkEvent = (e, at, ch) => {
    const beatIds = new Set((ch?.beats || []).map((b) => b.id));
    for (const id of Object.keys(e.deltas || {})) if (!stats.has(id)) error(at, `changes the stat "${id}", which does not exist`);
    for (const [cid, delta] of Object.entries(e.bondDeltas || {})) {
      const target = charactersById.get(cid);
      if (!target) {
        error(at, `bondDeltas references unknown character "${cid}"`);
      } else if (!target.romanceable && !target.bondConfig) {
        error(at, `bondDeltas targets "${cid}", who has neither romanceable nor bondConfig`);
      } else if (delta > 0 && ch?.castCharacterIds?.length && !ch.castCharacterIds.includes(cid)) {
        error(at, `gives positive bondDeltas to "${cid}", who is not in this chapter's castCharacterIds (will always be blocked)`);
      }
    }
    if (e.lockRouteCharacterId) {
      const target = charactersById.get(e.lockRouteCharacterId);
      if (!target) error(at, `lockRouteCharacterId "${e.lockRouteCharacterId}" is not a character`);
      else if (!target.romanceable) error(at, `lockRouteCharacterId "${e.lockRouteCharacterId}" must have romanceable: true`);
      if (!e.setFlags || Object.keys(e.setFlags).length === 0) {
        warn(
          at,
          `sets lockRouteCharacterId "${e.lockRouteCharacterId}" without setFlags \u2014 add a route flag (e.g. route: "${e.lockRouteCharacterId}") so branching chapters' enterWhen can match this route`
        );
      }
    }
    if (e.unlockMemoryCardId) {
      const sec = secretsById.get(e.unlockMemoryCardId);
      if (!sec) error(at, `unlockMemoryCardId "${e.unlockMemoryCardId}" does not exist in secrets`);
      else if (!sec.memoryCard) error(at, `unlockMemoryCardId "${e.unlockMemoryCardId}" points to a secret without memoryCard`);
    }
    for (const [field, id] of [["completesBeatId", e.completesBeatId], ["requiresCompletedBeatId", e.requiresCompletedBeatId]]) {
      if (id && !beatIds.has(id)) error(at, `${field} "${id}" is not a beat of this chapter`);
    }
    if (e.completesBeatId && e.completesBeatId === e.requiresCompletedBeatId) error(at, "cannot both require and complete the same beat");
    if (e.deferredUntilChapter !== void 0) {
      if (!chapters.some((c) => c.number === e.deferredUntilChapter)) error(at, `deferredUntilChapter ${e.deferredUntilChapter} does not exist`);
      else if (ch && e.deferredUntilChapter <= ch.number) error(at, `deferredUntilChapter must be after chapter ${ch.number}`);
      if (!e.deltas) warn(at, "deferredUntilChapter does nothing without deltas");
    }
    if (e.clearDeferredSourceEvent) {
      const source = eventsById.get(e.clearDeferredSourceEvent);
      if (!source) error(at, `clearDeferredSourceEvent "${e.clearDeferredSourceEvent}" does not exist`);
      else if (source.deferredUntilChapter === void 0) error(at, `clearDeferredSourceEvent "${source.id}" has no deferred deltas to clear`);
    }
    if (e.triggersEndingId) {
      const ending2 = endings.get(e.triggersEndingId);
      if (!ending2) error(at, `triggersEndingId "${e.triggersEndingId}" does not exist`);
      else if (ending2.category === "bad") error(at, "bad endings must use triggersBadEndId, so the player is warned first");
      if (ch && !ch.isFinale) warn(at, "triggersEndingId in a chapter that is not the finale");
    }
    if (e.triggersBadEndId) {
      const ending2 = endings.get(e.triggersBadEndId);
      if (!ending2) error(at, `triggersBadEndId "${e.triggersBadEndId}" does not exist`);
      else if (ending2.category !== "bad") error(at, `ending "${ending2.id}" must have "category": "bad"`);
      if (!e.warningLine?.trim()) error(at, "a bad ending needs a warningLine: the player is always warned once before it happens");
      if (e.deltas || e.setFlags) warn(at, "deltas and setFlags are ignored on an event that leads to a bad ending");
    }
  };
  chapters.forEach((ch, i) => {
    const at = chapterName(ch, i);
    if (i === 0) {
      if (ch.number !== 1) error(at, "the first chapter must have number 1");
    } else {
      const prev = chapters[i - 1];
      if (ch.number < prev.number || ch.number > prev.number + 1) {
        error(at, `number must be ${prev.number} (branching sibling) or ${prev.number + 1}: chapters are played in order`);
      }
      if (ch.number === prev.number) {
        const earlierUnconditional = chapters.slice(0, i).find((earlier) => earlier.number === ch.number && !earlier.enterWhen);
        if (earlierUnconditional) {
          error(
            at,
            `preceding sibling chapter "${earlierUnconditional.title}" (number ${ch.number}) has no enterWhen, so this branch can never be entered`
          );
        }
      }
    }
    if (ch.isFinale && ch.number < maxChapterNumber) {
      error(at, `isFinale is only for chapters at the final chapter number (${maxChapterNumber})`);
    }
    if (ch.routeCharacterId && !characterIds.has(ch.routeCharacterId)) {
      error(at, `routeCharacterId "${ch.routeCharacterId}" is not a character`);
    }
    const min = ch.minTurnsInChapter ?? 4;
    const max = ch.maxTurnsInChapter ?? 12;
    if (min > max) error(at, `minTurnsInChapter (${min}) is above maxTurnsInChapter (${max})`);
    if (ch.targetTurns !== void 0 && (ch.targetTurns < min || ch.targetTurns > max)) warn(at, `targetTurns (${ch.targetTurns}) should be between ${min} and ${max}`);
    if (ch.keyChoiceTurnPush !== void 0 && ch.keyChoiceTurnPush >= max) warn(at, `keyChoiceTurnPush (${ch.keyChoiceTurnPush}) should be below maxTurnsInChapter (${max}), or the choice may come too late`);
    const beats = ch.beats || [];
    const events = ch.events || [];
    const keyEvents = events.filter((e) => e.isKeyChoice);
    if (beats.length === 0) warn(at, "has no beats, so the model will improvise the whole chapter");
    if (events.length === 0) warn(at, "has no events, so the model decides every stat change by itself");
    beats.forEach((b, j) => {
      const where = `${at} > beats > ${b.id}`;
      if (b.minChapterTurn !== void 0 && b.minChapterTurn > max) error(where, `opens on turn ${b.minChapterTurn}, but the chapter ends on turn ${max}`);
      const earlier = beats.slice(0, j).find((x) => b.minChapterTurn !== void 0 && (x.minChapterTurn ?? 1) > b.minChapterTurn && !excludesEachOther(x, b));
      if (earlier) warn(where, `waits for "${earlier.id}", which opens later (turn ${earlier.minChapterTurn}). List beats in the order they happen`);
      if (b.isKeyChoice && !keyEvents.some((e) => e.completesBeatId === b.id || e.requiresCompletedBeatId === b.id)) {
        error(where, 'is a key choice, but no event with "isKeyChoice": true completes it, so the player gets no options');
      }
      if (b.place && ch.allowedPlaces && !ch.allowedPlaces.includes(b.place)) error(where, `place "${b.place}" is not in this chapter's allowedPlaces`);
    });
    if (ch.allowedPlaces && !ch.allowedPlaces.includes(ch.defaultPlace)) error(at, `defaultPlace "${ch.defaultPlace}" is not in allowedPlaces`);
    ch.castCharacterIds?.forEach((id) => !characterIds.has(id) && error(at, `castCharacterIds has "${id}", which is not a character`));
    ch.initialPresentCharacterIds?.forEach((id) => {
      if (!characterIds.has(id)) {
        error(at, `initialPresentCharacterIds has "${id}", which is not a character`);
      } else if (ch.castCharacterIds?.length && !ch.castCharacterIds.includes(id)) {
        error(at, `initialPresentCharacterIds has "${id}", which is not in this chapter's castCharacterIds`);
      }
    });
    ch.derivedFlags?.forEach((d) => {
      if ((d.evaluateAtTurn ?? 1) > max) error(`${at} > derivedFlags > ${d.flagKey}`, `is decided on turn ${d.evaluateAtTurn}, but the chapter ends on turn ${max}`);
    });
    for (const id of [ch.keyCgTriggerBeatId, ...(ch.keyCgVariants || []).map((v) => v.triggerBeatId)]) {
      if (id && !beats.some((b) => b.id === id)) error(at, `the key picture waits for beat "${id}", which is not in this chapter`);
    }
    events.forEach((e) => checkEvent(e, `${at} > events > ${e.id}`, ch));
    for (const e of keyEvents) {
      const where = `${at} > events > ${e.id}`;
      if (!e.completesBeatId && !e.requiresCompletedBeatId) error(where, "is a key choice without completesBeatId or requiresCompletedBeatId, so its card can never appear");
      if (!e.choiceSuggestion?.text.trim()) error(where, "is a key choice without a choiceSuggestion, so the player has no card to pick");
      if (!e.exclusiveGroup) warn(where, "is a key choice without an exclusiveGroup, so the player could pick two options of the same choice");
      if (!e.requireEvidenceQuote) warn(where, 'add "requireEvidenceQuote": true, or the model may choose for the player');
      if (!e.triggersBadEndId && !e.triggersEndingId && !e.setFlags && !e.lockRouteCharacterId && !e.unlockMemoryCardId && !Object.values(e.deltas || {}).some(Boolean) && !Object.values(e.bondDeltas || {}).some(Boolean)) {
        error(where, "changes nothing: no deltas, no bondDeltas, no setFlags, no route lock, and no ending");
      }
    }
    if (ch.passiveFallback?.endingId) {
      const ending2 = endings.get(ch.passiveFallback.endingId);
      if (!ending2) error(`${at} > passiveFallback`, `endingId "${ch.passiveFallback.endingId}" does not exist`);
      else if (ending2.category === "bad") error(`${at} > passiveFallback`, "the fallback ending cannot be a bad ending");
    }
    if (ch.isFinale) {
      if (!events.some((e) => e.triggersEndingId)) error(at, "the finale needs key-choice events with triggersEndingId");
      if (!ch.passiveFallback?.endingId) error(at, "the finale needs passiveFallback.endingId, for players who never choose");
      for (const e of keyEvents) {
        if (!e.triggersEndingId && !e.triggersBadEndId && e.exclusiveGroup && events.some((x) => x.triggersEndingId && x.exclusiveGroup === e.exclusiveGroup)) {
          error(`${at} > events > ${e.id}`, "is a final choice that leads to no ending, so the story would never finish");
        }
      }
    } else if (keyEvents.length > 0 && !ch.passiveFallback && !ch.passiveFallbackByFlag?.length) {
      error(at, "has a key choice but no passiveFallback: say what happens when the player never decides");
    }
    if (!ch.isFinale && ((ch.minTurnsInChapter ?? 0) >= 7 || (ch.targetTurns ?? 0) >= 9)) {
      const beatCount = (ch.beats || []).length;
      const eventCount = (ch.events || []).length;
      if (beatCount < 4 || eventCount < 3) {
        warn(
          at,
          `long chapter (${ch.minTurnsInChapter ?? ch.targetTurns} turns) with only ${beatCount} beats and ${eventCount} events may feel stalled \u2014 consider 4\u20136 turns or adding an external interruption`
        );
      }
    }
  });
  config.globalEvents?.forEach((e) => {
    checkEvent(e, `globalEvents > ${e.id}`);
    if (e.isKeyChoice) error(`globalEvents > ${e.id}`, "key choices must belong to a chapter");
  });
  const finaleChapters = chapters.filter((c) => c.isFinale);
  const hasFinale = finaleChapters.length > 0;
  for (const e of config.endings) {
    const at = `endings > ${e.id}`;
    if (e.routeCharacterId && !characterIds.has(e.routeCharacterId)) {
      error(at, `routeCharacterId "${e.routeCharacterId}" is not a character`);
    }
    if (e.category === "bad") {
      if (!e.terminal) error(at, 'a bad ending needs "terminal": true, or the story continues after it');
      if (!allEvents.some((x) => x.triggersBadEndId === e.id)) error(at, "no event leads to it. Add an event with triggersBadEndId");
      continue;
    }
    if (chapters.length > 0) {
      if (hasFinale && !allEvents.some((x) => x.triggersEndingId === e.id) && !finaleChapters.some((fc) => fc.passiveFallback?.endingId === e.id)) {
        error(at, "no event leads to it. Add a final choice with triggersEndingId");
      }
      if ((e.trigger.minChapter ?? 1) > maxChapterNumber) error(at, `minChapter ${e.trigger.minChapter} does not exist`);
      else if (hasFinale && (e.trigger.minChapter ?? 1) < maxChapterNumber) warn(at, `set trigger.minChapter to ${maxChapterNumber}, or it may appear before the finale`);
    }
  }
  if (!config.endings.some((e) => e.category !== "bad")) error("endings", "needs at least one ending that is not a bad ending");
  const guardedSecretsPerChar = /* @__PURE__ */ new Map();
  for (const s of config.secrets || []) {
    const at = `secrets > ${s.id}`;
    for (const cid of s.knownBy || []) {
      if (!characterIds.has(cid)) {
        error(at, `knownBy references unknown character "${cid}"`);
      } else if (!s.memoryCard) {
        guardedSecretsPerChar.set(cid, (guardedSecretsPerChar.get(cid) || 0) + 1);
      }
    }
    if (s.revealWhen?.minChapter !== void 0 && maxChapterNumber > 0 && s.revealWhen.minChapter > maxChapterNumber) {
      error(at, `revealWhen.minChapter ${s.revealWhen.minChapter} does not exist`);
    }
    if (s.safeTruths && s.safeTruths.length > 0 && s.spoilerTerms && s.spoilerTerms.length > 0) {
      for (const [tIdx, truth] of s.safeTruths.entries()) {
        const leaked = findLeakedSpoilerTerms(truth, [s]);
        if (leaked.length > 0) {
          error(
            `${at} > safeTruths[${tIdx}]`,
            `safeTruth contains this secret's own forbidden spoiler term ("${leaked[0].term}") \u2014 rewrite it so it can be shared safely before reveal`
          );
        }
      }
    }
  }
  for (const [cid, count] of guardedSecretsPerChar.entries()) {
    if (count >= 4) {
      const charName = charactersById.get(cid)?.name || cid;
      warn(
        `characters > ${cid}`,
        `${charName} guards ${count} secrets; too many guarded secrets can make them feel constantly evasive \u2014 consider keeping 1\u20132 core secrets and trading answers on the rest`
      );
    }
  }
  for (const c of config.characters) {
    if (c.revealNameWhen?.minChapter !== void 0 && maxChapterNumber > 0 && c.revealNameWhen.minChapter > maxChapterNumber) {
      error(`characters > ${c.id} > revealNameWhen`, `minChapter ${c.revealNameWhen.minChapter} does not exist`);
    }
  }
  const earliestRevealChapter = (cond) => {
    if (!cond) return Infinity;
    let earliest = cond.minChapter ?? 1;
    for (const [k, v] of Object.entries(cond.whenFlags || {})) {
      const firstChapterNum = flagSources.get(k)?.get(v);
      if (firstChapterNum === void 0) return Infinity;
      earliest = Math.max(earliest, firstChapterNum);
    }
    if (cond.flagCount && (cond.flagCount.min ?? 0) > 0) {
      const firstChapters = cond.flagCount.keys.map((k) => flagSources.get(k)?.get(true)).filter((x) => x !== void 0).sort((a, b) => a - b);
      if (firstChapters.length < (cond.flagCount.min ?? 0)) return Infinity;
      earliest = Math.max(earliest, firstChapters[(cond.flagCount.min ?? 1) - 1]);
    }
    return earliest;
  };
  const isUnrevealedAtOpening = (cond) => {
    if (!cond) return true;
    if ((cond.minChapter ?? 1) > 1) return true;
    if (Object.keys(cond.whenFlags || {}).length > 0) return true;
    if ((cond.flagCount?.min ?? 0) > 0) return true;
    return false;
  };
  const isUnrevealedAtChapterStart = (cond, chapterNumber, assumedFlags) => {
    if (!cond) return true;
    if ((cond.minChapter ?? 1) > chapterNumber) return true;
    for (const [k, v] of Object.entries(cond.whenFlags || {})) {
      if (assumedFlags && assumedFlags[k] === v) continue;
      const firstChapterNum = flagSources.get(k)?.get(v);
      if (firstChapterNum === void 0 || firstChapterNum >= chapterNumber) return true;
    }
    if (cond.flagCount && (cond.flagCount.min ?? 0) > 0) {
      const earlierTrue = cond.flagCount.keys.filter((k) => {
        if (assumedFlags && assumedFlags[k] === true) return true;
        const firstChapterNum = flagSources.get(k)?.get(true);
        return firstChapterNum !== void 0 && firstChapterNum < chapterNumber;
      }).length;
      if (earlierTrue < (cond.flagCount.min ?? 0)) return true;
    }
    return false;
  };
  const checkTextForPreRevealLeaks = (where, text2, unrevealedChars, unrevealedSecs) => {
    if (!text2?.trim()) return;
    for (const u of unrevealedChars) {
      if (maskUnrevealedNamesInText(text2, [u]) !== text2) {
        error(
          where,
          `leaks unrevealed true name "${u.trueName}" before revealNameWhen is met (use "${u.alias}" instead)`
        );
      }
    }
    for (const hit of findLeakedSpoilerTerms(text2, unrevealedSecs)) {
      error(
        where,
        `leaks unrevealed spoilerTerm "${hit.term}" from secret "${hit.secretId}" before revealWhen is met`
      );
    }
  };
  const maskedChars = config.characters.filter((c) => Boolean(c.hiddenNameAlias?.trim())).map((c) => ({
    characterId: c.id,
    trueName: c.name.trim(),
    alias: c.hiddenNameAlias.trim(),
    revealNameWhen: c.revealNameWhen
  }));
  const allSecrets = config.secrets || [];
  if (maskedChars.length > 0 || allSecrets.some((s) => (s.spoilerTerms?.length || 0) > 0)) {
    const openingUnrevealedChars = maskedChars.filter((c) => isUnrevealedAtOpening(c.revealNameWhen));
    const openingUnrevealedSecs = allSecrets.filter((s) => isUnrevealedAtOpening(s.revealWhen));
    const allOpenings = config.openings && config.openings.length > 0 ? config.openings : [config.opening];
    allOpenings.forEach((op, idx) => {
      const prefix = config.openings && config.openings.length > 0 ? `openings[${idx}]` : "opening";
      checkTextForPreRevealLeaks(`${prefix} > narration`, op.narration, openingUnrevealedChars, openingUnrevealedSecs);
      (op.suggestions || []).forEach((s, j) => {
        checkTextForPreRevealLeaks(`${prefix} > suggestions[${j}]`, `${s.tone || ""} ${s.text}`, openingUnrevealedChars, openingUnrevealedSecs);
      });
    });
    chapters.forEach((ch, idx) => {
      const at = chapterName(ch, idx);
      const startUnrevealedChars = maskedChars.filter((c) => isUnrevealedAtChapterStart(c.revealNameWhen, ch.number));
      const startUnrevealedSecs = allSecrets.filter((s) => isUnrevealedAtChapterStart(s.revealWhen, ch.number));
      checkTextForPreRevealLeaks(`${at} > openingProse`, ch.openingProse, startUnrevealedChars, startUnrevealedSecs);
      (ch.openingSuggestions || []).forEach((s, j) => {
        checkTextForPreRevealLeaks(`${at} > openingSuggestions[${j}]`, `${s.tone || ""} ${s.text}`, startUnrevealedChars, startUnrevealedSecs);
      });
      (ch.openingProseByFlag || []).forEach((v, j) => {
        const branchChars = maskedChars.filter(
          (c) => isUnrevealedAtChapterStart(c.revealNameWhen, ch.number, v.whenFlags)
        );
        const branchSecs = allSecrets.filter(
          (s) => isUnrevealedAtChapterStart(s.revealWhen, ch.number, v.whenFlags)
        );
        checkTextForPreRevealLeaks(`${at} > openingProseByFlag[${j}]`, v.prose, branchChars, branchSecs);
      });
      const chapterUnrevealedChars = maskedChars.filter(
        (c) => earliestRevealChapter(c.revealNameWhen) > ch.number
      );
      const chapterUnrevealedSecs = allSecrets.filter(
        (s) => earliestRevealChapter(s.revealWhen) > ch.number
      );
      for (const b of ch.beats || []) {
        checkTextForPreRevealLeaks(`${at} > beats > ${b.id}`, b.summary, chapterUnrevealedChars, chapterUnrevealedSecs);
        checkTextForPreRevealLeaks(`${at} > beats > ${b.id} > requiredQuote`, b.requiredQuote, chapterUnrevealedChars, chapterUnrevealedSecs);
      }
      for (const ev of ch.events || []) {
        if (ev.choiceSuggestion) {
          checkTextForPreRevealLeaks(
            `${at} > events > ${ev.id} > choiceSuggestion`,
            `${ev.choiceSuggestion.tone || ""} ${ev.choiceSuggestion.text}`,
            chapterUnrevealedChars,
            chapterUnrevealedSecs
          );
        }
      }
    });
    for (const ch of config.characters) {
      checkTextForPreRevealLeaks(
        `characters > ${ch.id} > role`,
        ch.role,
        openingUnrevealedChars,
        openingUnrevealedSecs
      );
      checkTextForPreRevealLeaks(
        `characters > ${ch.id} > publicBio`,
        ch.publicBio,
        openingUnrevealedChars,
        openingUnrevealedSecs
      );
    }
    if (openingUnrevealedSecs.length > 0) {
      for (const ch of config.characters) {
        const unknowingSecrets = openingUnrevealedSecs.filter(
          (s) => !(s.knownBy || []).includes(ch.id)
        );
        for (const hit of findLeakedSpoilerTerms(ch.persona, unknowingSecrets)) {
          warn(
            `characters > ${ch.id} > persona`,
            `mentions spoilerTerm "${hit.term}" from unrevealed secret "${hit.secretId}", even though "${ch.id}" is not in knownBy`
          );
        }
      }
      (config.lorebook || []).forEach((entry, idx) => {
        for (const hit of findLeakedSpoilerTerms(entry.content, openingUnrevealedSecs)) {
          warn(
            `lorebook[${idx}]`,
            `mentions spoilerTerm "${hit.term}" from unrevealed secret "${hit.secretId}" (lorebook entries can trigger before the secret is revealed)`
          );
        }
      });
    }
  }
  return issues;
}
function excludesEachOther(a, b) {
  return Object.entries(a.whenFlags || {}).some(([k, v]) => b.whenFlags?.[k] !== void 0 && b.whenFlags[k] !== v);
}
function checkCraft(story) {
  const { config } = story;
  const issues = [];
  const warn = (where, message) => issues.push({ level: "warning", where, message });
  const chapters = config.chapters || [];
  if (!config.setting?.era?.trim()) warn("setting.era", "is empty. Say when and where the story happens, or the model has to guess");
  if (!config.audience) {
    warn("audience", 'is missing. Set config.audience ("for_her" | "for_him" | "all") so players can filter the shelf');
  }
  if (!config.playerRole?.label?.trim() || !config.playerRole?.pronouns) {
    warn("playerRole", "is missing. Set config.playerRole ({ label, pronouns }) so players know who they play as");
  } else if (config.playerRole.pronouns === "any") {
    const checkGenderNeutral = (where, text2) => {
      if (!text2) return;
      for (const hit of findAnyPronounGenderLeaks(text2)) {
        warn(
          where,
          `uses gendered player wording "${hit}" while playerRole.pronouns is "any". Rewrite neutrally or set fixed pronouns`
        );
      }
    };
    const allOpenings = config.openings?.length ? config.openings : [config.opening];
    for (const door of allOpenings) {
      checkGenderNeutral(`openings > ${door.id} > narration`, door.narration);
      door.suggestions.forEach(
        (s, j) => checkGenderNeutral(`openings > ${door.id} > suggestions[${j}]`, `${s.tone || ""} ${s.text}`)
      );
    }
    chapters.forEach((ch, idx) => {
      const at = chapterName(ch, idx);
      checkGenderNeutral(`${at} > openingProse`, ch.openingProse);
      (ch.openingProseByFlag || []).forEach(
        (v, j) => checkGenderNeutral(`${at} > openingProseByFlag[${j}]`, v.prose)
      );
      (ch.openingSuggestions || []).forEach(
        (s, j) => checkGenderNeutral(`${at} > openingSuggestions[${j}]`, `${s.tone || ""} ${s.text}`)
      );
      (ch.beats || []).forEach((b) => {
        checkGenderNeutral(`${at} > beats > ${b.id}`, b.summary);
        checkGenderNeutral(`${at} > beats > ${b.id} > requiredQuote`, b.requiredQuote);
      });
      (ch.events || []).forEach((ev) => {
        if (ev.choiceSuggestion) {
          checkGenderNeutral(
            `${at} > events > ${ev.id} > choiceSuggestion`,
            `${ev.choiceSuggestion.tone || ""} ${ev.choiceSuggestion.text}`
          );
        }
      });
      checkGenderNeutral(`${at} > chapterHook`, ch.chapterHook);
      checkGenderNeutral(`${at} > chapterHookProse`, ch.chapterHookProse);
      (ch.closingProseByFlag || []).forEach(
        (v, j) => checkGenderNeutral(`${at} > closingProseByFlag[${j}]`, v.prose)
      );
    });
    config.endings.forEach((e) => {
      checkGenderNeutral(`endings > ${e.id} > summary`, e.summary);
      checkGenderNeutral(`endings > ${e.id} > hint`, e.hint);
    });
  }
  if (config.reviews?.length || config.metrics) warn("config", "reviews and metrics come from real players. Remove them: they are ignored on submission");
  const lead = config.characters[0];
  if ([lead.coverR2Key, ...Object.values(lead.sprites)].includes(DEFAULT_LEAD_ART)) {
    warn(`characters > ${lead.id}`, "still uses the grey placeholder picture. Fine for a draft, but add a real portrait before you submit");
  }
  for (const c of config.characters) {
    if (c.coverR2Key.startsWith("/art/scenes/")) warn(`characters > ${c.id}`, "coverR2Key is a background, and it is shown as this character's face. Leave it empty to show their initial");
    if (isMultiRouteWorld(config) && c.romanceable && !characterHasSprites(c)) {
      warn(`characters > ${c.id}`, "is romanceable but has no stage sprites, so the stage cannot switch to them when they speak");
    }
  }
  const missing = (config.setting?.missingThings || []).map((t) => t.trim()).filter(Boolean);
  if (missing.length > 0) {
    const pattern = new RegExp(`\\b(${missing.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})s?\\b`, "i");
    const scan = (where, value) => {
      if (typeof value === "string") {
        const hit = value.match(pattern);
        if (hit) warn(where, `mentions "${hit[0]}", which setting.missingThings says does not exist here`);
      } else if (Array.isArray(value)) value.forEach((v, i) => scan(`${where}[${i}]`, v));
      else if (value && typeof value === "object") Object.entries(value).forEach(([k, v]) => scan(`${where}.${k}`, v));
    };
    scan("characters", config.characters);
    scan("opening", config.opening);
    scan("chapters", chapters);
    scan("endings", config.endings);
  }
  config.lorebook.forEach((entry, i) => {
    const at = `lorebook[${i}]${entry.title ? ` "${entry.title}"` : ""}`;
    if (entry.content.length > MAX_LORE_CHARS) issues.push({ level: "error", where: at, message: `is ${entry.content.length} characters long. Over ${MAX_LORE_CHARS} it is never used` });
    for (const key of entry.keys) {
      if (/^[a-z]{1,3}$/i.test(key.trim())) warn(at, `the key "${key}" is very short and will also match inside other words`);
    }
  });
  const doors = config.openings?.length ? config.openings : [config.opening];
  for (const door of doors) {
    if (door.suggestions.length !== 3) warn(`openings > ${door.id}`, `has ${door.suggestions.length} suggestions. Give the player exactly 3`);
    if (chapters[0] && door.place !== chapters[0].defaultPlace) warn(`openings > ${door.id}`, `starts in "${door.place}", but chapter 1 starts in "${chapters[0].defaultPlace}"`);
  }
  const readFlags = /* @__PURE__ */ new Set([
    ...conditionBlocks(config).flatMap((b) => [
      ...Object.keys(b.wantFlags || {}),
      ...Object.keys(b.avoidFlags || {}),
      ...b.flagCount?.keys || []
    ]),
    ...config.characters.flatMap(
      (c) => (c.bondConfig?.stages || []).flatMap((st) => [
        ...Object.keys(st.requireFlags || {}),
        ...st.requireAnyFlags || []
      ])
    )
  ]);
  const maxChapterNumberForCraft = chapters.reduce((m, c) => Math.max(m, c.number), 0);
  chapters.forEach((ch, i) => {
    const at = chapterName(ch, i);
    if (ch.number === 1 && (ch.openingProse || ch.openingSuggestions)) warn(at, "chapter 1 starts with the story opening. Its openingProse and openingSuggestions are never shown");
    if (ch.number > 1 && !ch.openingProse?.trim()) warn(at, "has no openingProse, so the chapter starts without a scene");
    if (ch.number > 1 && (ch.openingSuggestions?.length || 0) !== 3) warn(at, "give 3 openingSuggestions, so the player knows what they can do first");
    if (!ch.events?.some((e) => e.isKeyChoice)) warn(at, "has no key choice, so nothing the player does here changes the story");
    for (const b of (ch.beats || []).filter((x) => x.isKeyChoice)) {
      const groups = /* @__PURE__ */ new Map();
      for (const e of ch.events || []) {
        if (e.isKeyChoice && e.completesBeatId === b.id && e.exclusiveGroup) groups.set(e.exclusiveGroup, (groups.get(e.exclusiveGroup) || 0) + 1);
      }
      const limit = ch.isFinale ? MAX_FINALE_CARDS : MAX_CARDS;
      for (const [group, count] of groups) {
        if (count === 1) warn(`${at} > beats > ${b.id}`, `the choice "${group}" has only one option`);
        const always = (ch.events || []).filter((e) => e.exclusiveGroup === group && e.completesBeatId === b.id && !e.whenFlags && !e.forbidFlags && !e.requireStats && !e.requireBonds && !e.flagCount).length;
        if (always > limit) warn(`${at} > beats > ${b.id}`, `the choice "${group}" always has ${always} options, but only ${limit} cards are shown`);
      }
    }
    if (!ch.isFinale && ch.number < maxChapterNumberForCraft) {
      for (const e of (ch.events || []).filter((x) => x.isKeyChoice && x.setFlags)) {
        if (!Object.keys(e.setFlags).some((k) => readFlags.has(k))) {
          warn(`${at} > events > ${e.id}`, `sets ${Object.keys(e.setFlags).join(", ")}, but nothing later reacts to it. Add a conditionalNote or openingProseByFlag so the choice is remembered`);
        }
      }
    }
  });
  const usedCast = new Set(chapters.flatMap((c) => c.castCharacterIds || []));
  if (chapters.length > 0 && chapters.every((c) => c.castCharacterIds)) {
    config.characters.slice(1).forEach((c) => !usedCast.has(c.id) && warn(`characters > ${c.id}`, "is not in the castCharacterIds of any chapter, so this character never appears"));
  }
  return issues;
}
function keyChoicesOf(config, route) {
  const events = [...(config.chapters || []).flatMap((c) => c.events || []), ...config.globalEvents || []];
  const needed = new Set(
    [...config.endings.map((e) => e.trigger), ...events.filter((e) => e.isKeyChoice)].flatMap((c) => [
      ...Object.keys({ ..."requireFlags" in c ? c.requireFlags : void 0, ...c.whenFlags }),
      ...c.flagCount?.min ? c.flagCount.keys : []
    ])
  );
  const shown = new Set(
    events.filter((e) => e.isKeyChoice || e.triggersBadEndId || Object.keys(e.setFlags || {}).some((k) => needed.has(k))).map((e) => e.id)
  );
  return route.steps.filter((s) => shown.has(s.eventId)).map((s) => s.eventId).join(" > ") || "no choice made";
}
function checkPlaythroughs(config, x) {
  const issues = [];
  const chapters = config.chapters || [];
  if (chapters.length === 0) return issues;
  const error = (where, message) => issues.push({ level: "error", where, message });
  const warn = (where, message) => issues.push({ level: "warning", where, message });
  const closeness = config.stats.find((s) => s.role === "closeness") || config.stats[0];
  const isFinished = chapters.some((c) => c.isFinale);
  for (const e of config.endings) {
    if (x.endings.has(e.id)) continue;
    if (!isFinished && e.category !== "bad") continue;
    const near = x.closest.get(e.id);
    const best = near ? ` Closest playthrough: ${near.missing.join("; ") || "all conditions met, but never on the turn of the choice"}` : "";
    const verdict = x.complete ? "no player can reach" : `none of ${x.statesExplored} simulated turns led to`;
    error(`endings > ${e.id}`, `${verdict} "${e.title}".${best}`);
  }
  if (isFinished && isMultiRouteWorld(config) && config.endings.some((e) => Boolean(e.routeCharacterId))) {
    for (const rc of getRomanceableCharacters(config)) {
      const routeEndings = config.endings.filter((e) => e.routeCharacterId === rc.id && e.category !== "bad");
      if (routeEndings.length === 0) {
        error(`characters > ${rc.id}`, `is romanceable in a multi-route story with route endings, but has no ending with routeCharacterId "${rc.id}"`);
      }
    }
  }
  for (const w of x.wrongEndings.values()) {
    error(`events > ${w.eventId}`, `promises the ending "${w.wanted}" but can give ${w.got ? `"${w.got}"` : "no ending"}. Put the same conditions on the event and on the ending's trigger`);
  }
  let reportedFinaleStuck = false;
  chapters.forEach((ch, i) => {
    const info = x.chapters[i];
    if (info.finaleNeverEnds) {
      reportedFinaleStuck = true;
      error(chapterName(ch, i), `the story can get stuck without an ending (${Object.entries(info.finaleNeverEnds.stats).map(([k, v]) => `${k} ${v}`).join(", ")}). Give every player at least one final choice without conditions`);
    }
  });
  if (!reportedFinaleStuck && x.finaleNeverEnds) {
    error(chapterName(chapters[chapters.length - 1], chapters.length - 1), `the story can get stuck without an ending (${Object.entries(x.finaleNeverEnds.stats).map(([k, v]) => `${k} ${v}`).join(", ")}). Give every player at least one final choice without conditions`);
  }
  chapters.forEach((ch, i) => {
    const at = chapterName(ch, i);
    const info = x.chapters[i];
    if (!info.entered) {
      error(at, "no playthrough ever entered this chapter. Check its enterWhen conditions or earlier chapter transitions");
      return;
    }
    if (info.deadEndNoNextChapter) {
      error(at, `players can finish this chapter with no matching next chapter (${keyChoicesOf(config, info.deadEndNoNextChapter)}). Add a fallback sibling chapter without enterWhen or widen enterWhen conditions`);
    }
    const max = ch.maxTurnsInChapter ?? 12;
    if (info.earliestProperEnd === void 0) {
      error(at, `its required beats and choice do not fit in ${max} turns. Each beat takes one turn, plus one turn for the choice`);
    } else if (info.earliestProperEnd >= max) {
      warn(at, `even the fastest player needs all ${max} turns. Remove a beat, or raise maxTurnsInChapter`);
    }
    if (info.endsWithoutChoice) error(at, "immediateAdvanceOnTrigger ends the chapter before its beats are done, on routes where no choice is open yet");
    for (const u of info.unfinishedAfter) {
      warn(at, `after "${u.choices.join('" + "')}", these beats never happen before the turn limit: ${u.missingBeats.join(", ")}`);
    }
    for (const b of ch.beats || []) if (!x.stagedBeats.has(b.id)) warn(`${at} > beats > ${b.id}`, "was never reached in any playthrough");
    for (const e of ch.events || []) if (!x.availableEvents.has(e.id)) warn(`${at} > events > ${e.id}`, "was never available in any playthrough");
    const routeChar = ch.routeCharacterId ? config.characters.find((c) => c.id === ch.routeCharacterId) : void 0;
    const routeBondHighThreshold = routeChar ? Math.max(1, Math.ceil((routeChar.bondConfig?.max ?? 4) * 0.5)) : void 0;
    for (const s of info.singleOption) {
      const isClose = s.closeness >= closeness.min + (closeness.max - closeness.min) * 0.6 || routeBondHighThreshold !== void 0 && s.routeBond !== void 0 && s.routeBond >= routeBondHighThreshold;
      if (ch.isFinale && isClose) {
        warn(`${at} > events > ${s.eventId}`, `can be the only final option for a player with ${closeness.label} ${s.closeness} (${keyChoicesOf(config, s.route)}). Give close couples a second way to end`);
      } else if (!ch.isFinale && isLoneDecision(ch, s.eventId)) {
        warn(`${at} > events > ${s.eventId}`, "can be the only option on screen, so it is not really a choice");
      }
    }
  });
  return issues;
}
function isLoneDecision(ch, eventId) {
  const event2 = ch.events?.find((e) => e.id === eventId);
  return Boolean(event2?.exclusiveGroup && ch.events.some((e) => e.id !== eventId && e.isKeyChoice && e.exclusiveGroup === event2.exclusiveGroup));
}

// src/cli.ts
function hasRequiredArt(config) {
  const cover = (config.coverR2Key || config.characters?.[0]?.coverR2Key || "").trim();
  if (!cover || cover.includes("placeholder")) return false;
  let spriteCount = 0;
  for (const ch of config.characters || []) {
    for (const url of Object.values(ch.sprites || {})) {
      if (typeof url === "string" && url.trim() && !url.includes("placeholder")) {
        spriteCount += 1;
      }
    }
  }
  return spriteCount >= 3;
}
function main() {
  const arg = process.argv[2];
  if (!arg) {
    console.error("Usage: node checker/dist/cli.mjs <story.json | ->");
    process.exit(2);
  }
  let rawText;
  try {
    rawText = arg === "-" ? fs.readFileSync(0, "utf8") : fs.readFileSync(arg, "utf8");
  } catch (err) {
    console.log(
      JSON.stringify({
        ok: false,
        qualified_chapters: 0,
        total_chapters: 0,
        total_endings: 0,
        reachable_endings: 0,
        has_required_art: false,
        errors: [{ where: "file", message: err.message }],
        warnings: []
      })
    );
    process.exit(1);
  }
  let parsedJson;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (err) {
    console.log(
      JSON.stringify({
        ok: false,
        qualified_chapters: 0,
        total_chapters: 0,
        total_endings: 0,
        reachable_endings: 0,
        has_required_art: false,
        errors: [{ where: "json", message: err.message }],
        warnings: []
      })
    );
    process.exit(1);
  }
  const rawCandidate = parsedJson && typeof parsedJson === "object" && "story" in parsedJson && typeof parsedJson.story === "object" ? parsedJson.story : parsedJson;
  let candidate = rawCandidate;
  if (rawCandidate && typeof rawCandidate === "object" && !Array.isArray(rawCandidate) && "schemaVersion" in rawCandidate) {
    const rest = { ...rawCandidate };
    delete rest.schemaVersion;
    candidate = rest;
  }
  const validated = storyFileSchema.safeParse(candidate);
  if (!validated.success) {
    const errors2 = validated.error.issues.map((issue) => ({
      where: issue.path.join(".") || "root",
      message: issue.message
    }));
    console.log(
      JSON.stringify({
        ok: false,
        qualified_chapters: 0,
        total_chapters: 0,
        total_endings: 0,
        reachable_endings: 0,
        has_required_art: false,
        errors: errors2,
        warnings: []
      })
    );
    process.exit(0);
  }
  const story = validated.data;
  const report = checkStory(story);
  const errors = report.issues.filter((i) => i.level === "error").map((i) => ({ where: i.where, message: i.message }));
  const warnings = report.issues.filter((i) => i.level === "warning").map((i) => ({ where: i.where, message: i.message }));
  const chapters = story.config.chapters || [];
  const totalChapters = chapters.reduce((m, c) => Math.max(m, c.number), 0);
  const totalEndings = story.config.endings.length;
  const reachableEndings = report.exploration ? report.exploration.endings.size : 0;
  const ok = report.ok && errors.length === 0 && totalEndings > 0 && reachableEndings === totalEndings;
  const qualifiedChapters = ok ? totalChapters : 0;
  console.log(
    JSON.stringify({
      ok,
      qualified_chapters: qualifiedChapters,
      total_chapters: totalChapters,
      total_endings: totalEndings,
      reachable_endings: reachableEndings,
      has_required_art: hasRequiredArt(story.config),
      errors,
      warnings
    })
  );
}
main();
