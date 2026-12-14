import type { WorldAudience } from '@/db/schema';

export interface AudienceMeta {
  id: WorldAudience;
  label: string;
  badge: string;
  description: string;
}

export const AUDIENCE_OPTIONS: readonly AudienceMeta[] = [
  {
    id: 'for_her',
    label: 'For Her',
    badge: 'For Her',
    description: 'Stories tailored primarily for female romance readers.',
  },
  {
    id: 'for_him',
    label: 'For Him',
    badge: 'For Him',
    description: 'Stories tailored primarily for male romance & fantasy readers.',
  },
  {
    id: 'all',
    label: 'All Audiences',
    badge: 'For All',
    description: 'Open to any reader regardless of gender or orientation.',
  },
] as const;

export const DISCOVERY_AUDIENCE_TABS: ReadonlyArray<{
  id: 'all' | 'for_her' | 'for_him';
  label: string;
}> = [
  { id: 'all', label: 'All' },
  { id: 'for_her', label: 'For Her' },
  { id: 'for_him', label: 'For Him' },
];

export function isWorldAudience(value: unknown): value is WorldAudience {
  return value === 'for_her' || value === 'for_him' || value === 'all';
}

export function normalizeWorldAudience(value: unknown): WorldAudience | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().toLowerCase();
  return isWorldAudience(trimmed) ? trimmed : undefined;
}

export function getWorldAudienceMeta(audience?: WorldAudience | null): AudienceMeta | null {
  if (!audience || !isWorldAudience(audience)) return null;
  return AUDIENCE_OPTIONS.find((opt) => opt.id === audience) || null;
}

/**
 * Discovery shelf filter rule:
 * - "all" (or omitted): shows every published world.
 * - "for_her": shows `for_her` and `all` (as well as legacy worlds missing `audience`).
 * - "for_him": shows `for_him` and `all` (as well as legacy worlds missing `audience`).
 */
export function matchesAudienceFilter(
  worldAudience: WorldAudience | undefined,
  filter: string | null | undefined
): boolean {
  const normalizedFilter = normalizeWorldAudience(filter);
  if (!normalizedFilter || normalizedFilter === 'all') return true;
  const effectiveWorldAudience: WorldAudience = worldAudience ?? 'all';
  return effectiveWorldAudience === normalizedFilter || effectiveWorldAudience === 'all';
}
