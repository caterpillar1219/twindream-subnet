import fs from 'node:fs';
import { checkStory } from '@/lib/story/check-story';
import { storyFileSchema } from '@/lib/story/story-file';

/**
 * Standalone deterministic story checker CLI invoked by TwinDream Bittensor validators via `node`.
 * Usage:
 *   node checker/dist/cli.mjs <path-to-story.json>
 *   cat story.json | node checker/dist/cli.mjs -
 *
 * Outputs strict JSON to stdout:
 * {
 *   ok: boolean,
 *   qualified_chapters: number,
 *   total_chapters: number,
 *   total_endings: number,
 *   reachable_endings: number,
 *   has_required_art: boolean,
 *   errors: Array<{ where: string; message: string }>,
 *   warnings: Array<{ where: string; message: string }>
 * }
 */

function hasRequiredArt(config: {
  coverR2Key?: string;
  characters?: Array<{ coverR2Key?: string; sprites?: Record<string, string | undefined> }>;
}): boolean {
  const cover = (config.coverR2Key || config.characters?.[0]?.coverR2Key || '').trim();
  if (!cover || cover.includes('placeholder')) return false;
  let spriteCount = 0;
  for (const ch of config.characters || []) {
    for (const url of Object.values(ch.sprites || {})) {
      if (typeof url === 'string' && url.trim() && !url.includes('placeholder')) {
        spriteCount += 1;
      }
    }
  }
  return spriteCount >= 3;
}

function main() {
  const arg = process.argv[2];
  if (!arg) {
    console.error('Usage: node checker/dist/cli.mjs <story.json | ->');
    process.exit(2);
  }

  let rawText: string;
  try {
    rawText = arg === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(arg, 'utf8');
  } catch (err) {
    console.log(
      JSON.stringify({
        ok: false,
        qualified_chapters: 0,
        total_chapters: 0,
        total_endings: 0,
        reachable_endings: 0,
        has_required_art: false,
        errors: [{ where: 'file', message: (err as Error).message }],
        warnings: [],
      })
    );
    process.exit(1);
  }

  let parsedJson: unknown;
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
        errors: [{ where: 'json', message: (err as Error).message }],
        warnings: [],
      })
    );
    process.exit(1);
  }

  // Accept either a raw StoryFile or the /api/subnet/stories/[slug] wrapper `{ story: StoryFile }`
  const rawCandidate =
    parsedJson &&
    typeof parsedJson === 'object' &&
    'story' in parsedJson &&
    typeof (parsedJson as Record<string, unknown>).story === 'object'
      ? (parsedJson as Record<string, unknown>).story
      : parsedJson;

  // Strip optional transport-level `schemaVersion` key if present before strict schema validation
  let candidate: unknown = rawCandidate;
  if (rawCandidate && typeof rawCandidate === 'object' && !Array.isArray(rawCandidate) && 'schemaVersion' in rawCandidate) {
    const rest = { ...(rawCandidate as Record<string, unknown>) };
    delete rest.schemaVersion;
    candidate = rest;
  }

  const validated = storyFileSchema.safeParse(candidate);
  if (!validated.success) {
    const errors = validated.error.issues.map((issue) => ({
      where: issue.path.join('.') || 'root',
      message: issue.message,
    }));
    console.log(
      JSON.stringify({
        ok: false,
        qualified_chapters: 0,
        total_chapters: 0,
        total_endings: 0,
        reachable_endings: 0,
        has_required_art: false,
        errors,
        warnings: [],
      })
    );
    process.exit(0);
  }

  const story = validated.data;
  const report = checkStory(story);
  const errors = report.issues
    .filter((i) => i.level === 'error')
    .map((i) => ({ where: i.where, message: i.message }));
  const warnings = report.issues
    .filter((i) => i.level === 'warning')
    .map((i) => ({ where: i.where, message: i.message }));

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
      warnings,
    })
  );
}

main();
