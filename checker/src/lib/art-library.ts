import type { EmotionKey } from '@/db/schema';

/** Neutral placeholders used until a creator adds their own art. Never another story's character or place. */
export const DEFAULT_LEAD_ART = '/art/covers/default-lead.svg';
export const DEFAULT_SCENE_ART = '/art/scenes/default-scene.svg';

export interface CuratedScenePack {
  id: string;
  label: string;
  genre: 'Gothic Fantasy' | 'Modern Luxury' | 'Winter Fae' | 'Cyber Noir';
  variants: {
    day: string;
    dusk: string;
    night: string;
  };
}

/**
 * Curated Official Day / Dusk / Night Atmospheric Scene Library (inspired by NetEase Yiciyuan #630).
 * Every scene ships matching architectural composition across 3 lighting moods so [Clock] changes
 * smoothly crossfade stage lighting.
 */
export const CURATED_SCENE_LIBRARY: CuratedScenePack[] = [
  {
    id: 'obsidian_balcony',
    label: 'Obsidian Spire Balcony',
    genre: 'Gothic Fantasy',
    variants: {
      day: '/art/scenes/obsidian-balcony-day.jpg',
      dusk: '/art/scenes/obsidian-balcony-dusk.jpg',
      night: '/art/scenes/obsidian-balcony-night.jpg',
    },
  },
  {
    id: 'imperial_library',
    label: 'Candlelit Imperial Library',
    genre: 'Gothic Fantasy',
    variants: {
      day: '/art/scenes/imperial-library-night.jpg',
      dusk: '/art/scenes/imperial-library-night.jpg',
      night: '/art/scenes/imperial-library-night.jpg',
    },
  },
  {
    id: 'council_chamber',
    label: 'Imperial Council & Trial Hall',
    genre: 'Gothic Fantasy',
    variants: {
      day: '/art/scenes/council-chamber-night.jpg',
      dusk: '/art/scenes/council-chamber-night.jpg',
      night: '/art/scenes/council-chamber-night.jpg',
    },
  },
  {
    id: 'masquerade_ballroom',
    label: 'Coronation Masquerade Ballroom',
    genre: 'Gothic Fantasy',
    variants: {
      day: '/art/scenes/masquerade-ballroom-night.jpg',
      dusk: '/art/scenes/masquerade-ballroom-night.jpg',
      night: '/art/scenes/masquerade-ballroom-night.jpg',
    },
  },
  {
    id: 'citadel_dungeon',
    label: 'Obsidian Citadel Dungeon',
    genre: 'Gothic Fantasy',
    variants: {
      day: '/art/scenes/citadel-dungeon-night.jpg',
      dusk: '/art/scenes/citadel-dungeon-night.jpg',
      night: '/art/scenes/citadel-dungeon-night.jpg',
    },
  },
  {
    id: 'coronation_cathedral',
    label: 'Imperial Coronation Great Hall',
    genre: 'Gothic Fantasy',
    variants: {
      day: '/art/scenes/coronation-cathedral-day.jpg',
      dusk: '/art/scenes/coronation-cathedral-night.jpg',
      night: '/art/scenes/coronation-cathedral-night.jpg',
    },
  },
  {
    id: 'ravell_harbor',
    label: 'Winter Coastal Harbor',
    genre: 'Gothic Fantasy',
    variants: {
      day: '/art/scenes/ravell-harbor-day.jpg',
      dusk: '/art/scenes/ravell-harbor-day.jpg',
      night: '/art/scenes/ravell-harbor-day.jpg',
    },
  },
  {
    id: 'manhattan_penthouse',
    label: 'Kensington Tower Penthouse',
    genre: 'Modern Luxury',
    variants: {
      day: '/art/scenes/penthouse-day.svg',
      dusk: '/art/scenes/penthouse-dusk.svg',
      night: '/art/scenes/penthouse-night.svg',
    },
  },
  {
    id: 'winter_court',
    label: 'Frozen Glass Conservatory',
    genre: 'Winter Fae',
    variants: {
      day: '/art/scenes/winter-court-day.svg',
      dusk: '/art/scenes/winter-court-dusk.svg',
      night: '/art/scenes/winter-court-night.svg',
    },
  },
  {
    id: 'velvet_neon_lounge',
    label: 'Velvet Rain Sky-Lounge',
    genre: 'Cyber Noir',
    variants: {
      day: '/art/scenes/velvet-lounge-day.svg',
      dusk: '/art/scenes/velvet-lounge-dusk.svg',
      night: '/art/scenes/velvet-lounge-night.svg',
    },
  },
];

