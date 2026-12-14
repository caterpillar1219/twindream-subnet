import type {
  EndingStatBound,
  FlagCountCondition,
  SecretRevealCondition,
  WorldChapterConfig,
  WorldChapterEventRule,
  WorldConfig,
} from '@/db/schema';
import { DEFAULT_LEAD_ART } from '@/lib/art-library';
import { exploreStory, type StoryExploration, type StoryRoute } from '@/lib/story/explore-story';
import { findLeakedSpoilerTerms, maskUnrevealedNamesInText } from '@/lib/story/knowledge';
import { getRomanceableCharacters, isMultiRouteWorld } from '@/lib/story/multi-route';
import { findAnyPronounGenderLeaks } from '@/lib/story/player-role';
import { characterHasSprites } from '@/lib/story/state';
import { storyFileSchema, type StoryFile } from '@/lib/story/story-file';

/**
 * Checks a story file before it can be published. Works for any story: it only knows the format, never the content.
 * - error: the story is broken for some players, so it cannot be published;
 * - warning: it runs, but will probably play badly.
 */

export interface StoryIssue {
  level: 'error' | 'warning';
  /** Where in the file, e.g. `chapters[2] "The Gala" > events > ch3_flee`. */
  where: string;
  message: string;
}

export interface StoryCheckResult {
  ok: boolean;
  issues: StoryIssue[];
  /** Present once the file has a valid shape and all its references resolve. */
  exploration?: StoryExploration;
}

type Flags = Record<string, string | boolean>;
interface ConditionBlock {
  where: string;
  /** 1-based chapter number where this condition is evaluated. */
  chapterNumber: number;
  /** Text or gate evaluated before the chapter's own events can happen, so only strictly earlier chapter numbers can have set its flags. */
  earlierOnly?: boolean;
  wantFlags?: Flags;
  avoidFlags?: Flags;
  stats?: Record<string, number | EndingStatBound>;
  bonds?: Record<string, number | EndingStatBound>;
  flagCount?: FlagCountCondition;
}

/** Choice cards shown at once (see resolvePinnedKeyChoiceSuggestions). */
const MAX_CARDS = 3;
const MAX_FINALE_CARDS = 4;
/** What the runtime feeds the model per turn (see matchLorebookEntries). */
const MAX_LORE_CHARS = 3200;

const chapterName = (ch: WorldChapterConfig, i: number) => `chapters[${i}] "${ch.title}"`;

export function checkStory(input: unknown): StoryCheckResult {
  const parsed = storyFileSchema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue): StoryIssue => {
      const where = issue.path.reduce<string>(
        (acc, p) => (typeof p === 'number' ? `${acc}[${p}]` : acc ? `${acc}.${p}` : String(p)),
        ''
      );
      const message =
        issue.code === 'unrecognized_keys'
          ? `unknown field ${issue.keys.map((k) => `"${k}"`).join(', ')}. Check the spelling, or remove it: the engine would ignore it`
          : issue.message;
      return { level: 'error', where: where || 'file', message };
    });
    return { ok: false, issues };
  }

  const story = input as StoryFile;
  const issues = [...checkReferences(story.config), ...checkCraft(story)];
  // Playing a story with broken references would only produce confusing follow-up problems
  if (issues.some((i) => i.level === 'error')) return { ok: false, issues };

  const exploration = exploreStory(story.config);
  issues.push(...checkPlaythroughs(story.config, exploration));
  return { ok: !issues.some((i) => i.level === 'error'), issues, exploration };
}

function conditionBlocks(config: WorldConfig): ConditionBlock[] {
  const blocks: ConditionBlock[] = [];
  const add = (
    where: string,
    chapterNumber: number,
    c: {
      whenFlags?: Flags;
      requireFlags?: Flags;
      forbidFlags?: Flags;
      requireStats?: ConditionBlock['stats'];
      requireBonds?: ConditionBlock['bonds'];
      flagCount?: FlagCountCondition;
    },
    earlierOnly = false
  ) =>
    blocks.push({
      where,
      chapterNumber,
      earlierOnly,
      wantFlags: { ...c.whenFlags, ...c.requireFlags },
      avoidFlags: c.forbidFlags,
      stats: c.requireStats,
      bonds: c.requireBonds,
      flagCount: c.flagCount,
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

/** Flag values the story can set, with the earliest 1-based chapter number where each one can appear. */
function collectFlagSources(config: WorldConfig): Map<string, Map<string | boolean, number>> {
  const sources = new Map<string, Map<string | boolean, number>>();
  const add = (chapterNumber: number, flags?: Flags) => {
    for (const [key, value] of Object.entries(flags || {})) {
      const values = sources.get(key) || new Map<string | boolean, number>();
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
    // Hints only reach the model in chapters without an event table
    if (!ch.events?.length) ch.flagHints?.forEach((f) => add(ch.number, { [f.key]: true }));
  });
  config.globalEvents?.forEach((e) => add(1, e.setFlags));
  return sources;
}

/** Things the engine would silently ignore or never reach: wrong ids, impossible numbers, missing parts. */
function checkReferences(config: WorldConfig): StoryIssue[] {
  const issues: StoryIssue[] = [];
  const error = (where: string, message: string) => issues.push({ level: 'error', where, message });
  const warn = (where: string, message: string) => issues.push({ level: 'warning', where, message });

  const chapters = config.chapters || [];
  const maxChapterNumber = chapters.reduce((m, c) => Math.max(m, c.number), 0);
  const stats = new Map(config.stats.map((s) => [s.id, s]));
  const endings = new Map(config.endings.map((e) => [e.id, e]));
  const charactersById = new Map(config.characters.map((c) => [c.id, c]));
  const characterIds = new Set(charactersById.keys());
  const secretsById = new Map((config.secrets || []).map((s) => [s.id, s]));
  const allEvents = [...chapters.flatMap((c) => c.events || []), ...(config.globalEvents || [])];
  const eventsById = new Map(allEvents.map((e) => [e.id, e]));

  const unique = (where: string, ids: string[]) => {
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) error(where, `the id "${id}" is used more than once. Ids must be unique in the whole story`);
      seen.add(id);
    }
  };
  unique('characters', config.characters.map((c) => c.id));
  unique('stats', config.stats.map((s) => s.id));
  unique('endings', config.endings.map((e) => e.id));
  unique('openings', (config.openings || []).map((o) => o.id));
  unique('chapters', chapters.map((c) => c.id));
  // Finished beats and fired events are remembered across chapters
  unique('beats', chapters.flatMap((c) => (c.beats || []).map((b) => b.id)));
  unique('events', allEvents.map((e) => e.id));
  unique('secrets', (config.secrets || []).map((s) => s.id));

  for (const c of config.characters) {
    if (!c.age?.trim()) error(`characters > ${c.id}`, 'age is missing. Every character must be an adult, 18 or older');
    else if (/\d/.test(c.age) && parseInt(c.age.replace(/^\D+/, ''), 10) < 18) {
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
    const brackets = [...(s.brackets || [])].sort((a, b) => a.min - b.min);
    if (brackets.length === 0) warn(at, 'has no brackets, so the characters will not behave differently as it changes');
    brackets.forEach((b, i) => {
      const expected = i === 0 ? s.min : brackets[i - 1].max + 1;
      if (b.min > expected) error(at, `no bracket covers ${expected}-${b.min - 1}`);
      if (b.min < expected) error(at, `bracket "${b.label}" (${b.min}-${b.max}) ${i === 0 ? `starts below the minimum ${s.min}` : `overlaps "${brackets[i - 1].label}"`}`);
    });
    const top = brackets[brackets.length - 1];
    if (top && top.max !== s.max) error(at, `brackets must end at ${s.max}, but "${top.label}" ends at ${top.max}`);
  }
  if (!config.stats.some((s) => s.role === 'closeness')) {
    warn('stats', 'no stat has "role": "closeness". The first stat will be treated as how close the two are');
  }

  // Numbers, bonds, and flags in every condition
  const flagSources = collectFlagSources(config);

  // Validate per-character bondConfig ladders & stage flag gates
  for (const c of config.characters) {
    if (!c.bondConfig) continue;
    const at = `characters > ${c.id} > bondConfig`;
    const bMin = c.bondConfig.min ?? 0;
    const bMax = c.bondConfig.max ?? 4;
    const bInit = c.bondConfig.initial ?? 0;
    if (bMin >= bMax) error(at, `min (${bMin}) must be below max (${bMax})`);
    if (bInit < bMin || bInit > bMax) error(at, `initial (${bInit}) is outside ${bMin}-${bMax}`);
    if (c.bondConfig.maxPositiveStepPerTurn !== undefined && c.bondConfig.maxPositiveStepPerTurn < 1) {
      error(at, 'maxPositiveStepPerTurn must be at least 1');
    }
    const seenLevels = new Set<number>();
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
          return vals && [...vals.keys()].some((v) => v !== false && v !== '');
        });
        if (setAny.length === 0) {
          error(
            stageAt,
            `stage "${st.label}" requires any of [${st.requireAnyFlags.join(', ')}], but none of those flags are ever set`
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
      const { min, max } = typeof bound === 'number' ? { min: bound, max: undefined } : bound;
      if (min !== undefined && min > s.max) error(block.where, `needs ${id} at ${min}, but it stops at ${s.max}`);
      if (max !== undefined && max < s.min) error(block.where, `needs ${id} at most ${max}, but it starts at ${s.min}`);
      if (min !== undefined && max !== undefined && min > max) error(block.where, `${id} cannot be at least ${min} and at most ${max}`);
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
      const { min, max } = typeof bound === 'number' ? { min: bound, max: undefined } : bound;
      if (min !== undefined && min > bMax) error(block.where, `needs bond[${cid}] at ${min}, but it stops at ${bMax}`);
      if (max !== undefined && max < bMin) error(block.where, `needs bond[${cid}] at most ${max}, but it starts at ${bMin}`);
      if (min !== undefined && max !== undefined && min > max) error(block.where, `bond[${cid}] cannot be at least ${min} and at most ${max}`);
    }
    const canBeSet = (key: string, value: string | boolean) => {
      const first = flagSources.get(key)?.get(value);
      return first !== undefined && (block.earlierOnly ? first < block.chapterNumber : first <= block.chapterNumber);
    };
    const explain = (key: string, value: string | boolean) => {
      const values = flagSources.get(key);
      if (!values) return `the flag "${key}" is never set anywhere`;
      if (!values.has(value)) return `the flag "${key}" is never set to ${JSON.stringify(value)}, only to ${[...values.keys()].map((v) => JSON.stringify(v)).join(' / ')}`;
      return `the flag "${key}" is only set to ${JSON.stringify(value)} later, in chapter ${values.get(value)!}`;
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
      if (min !== undefined && usable.length < min) error(block.where, `needs ${min} of [${keys.join(', ')}], but only ${usable.length} can be set to true by then`);
      if (min !== undefined && max !== undefined && min > max) error(block.where, `flagCount min ${min} is above max ${max}`);
      if (min === undefined && max === undefined) warn(block.where, 'flagCount has neither min nor max, so it does nothing');
    }
  }

  const checkEvent = (e: WorldChapterEventRule, at: string, ch?: WorldChapterConfig) => {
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
          `sets lockRouteCharacterId "${e.lockRouteCharacterId}" without setFlags — add a route flag (e.g. route: "${e.lockRouteCharacterId}") so branching chapters' enterWhen can match this route`
        );
      }
    }
    if (e.unlockMemoryCardId) {
      const sec = secretsById.get(e.unlockMemoryCardId);
      if (!sec) error(at, `unlockMemoryCardId "${e.unlockMemoryCardId}" does not exist in secrets`);
      else if (!sec.memoryCard) error(at, `unlockMemoryCardId "${e.unlockMemoryCardId}" points to a secret without memoryCard`);
    }
    for (const [field, id] of [['completesBeatId', e.completesBeatId], ['requiresCompletedBeatId', e.requiresCompletedBeatId]] as const) {
      if (id && !beatIds.has(id)) error(at, `${field} "${id}" is not a beat of this chapter`);
    }
    if (e.completesBeatId && e.completesBeatId === e.requiresCompletedBeatId) error(at, 'cannot both require and complete the same beat');
    if (e.deferredUntilChapter !== undefined) {
      if (!chapters.some((c) => c.number === e.deferredUntilChapter)) error(at, `deferredUntilChapter ${e.deferredUntilChapter} does not exist`);
      else if (ch && e.deferredUntilChapter <= ch.number) error(at, `deferredUntilChapter must be after chapter ${ch.number}`);
      if (!e.deltas) warn(at, 'deferredUntilChapter does nothing without deltas');
    }
    if (e.clearDeferredSourceEvent) {
      const source = eventsById.get(e.clearDeferredSourceEvent);
      if (!source) error(at, `clearDeferredSourceEvent "${e.clearDeferredSourceEvent}" does not exist`);
      else if (source.deferredUntilChapter === undefined) error(at, `clearDeferredSourceEvent "${source.id}" has no deferred deltas to clear`);
    }
    if (e.triggersEndingId) {
      const ending = endings.get(e.triggersEndingId);
      if (!ending) error(at, `triggersEndingId "${e.triggersEndingId}" does not exist`);
      else if (ending.category === 'bad') error(at, 'bad endings must use triggersBadEndId, so the player is warned first');
      if (ch && !ch.isFinale) warn(at, 'triggersEndingId in a chapter that is not the finale');
    }
    if (e.triggersBadEndId) {
      const ending = endings.get(e.triggersBadEndId);
      if (!ending) error(at, `triggersBadEndId "${e.triggersBadEndId}" does not exist`);
      else if (ending.category !== 'bad') error(at, `ending "${ending.id}" must have "category": "bad"`);
      if (!e.warningLine?.trim()) error(at, 'a bad ending needs a warningLine: the player is always warned once before it happens');
      if (e.deltas || e.setFlags) warn(at, 'deltas and setFlags are ignored on an event that leads to a bad ending');
    }
  };

  chapters.forEach((ch, i) => {
    const at = chapterName(ch, i);
    if (i === 0) {
      if (ch.number !== 1) error(at, 'the first chapter must have number 1');
    } else {
      const prev = chapters[i - 1];
      if (ch.number < prev.number || ch.number > prev.number + 1) {
        error(at, `number must be ${prev.number} (branching sibling) or ${prev.number + 1}: chapters are played in order`);
      }
      if (ch.number === prev.number) {
        const earlierUnconditional = chapters
          .slice(0, i)
          .find((earlier) => earlier.number === ch.number && !earlier.enterWhen);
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
    if (ch.targetTurns !== undefined && (ch.targetTurns < min || ch.targetTurns > max)) warn(at, `targetTurns (${ch.targetTurns}) should be between ${min} and ${max}`);
    if (ch.keyChoiceTurnPush !== undefined && ch.keyChoiceTurnPush >= max) warn(at, `keyChoiceTurnPush (${ch.keyChoiceTurnPush}) should be below maxTurnsInChapter (${max}), or the choice may come too late`);

    const beats = ch.beats || [];
    const events = ch.events || [];
    const keyEvents = events.filter((e) => e.isKeyChoice);
    if (beats.length === 0) warn(at, 'has no beats, so the model will improvise the whole chapter');
    if (events.length === 0) warn(at, 'has no events, so the model decides every stat change by itself');

    beats.forEach((b, j) => {
      const where = `${at} > beats > ${b.id}`;
      if (b.minChapterTurn !== undefined && b.minChapterTurn > max) error(where, `opens on turn ${b.minChapterTurn}, but the chapter ends on turn ${max}`);
      const earlier = beats.slice(0, j).find((x) => b.minChapterTurn !== undefined && (x.minChapterTurn ?? 1) > b.minChapterTurn && !excludesEachOther(x, b));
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
      if (!e.completesBeatId && !e.requiresCompletedBeatId) error(where, 'is a key choice without completesBeatId or requiresCompletedBeatId, so its card can never appear');
      if (!e.choiceSuggestion?.text.trim()) error(where, 'is a key choice without a choiceSuggestion, so the player has no card to pick');
      if (!e.exclusiveGroup) warn(where, 'is a key choice without an exclusiveGroup, so the player could pick two options of the same choice');
      if (!e.requireEvidenceQuote) warn(where, 'add "requireEvidenceQuote": true, or the model may choose for the player');
      if (
        !e.triggersBadEndId &&
        !e.triggersEndingId &&
        !e.setFlags &&
        !e.lockRouteCharacterId &&
        !e.unlockMemoryCardId &&
        !Object.values(e.deltas || {}).some(Boolean) &&
        !Object.values(e.bondDeltas || {}).some(Boolean)
      ) {
        error(where, 'changes nothing: no deltas, no bondDeltas, no setFlags, no route lock, and no ending');
      }
    }

    if (ch.passiveFallback?.endingId) {
      const ending = endings.get(ch.passiveFallback.endingId);
      if (!ending) error(`${at} > passiveFallback`, `endingId "${ch.passiveFallback.endingId}" does not exist`);
      else if (ending.category === 'bad') error(`${at} > passiveFallback`, 'the fallback ending cannot be a bad ending');
    }
    if (ch.isFinale) {
      if (!events.some((e) => e.triggersEndingId)) error(at, 'the finale needs key-choice events with triggersEndingId');
      if (!ch.passiveFallback?.endingId) error(at, 'the finale needs passiveFallback.endingId, for players who never choose');
      for (const e of keyEvents) {
        if (!e.triggersEndingId && !e.triggersBadEndId && e.exclusiveGroup && events.some((x) => x.triggersEndingId && x.exclusiveGroup === e.exclusiveGroup)) {
          error(`${at} > events > ${e.id}`, 'is a final choice that leads to no ending, so the story would never finish');
        }
      }
    } else if (keyEvents.length > 0 && !ch.passiveFallback && !ch.passiveFallbackByFlag?.length) {
      error(at, 'has a key choice but no passiveFallback: say what happens when the player never decides');
    }
    if (!ch.isFinale && ((ch.minTurnsInChapter ?? 0) >= 7 || (ch.targetTurns ?? 0) >= 9)) {
      const beatCount = (ch.beats || []).length;
      const eventCount = (ch.events || []).length;
      if (beatCount < 4 || eventCount < 3) {
        warn(
          at,
          `long chapter (${ch.minTurnsInChapter ?? ch.targetTurns} turns) with only ${beatCount} beats and ${eventCount} events may feel stalled — consider 4–6 turns or adding an external interruption`
        );
      }
    }
  });

  config.globalEvents?.forEach((e) => {
    checkEvent(e, `globalEvents > ${e.id}`);
    if (e.isKeyChoice) error(`globalEvents > ${e.id}`, 'key choices must belong to a chapter');
  });

  // Endings
  const finaleChapters = chapters.filter((c) => c.isFinale);
  const hasFinale = finaleChapters.length > 0;
  for (const e of config.endings) {
    const at = `endings > ${e.id}`;
    if (e.routeCharacterId && !characterIds.has(e.routeCharacterId)) {
      error(at, `routeCharacterId "${e.routeCharacterId}" is not a character`);
    }
    if (e.category === 'bad') {
      if (!e.terminal) error(at, 'a bad ending needs "terminal": true, or the story continues after it');
      if (!allEvents.some((x) => x.triggersBadEndId === e.id)) error(at, 'no event leads to it. Add an event with triggersBadEndId');
      continue;
    }
    if (chapters.length > 0) {
      if (
        hasFinale &&
        !allEvents.some((x) => x.triggersEndingId === e.id) &&
        !finaleChapters.some((fc) => fc.passiveFallback?.endingId === e.id)
      ) {
        error(at, 'no event leads to it. Add a final choice with triggersEndingId');
      }
      if ((e.trigger.minChapter ?? 1) > maxChapterNumber) error(at, `minChapter ${e.trigger.minChapter} does not exist`);
      else if (hasFinale && (e.trigger.minChapter ?? 1) < maxChapterNumber) warn(at, `set trigger.minChapter to ${maxChapterNumber}, or it may appear before the finale`);
    }
  }
  if (!config.endings.some((e) => e.category !== 'bad')) error('endings', 'needs at least one ending that is not a bad ending');

  // Structured character knowledge boundaries (`secrets` + `hiddenNameAlias` / `revealNameWhen`)
  const guardedSecretsPerChar = new Map<string, number>();
  for (const s of config.secrets || []) {
    const at = `secrets > ${s.id}`;
    for (const cid of s.knownBy || []) {
      if (!characterIds.has(cid)) {
        error(at, `knownBy references unknown character "${cid}"`);
      } else if (!s.memoryCard) {
        guardedSecretsPerChar.set(cid, (guardedSecretsPerChar.get(cid) || 0) + 1);
      }
    }
    if (s.revealWhen?.minChapter !== undefined && maxChapterNumber > 0 && s.revealWhen.minChapter > maxChapterNumber) {
      error(at, `revealWhen.minChapter ${s.revealWhen.minChapter} does not exist`);
    }
    if (s.safeTruths && s.safeTruths.length > 0 && s.spoilerTerms && s.spoilerTerms.length > 0) {
      for (const [tIdx, truth] of s.safeTruths.entries()) {
        const leaked = findLeakedSpoilerTerms(truth, [s]);
        if (leaked.length > 0) {
          error(
            `${at} > safeTruths[${tIdx}]`,
            `safeTruth contains this secret's own forbidden spoiler term ("${leaked[0].term}") — rewrite it so it can be shared safely before reveal`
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
        `${charName} guards ${count} secrets; too many guarded secrets can make them feel constantly evasive — consider keeping 1–2 core secrets and trading answers on the rest`
      );
    }
  }
  for (const c of config.characters) {
    if (c.revealNameWhen?.minChapter !== undefined && maxChapterNumber > 0 && c.revealNameWhen.minChapter > maxChapterNumber) {
      error(`characters > ${c.id} > revealNameWhen`, `minChapter ${c.revealNameWhen.minChapter} does not exist`);
    }
  }

  // Static pre-reveal spoiler check across author-written text (opening, chapter openings, beats, choiceSuggestions)
  const earliestRevealChapter = (cond: SecretRevealCondition | undefined): number => {
    if (!cond) return Infinity;
    let earliest = cond.minChapter ?? 1;
    for (const [k, v] of Object.entries(cond.whenFlags || {})) {
      const firstChapterNum = flagSources.get(k)?.get(v);
      if (firstChapterNum === undefined) return Infinity;
      earliest = Math.max(earliest, firstChapterNum);
    }
    if (cond.flagCount && (cond.flagCount.min ?? 0) > 0) {
      const firstChapters = cond.flagCount.keys
        .map((k) => flagSources.get(k)?.get(true))
        .filter((x): x is number => x !== undefined)
        .sort((a, b) => a - b);
      if (firstChapters.length < (cond.flagCount.min ?? 0)) return Infinity;
      earliest = Math.max(earliest, firstChapters[(cond.flagCount.min ?? 1) - 1]);
    }
    return earliest;
  };

  const isUnrevealedAtOpening = (cond: SecretRevealCondition | undefined): boolean => {
    if (!cond) return true;
    if ((cond.minChapter ?? 1) > 1) return true;
    if (Object.keys(cond.whenFlags || {}).length > 0) return true;
    if ((cond.flagCount?.min ?? 0) > 0) return true;
    return false;
  };

  const isUnrevealedAtChapterStart = (
    cond: SecretRevealCondition | undefined,
    chapterNumber: number,
    assumedFlags?: Flags
  ): boolean => {
    if (!cond) return true;
    if ((cond.minChapter ?? 1) > chapterNumber) return true;
    for (const [k, v] of Object.entries(cond.whenFlags || {})) {
      if (assumedFlags && assumedFlags[k] === v) continue;
      const firstChapterNum = flagSources.get(k)?.get(v);
      // Flag can only be set in THIS chapter or later -> not yet revealed at chapter opening!
      if (firstChapterNum === undefined || firstChapterNum >= chapterNumber) return true;
    }
    if (cond.flagCount && (cond.flagCount.min ?? 0) > 0) {
      const earlierTrue = cond.flagCount.keys.filter((k) => {
        if (assumedFlags && assumedFlags[k] === true) return true;
        const firstChapterNum = flagSources.get(k)?.get(true);
        return firstChapterNum !== undefined && firstChapterNum < chapterNumber;
      }).length;
      if (earlierTrue < (cond.flagCount.min ?? 0)) return true;
    }
    return false;
  };

  const checkTextForPreRevealLeaks = (
    where: string,
    text: string | undefined,
    unrevealedChars: Array<{ characterId: string; trueName: string; alias: string }>,
    unrevealedSecs: NonNullable<WorldConfig['secrets']>
  ) => {
    if (!text?.trim()) return;
    for (const u of unrevealedChars) {
      if (maskUnrevealedNamesInText(text, [u]) !== text) {
        error(
          where,
          `leaks unrevealed true name "${u.trueName}" before revealNameWhen is met (use "${u.alias}" instead)`
        );
      }
    }
    for (const hit of findLeakedSpoilerTerms(text, unrevealedSecs)) {
      error(
        where,
        `leaks unrevealed spoilerTerm "${hit.term}" from secret "${hit.secretId}" before revealWhen is met`
      );
    }
  };

  const maskedChars = config.characters
    .filter((c) => Boolean(c.hiddenNameAlias?.trim()))
    .map((c) => ({
      characterId: c.id,
      trueName: c.name.trim(),
      alias: c.hiddenNameAlias!.trim(),
      revealNameWhen: c.revealNameWhen,
    }));
  const allSecrets = config.secrets || [];

  if (maskedChars.length > 0 || allSecrets.some((s) => (s.spoilerTerms?.length || 0) > 0)) {
    // 1. Opening / Openings (before Turn 1)
    const openingUnrevealedChars = maskedChars.filter((c) => isUnrevealedAtOpening(c.revealNameWhen));
    const openingUnrevealedSecs = allSecrets.filter((s) => isUnrevealedAtOpening(s.revealWhen));
    const allOpenings = config.openings && config.openings.length > 0 ? config.openings : [config.opening];
    allOpenings.forEach((op, idx) => {
      const prefix = config.openings && config.openings.length > 0 ? `openings[${idx}]` : 'opening';
      checkTextForPreRevealLeaks(`${prefix} > narration`, op.narration, openingUnrevealedChars, openingUnrevealedSecs);
      (op.suggestions || []).forEach((s, j) => {
        checkTextForPreRevealLeaks(`${prefix} > suggestions[${j}]`, `${s.tone || ''} ${s.text}`, openingUnrevealedChars, openingUnrevealedSecs);
      });
    });

    // 2. Chapters (chapter opening prose/suggestions + beats + choiceSuggestions)
    chapters.forEach((ch, idx) => {
      const at = chapterName(ch, idx);
      const startUnrevealedChars = maskedChars.filter((c) => isUnrevealedAtChapterStart(c.revealNameWhen, ch.number));
      const startUnrevealedSecs = allSecrets.filter((s) => isUnrevealedAtChapterStart(s.revealWhen, ch.number));

      checkTextForPreRevealLeaks(`${at} > openingProse`, ch.openingProse, startUnrevealedChars, startUnrevealedSecs);
      (ch.openingSuggestions || []).forEach((s, j) => {
        checkTextForPreRevealLeaks(`${at} > openingSuggestions[${j}]`, `${s.tone || ''} ${s.text}`, startUnrevealedChars, startUnrevealedSecs);
      });
      (ch.openingProseByFlag || []).forEach((v, j) => {
        const branchChars = maskedChars.filter((c) =>
          isUnrevealedAtChapterStart(c.revealNameWhen, ch.number, v.whenFlags)
        );
        const branchSecs = allSecrets.filter((s) =>
          isUnrevealedAtChapterStart(s.revealWhen, ch.number, v.whenFlags)
        );
        checkTextForPreRevealLeaks(`${at} > openingProseByFlag[${j}]`, v.prose, branchChars, branchSecs);
      });

      // Throughout the entire chapter (beats & choiceSuggestions): flag secrets/names that CANNOT be revealed until a LATER chapter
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
            `${ev.choiceSuggestion.tone || ''} ${ev.choiceSuggestion.text}`,
            chapterUnrevealedChars,
            chapterUnrevealedSecs
          );
        }
      }
    });

    // 3. Check character public role/publicBio and warn if unrevealed secret spoilerTerms appear inside an unknowing character's persona or a global lorebook entry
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

/** Two beats on different branches never wait for each other. */
function excludesEachOther(a: { whenFlags?: Flags }, b: { whenFlags?: Flags }): boolean {
  return Object.entries(a.whenFlags || {}).some(([k, v]) => b.whenFlags?.[k] !== undefined && b.whenFlags[k] !== v);
}

/** Things that run but usually play badly. */
function checkCraft(story: StoryFile): StoryIssue[] {
  const { config } = story;
  const issues: StoryIssue[] = [];
  const warn = (where: string, message: string) => issues.push({ level: 'warning', where, message });
  const chapters = config.chapters || [];

  if (!config.setting?.era?.trim()) warn('setting.era', 'is empty. Say when and where the story happens, or the model has to guess');
  if (!config.audience) {
    warn('audience', 'is missing. Set config.audience ("for_her" | "for_him" | "all") so players can filter the shelf');
  }
  if (!config.playerRole?.label?.trim() || !config.playerRole?.pronouns) {
    warn('playerRole', 'is missing. Set config.playerRole ({ label, pronouns }) so players know who they play as');
  } else if (config.playerRole.pronouns === 'any') {
    const checkGenderNeutral = (where: string, text?: string) => {
      if (!text) return;
      for (const hit of findAnyPronounGenderLeaks(text)) {
        warn(
          where,
          `uses gendered player wording "${hit}" while playerRole.pronouns is "any". Rewrite neutrally or set fixed pronouns`
        );
      }
    };
    const allOpenings = config.openings?.length ? config.openings : [config.opening];
    for (const door of allOpenings) {
      checkGenderNeutral(`openings > ${door.id} > narration`, door.narration);
      door.suggestions.forEach((s, j) =>
        checkGenderNeutral(`openings > ${door.id} > suggestions[${j}]`, `${s.tone || ''} ${s.text}`)
      );
    }
    chapters.forEach((ch, idx) => {
      const at = chapterName(ch, idx);
      checkGenderNeutral(`${at} > openingProse`, ch.openingProse);
      (ch.openingProseByFlag || []).forEach((v, j) =>
        checkGenderNeutral(`${at} > openingProseByFlag[${j}]`, v.prose)
      );
      (ch.openingSuggestions || []).forEach((s, j) =>
        checkGenderNeutral(`${at} > openingSuggestions[${j}]`, `${s.tone || ''} ${s.text}`)
      );
      (ch.beats || []).forEach((b) => {
        checkGenderNeutral(`${at} > beats > ${b.id}`, b.summary);
        checkGenderNeutral(`${at} > beats > ${b.id} > requiredQuote`, b.requiredQuote);
      });
      (ch.events || []).forEach((ev) => {
        if (ev.choiceSuggestion) {
          checkGenderNeutral(
            `${at} > events > ${ev.id} > choiceSuggestion`,
            `${ev.choiceSuggestion.tone || ''} ${ev.choiceSuggestion.text}`
          );
        }
      });
      checkGenderNeutral(`${at} > chapterHook`, ch.chapterHook);
      checkGenderNeutral(`${at} > chapterHookProse`, ch.chapterHookProse);
      (ch.closingProseByFlag || []).forEach((v, j) =>
        checkGenderNeutral(`${at} > closingProseByFlag[${j}]`, v.prose)
      );
    });
    config.endings.forEach((e) => {
      checkGenderNeutral(`endings > ${e.id} > summary`, e.summary);
      checkGenderNeutral(`endings > ${e.id} > hint`, e.hint);
    });
  }
  if (config.reviews?.length || config.metrics) warn('config', 'reviews and metrics come from real players. Remove them: they are ignored on submission');

  const lead = config.characters[0];
  if ([lead.coverR2Key, ...Object.values(lead.sprites)].includes(DEFAULT_LEAD_ART)) {
    warn(`characters > ${lead.id}`, 'still uses the grey placeholder picture. Fine for a draft, but add a real portrait before you submit');
  }
  for (const c of config.characters) {
    if (c.coverR2Key.startsWith('/art/scenes/')) warn(`characters > ${c.id}`, 'coverR2Key is a background, and it is shown as this character\'s face. Leave it empty to show their initial');
    if (isMultiRouteWorld(config) && c.romanceable && !characterHasSprites(c)) {
      warn(`characters > ${c.id}`, 'is romanceable but has no stage sprites, so the stage cannot switch to them when they speak');
    }
  }

  // Objects the author ruled out, used by the story itself
  const missing = (config.setting?.missingThings || []).map((t) => t.trim()).filter(Boolean);
  if (missing.length > 0) {
    const pattern = new RegExp(`\\b(${missing.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})s?\\b`, 'i');
    const scan = (where: string, value: unknown): void => {
      if (typeof value === 'string') {
        const hit = value.match(pattern);
        if (hit) warn(where, `mentions "${hit[0]}", which setting.missingThings says does not exist here`);
      } else if (Array.isArray(value)) value.forEach((v, i) => scan(`${where}[${i}]`, v));
      else if (value && typeof value === 'object') Object.entries(value).forEach(([k, v]) => scan(`${where}.${k}`, v));
    };
    scan('characters', config.characters);
    scan('opening', config.opening);
    scan('chapters', chapters);
    scan('endings', config.endings);
  }

  config.lorebook.forEach((entry, i) => {
    const at = `lorebook[${i}]${entry.title ? ` "${entry.title}"` : ''}`;
    if (entry.content.length > MAX_LORE_CHARS) issues.push({ level: 'error', where: at, message: `is ${entry.content.length} characters long. Over ${MAX_LORE_CHARS} it is never used` });
    for (const key of entry.keys) {
      if (/^[a-z]{1,3}$/i.test(key.trim())) warn(at, `the key "${key}" is very short and will also match inside other words`);
    }
  });

  const doors = config.openings?.length ? config.openings : [config.opening];
  for (const door of doors) {
    if (door.suggestions.length !== 3) warn(`openings > ${door.id}`, `has ${door.suggestions.length} suggestions. Give the player exactly 3`);
    if (chapters[0] && door.place !== chapters[0].defaultPlace) warn(`openings > ${door.id}`, `starts in "${door.place}", but chapter 1 starts in "${chapters[0].defaultPlace}"`);
  }

  // Flags that some later rule, bond stage gate, or text reacts to
  const readFlags = new Set([
    ...conditionBlocks(config).flatMap((b) => [
      ...Object.keys(b.wantFlags || {}),
      ...Object.keys(b.avoidFlags || {}),
      ...(b.flagCount?.keys || []),
    ]),
    ...config.characters.flatMap((c) =>
      (c.bondConfig?.stages || []).flatMap((st) => [
        ...Object.keys(st.requireFlags || {}),
        ...(st.requireAnyFlags || []),
      ])
    ),
  ]);

  const maxChapterNumberForCraft = chapters.reduce((m, c) => Math.max(m, c.number), 0);
  chapters.forEach((ch, i) => {
    const at = chapterName(ch, i);
    if (ch.number === 1 && (ch.openingProse || ch.openingSuggestions)) warn(at, 'chapter 1 starts with the story opening. Its openingProse and openingSuggestions are never shown');
    if (ch.number > 1 && !ch.openingProse?.trim()) warn(at, 'has no openingProse, so the chapter starts without a scene');
    if (ch.number > 1 && (ch.openingSuggestions?.length || 0) !== 3) warn(at, 'give 3 openingSuggestions, so the player knows what they can do first');
    if (!ch.events?.some((e) => e.isKeyChoice)) warn(at, 'has no key choice, so nothing the player does here changes the story');

    for (const b of (ch.beats || []).filter((x) => x.isKeyChoice)) {
      const groups = new Map<string, number>();
      for (const e of ch.events || []) {
        if (e.isKeyChoice && e.completesBeatId === b.id && e.exclusiveGroup) groups.set(e.exclusiveGroup, (groups.get(e.exclusiveGroup) || 0) + 1);
      }
      const limit = ch.isFinale ? MAX_FINALE_CARDS : MAX_CARDS;
      for (const [group, count] of groups) {
        if (count === 1) warn(`${at} > beats > ${b.id}`, `the choice "${group}" has only one option`);
        // More options than cards is fine when conditions hide some of them
        const always = (ch.events || []).filter((e) => e.exclusiveGroup === group && e.completesBeatId === b.id && !e.whenFlags && !e.forbidFlags && !e.requireStats && !e.requireBonds && !e.flagCount).length;
        if (always > limit) warn(`${at} > beats > ${b.id}`, `the choice "${group}" always has ${always} options, but only ${limit} cards are shown`);
      }
    }
    if (!ch.isFinale && ch.number < maxChapterNumberForCraft) {
      for (const e of (ch.events || []).filter((x) => x.isKeyChoice && x.setFlags)) {
        if (!Object.keys(e.setFlags!).some((k) => readFlags.has(k))) {
          warn(`${at} > events > ${e.id}`, `sets ${Object.keys(e.setFlags!).join(', ')}, but nothing later reacts to it. Add a conditionalNote or openingProseByFlag so the choice is remembered`);
        }
      }
    }
  });

  const usedCast = new Set(chapters.flatMap((c) => c.castCharacterIds || []));
  if (chapters.length > 0 && chapters.every((c) => c.castCharacterIds)) {
    config.characters.slice(1).forEach((c) => !usedCast.has(c.id) && warn(`characters > ${c.id}`, 'is not in the castCharacterIds of any chapter, so this character never appears'));
  }
  return issues;
}

/** The steps of a route that decide something: choices, bad moves, and what a choice or ending asks for. */
export function keyChoicesOf(config: WorldConfig, route: StoryRoute): string {
  const events = [...(config.chapters || []).flatMap((c) => c.events || []), ...(config.globalEvents || [])];
  const needed = new Set(
    [...config.endings.map((e) => e.trigger), ...events.filter((e) => e.isKeyChoice)].flatMap((c) => [
...Object.keys({ ...('requireFlags' in c ? c.requireFlags : undefined), ...c.whenFlags }),
      ...(c.flagCount?.min ? c.flagCount.keys : []),
    ])
  );
  const shown = new Set(
    events.filter((e) => e.isKeyChoice || e.triggersBadEndId || Object.keys(e.setFlags || {}).some((k) => needed.has(k))).map((e) => e.id)
  );
  return route.steps.filter((s) => shown.has(s.eventId)).map((s) => s.eventId).join(' > ') || 'no choice made';
}

/** Problems that only show when the story is actually played. */
function checkPlaythroughs(config: WorldConfig, x: StoryExploration): StoryIssue[] {
  const issues: StoryIssue[] = [];
  const chapters = config.chapters || [];
  if (chapters.length === 0) return issues;
  const error = (where: string, message: string) => issues.push({ level: 'error', where, message });
  const warn = (where: string, message: string) => issues.push({ level: 'warning', where, message });
  const closeness = config.stats.find((s) => s.role === 'closeness') || config.stats[0];
  const isFinished = chapters.some((c) => c.isFinale);

  for (const e of config.endings) {
    if (x.endings.has(e.id)) continue;
    if (!isFinished && e.category !== 'bad') continue; // Later chapters are not written yet
    const near = x.closest.get(e.id);
    const best = near ? ` Closest playthrough: ${near.missing.join('; ') || 'all conditions met, but never on the turn of the choice'}` : '';
    const verdict = x.complete ? 'no player can reach' : `none of ${x.statesExplored} simulated turns led to`;
    error(`endings > ${e.id}`, `${verdict} "${e.title}".${best}`);
  }
  if (isFinished && isMultiRouteWorld(config) && config.endings.some((e) => Boolean(e.routeCharacterId))) {
    for (const rc of getRomanceableCharacters(config)) {
      const routeEndings = config.endings.filter((e) => e.routeCharacterId === rc.id && e.category !== 'bad');
      if (routeEndings.length === 0) {
        error(`characters > ${rc.id}`, `is romanceable in a multi-route story with route endings, but has no ending with routeCharacterId "${rc.id}"`);
      }
    }
  }
  for (const w of x.wrongEndings.values()) {
    error(`events > ${w.eventId}`, `promises the ending "${w.wanted}" but can give ${w.got ? `"${w.got}"` : 'no ending'}. Put the same conditions on the event and on the ending's trigger`);
  }
  let reportedFinaleStuck = false;
  chapters.forEach((ch, i) => {
    const info = x.chapters[i];
    if (info.finaleNeverEnds) {
      reportedFinaleStuck = true;
      error(chapterName(ch, i), `the story can get stuck without an ending (${Object.entries(info.finaleNeverEnds.stats).map(([k, v]) => `${k} ${v}`).join(', ')}). Give every player at least one final choice without conditions`);
    }
  });
  if (!reportedFinaleStuck && x.finaleNeverEnds) {
    error(chapterName(chapters[chapters.length - 1], chapters.length - 1), `the story can get stuck without an ending (${Object.entries(x.finaleNeverEnds.stats).map(([k, v]) => `${k} ${v}`).join(', ')}). Give every player at least one final choice without conditions`);
  }

  chapters.forEach((ch, i) => {
    const at = chapterName(ch, i);
    const info = x.chapters[i];
    if (!info.entered) {
      error(at, 'no playthrough ever entered this chapter. Check its enterWhen conditions or earlier chapter transitions');
      return;
    }
    if (info.deadEndNoNextChapter) {
      error(at, `players can finish this chapter with no matching next chapter (${keyChoicesOf(config, info.deadEndNoNextChapter)}). Add a fallback sibling chapter without enterWhen or widen enterWhen conditions`);
    }
    const max = ch.maxTurnsInChapter ?? 12;
    if (info.earliestProperEnd === undefined) {
      error(at, `its required beats and choice do not fit in ${max} turns. Each beat takes one turn, plus one turn for the choice`);
    } else if (info.earliestProperEnd >= max) {
      warn(at, `even the fastest player needs all ${max} turns. Remove a beat, or raise maxTurnsInChapter`);
    }
    if (info.endsWithoutChoice) error(at, 'immediateAdvanceOnTrigger ends the chapter before its beats are done, on routes where no choice is open yet');
    for (const u of info.unfinishedAfter) {
      warn(at, `after "${u.choices.join('" + "')}", these beats never happen before the turn limit: ${u.missingBeats.join(', ')}`);
    }
    for (const b of ch.beats || []) if (!x.stagedBeats.has(b.id)) warn(`${at} > beats > ${b.id}`, 'was never reached in any playthrough');
    for (const e of ch.events || []) if (!x.availableEvents.has(e.id)) warn(`${at} > events > ${e.id}`, 'was never available in any playthrough');
    const routeChar = ch.routeCharacterId
      ? config.characters.find((c) => c.id === ch.routeCharacterId)
      : undefined;
    const routeBondHighThreshold = routeChar
      ? Math.max(1, Math.ceil((routeChar.bondConfig?.max ?? 4) * 0.5))
      : undefined;
    for (const s of info.singleOption) {
      const isClose =
        s.closeness >= closeness.min + (closeness.max - closeness.min) * 0.6 ||
        (routeBondHighThreshold !== undefined &&
          s.routeBond !== undefined &&
          s.routeBond >= routeBondHighThreshold);
      if (ch.isFinale && isClose) {
        warn(`${at} > events > ${s.eventId}`, `can be the only final option for a player with ${closeness.label} ${s.closeness} (${keyChoicesOf(config, s.route)}). Give close couples a second way to end`);
      } else if (!ch.isFinale && isLoneDecision(ch, s.eventId)) {
        warn(`${at} > events > ${s.eventId}`, 'can be the only option on screen, so it is not really a choice');
      }
    }
  });
  return issues;
}

/** True when the event shares its choice with others, so seeing it alone means the rest were locked away. */
function isLoneDecision(ch: WorldChapterConfig, eventId: string): boolean {
  const event = ch.events?.find((e) => e.id === eventId);
  return Boolean(event?.exclusiveGroup && ch.events!.some((e) => e.id !== eventId && e.isKeyChoice && e.exclusiveGroup === event.exclusiveGroup));
}

export interface ChoiceMoment {
  chapter: number;
  chapterTitle: string;
  justSeen: string | null;
  cards: string[];
}

/** What is on screen when the cards of a key choice appear: the beat they wait for, then the cards. */
export function choiceMoments(config: WorldConfig): ChoiceMoment[] {
  return (config.chapters ?? []).flatMap((c) => {
    const byBeat = new Map<string, string[]>();
    for (const e of c.events ?? []) {
      if (!e.isKeyChoice || !e.choiceSuggestion) continue;
      const beat = e.requiresCompletedBeatId ?? '';
      byBeat.set(beat, [...(byBeat.get(beat) ?? []), e.choiceSuggestion.text]);
    }
    return [...byBeat].map(([beatId, cards]) => ({
      chapter: c.number,
      chapterTitle: c.title,
      justSeen: c.beats?.find((b) => b.id === beatId)?.summary ?? null,
      cards,
    }));
  });
}