function findScenePack(bgR2Key?: string): CuratedScenePack | undefined {
  if (!bgR2Key) return undefined;
  return CURATED_SCENE_LIBRARY.find((pack) => Object.values(pack.variants).includes(bgR2Key));
}

export function resolveSceneVariantUrl(
  bgR2Key: string | undefined,
  timeOfDay: 'day' | 'dusk' | 'night' = 'night'
): string {
  if (!bgR2Key) return DEFAULT_SCENE_ART;
  return findScenePack(bgR2Key)?.variants[timeOfDay] ?? bgR2Key;
}

const SCENE_PLACE_KEYWORDS: Array<{ packId: string; regex: RegExp }> = [
  {
    packId: 'citadel_dungeon',
    regex: /\b(dungeon|cell|prison|bars|jail|iron\s*cell|gaol)\b/i,
  },
  {
    packId: 'coronation_cathedral',
    regex: /\b(coronation\s*(?:hall|cathedral|dais|throne)|great\s*hall|throne\s*(?:room|hall|dais)|cathedral)\b/i,
  },
  {
    packId: 'ravell_harbor',
    regex: /\b(harbor|harbour|port|quay|dock|docks|pier|wharf|shipyard)\b/i,
  },
  {
    packId: 'masquerade_ballroom',
    regex: /\b(masquerade|ballroom|dance\s*floor|grand\s*ball|chandeliers|gala)\b/i,
  },
  {
    packId: 'council_chamber',
    regex: /\b(council|trial|tribunal|courtroom|assembly|senate|hearing)\b/i,
  },
  {
    packId: 'imperial_library',
    regex: /\b(library|study|archive|archives|east\s*wing|chamber|office|desk|bookshel|hearth|fireplace|ledger|sanctum|vault|corridor)\b/i,
  },
  {
    packId: 'obsidian_balcony',
    regex: /\b(balcony|parapet|terrace|spire|rampart|battlement|courtyard|cliff|overlook|exterior)\b/i,
  },
  {
    packId: 'manhattan_penthouse',
    regex: /\b(penthouse|skyscraper|suite|tower|apartment|bedroom|kensington)\b/i,
  },
  {
    packId: 'winter_court',
    regex: /\b(conservatory|glasshouse|garden|winter|frost|snow|glacier|fae)\b/i,
  },
  {
    packId: 'velvet_neon_lounge',
    regex: /\b(lounge|bar|club|neon|cyber|rooftop|sky-lounge|casino)\b/i,
  },
];

/**
 * Picks the background for the current `place`:
 * 1. the story's own scenes (openings + chapters);
 * 2. the official library, but ONLY packs of a genre this story already uses
 *    (a modern story never lands in a gothic library because someone walked into an "office");
 * 3. otherwise keep the current background.
 */
export function resolveBackgroundForPlace(params: {
  place: string;
  currentBgR2Key?: string;
  timeOfDay?: 'day' | 'dusk' | 'night';
  worldScenes?: Array<{ place: string; bgR2Key?: string }>;
}): string | undefined {
  const tod = params.timeOfDay || 'night';
  const normalizedPlace = (params.place || '').trim().toLowerCase();
  if (!normalizedPlace) return resolveSceneVariantUrl(params.currentBgR2Key, tod);

  // 1. The story's own scenes
  for (const door of params.worldScenes || []) {
    if (!door.bgR2Key) continue;
    const doorPlace = door.place.trim().toLowerCase();
    if (
      normalizedPlace === doorPlace ||
      normalizedPlace.includes(doorPlace) ||
      doorPlace.includes(normalizedPlace)
    ) {
      return resolveSceneVariantUrl(door.bgR2Key, tod);
    }
  }

  // 2. Official library, limited to the genres this story already uses
  const storyGenres = new Set(
    [params.currentBgR2Key, ...(params.worldScenes || []).map((s) => s.bgR2Key)]
      .map((key) => findScenePack(key)?.genre)
      .filter(Boolean)
  );
  for (const rule of SCENE_PLACE_KEYWORDS) {
    if (!rule.regex.test(normalizedPlace)) continue;
    const pack = CURATED_SCENE_LIBRARY.find((p) => p.id === rule.packId);
    if (pack && storyGenres.has(pack.genre)) return pack.variants[tod];
  }

  // 3. Fallback: keep current scene with updated time-of-day lighting variant
  return resolveSceneVariantUrl(params.currentBgR2Key, tod);
}

export const BOOKTOK_TROPES = [
  'Enemies to Lovers',
  'Dark Romance',
  'Morally Grey',
  'Obsession',
  'He Falls First',
  'Touch Her and Die',
  'Forced Proximity',
  'Arranged Marriage',
  'Villainess',
  'Royalty',
  'Winter Fae',
  'Mafia / Syndicate',
  'Slow Burn',
  'Cyberpunk Noir',
] as const;

export const REACTIVE_PERSONA_TRAITS = [
  'Sharp-tongued',
  'Careful & Guarded',
  'Bold & Direct',
  'Mysterious & Aloof',
  'Gentle & Perceptive',
  'Defiant & Proud',
  'Charming & Witty',
] as const;

export const DIRECTOR_BEAT_PILLS = [
  {
    id: 'tension',
    label: 'Heighten Tension',
    icon: '🔥',
    directive: '(Director: Heighten emotional and romantic tension between us—bring them closer without breaking character.)',
  },
  {
    id: 'jealousy',
    label: 'Spark Jealousy',
    icon: '😤',
    directive: '(Director: Introduce a subtle rival glance or reminder of another suitor to trigger their possessiveness.)',
  },
  {
    id: 'timeskip',
    label: 'Time Skip',
    icon: '⏩',
    directive: '(Director: Time skip smoothly to the next dramatic meeting later in the day or night, advancing the clock and lighting.)',
  },
  {
    id: 'climax',
    label: 'Push to Climax',
    icon: '🏁',
    directive: '(Director: Push this scene toward a decisive confession, ultimatum, or route-defining turning point.)',
  },
] as const;

export interface SlashDirectorCommand {
  id: string;
  command: string;
  icon: string;
  label: string;
  prompt: string;
}

export const SLASH_DIRECTOR_COMMANDS: SlashDirectorCommand[] = [
  {
    id: 'tension',
    command: '/tension',
    icon: '🔥',
    label: 'Heighten Romantic Tension',
    prompt:
      '(Director: Heighten emotional and romantic tension between us—bring them closer without breaking character.)',
  },
  {
    id: 'jealousy',
    command: '/jealousy',
    icon: '😤',
    label: 'Trigger Jealousy / Rival Glance',
    prompt:
      '(Director: Introduce a subtle rival glance or mention of another suitor to trigger their possessiveness.)',
  },
  {
    id: 'timeskip',
    command: '/timeskip',
    icon: '⏩',
    label: 'Time Skip to Next Scene',
    prompt:
      '(Director: Time skip smoothly to [the next evening / dawn], advancing the clock and stage lighting.)',
  },
  {
    id: 'move',
    command: '/move',
    icon: '🚪',
    label: 'Move to a New Location',
    prompt: '(Director: Transition the scene to [a new place] and shift the atmosphere.)',
  },
  {
    id: 'secret',
    command: '/secret',
    icon: '🗝️',
    label: 'Let a Hidden Secret Slip',
    prompt:
      '(Director: Let a crack appear in their composure and hint at a secret they have been hiding from me.)',
  },
  {
    id: 'climax',
    command: '/climax',
    icon: '🏁',
    label: 'Push Scene Toward Climax',
    prompt:
      '(Director: Push this confrontation toward a decisive confession, ultimatum, or route-defining turning point.)',
  },
  {
    id: 'custom',
    command: '/director',
    icon: '🎬',
    label: 'Custom Director Note',
    prompt: '(Director: [describe how you want the next beat to unfold])',
  },
];

export const EMOTION_LABELS: Record<EmotionKey, string> = {
  neutral: 'Composed',
  happy: 'Amused',
  sad: 'Guarded Pain',
  angry: 'Stormy',
  blush: 'Flustered',
  intense: 'Fixated',
  yearning: 'Yearning',
  surprised: 'Caught Off Guard',
};
