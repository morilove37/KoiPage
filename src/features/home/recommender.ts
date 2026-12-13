import { currentTranslate } from "../../lib/i18n-runtime.ts";
import { formatRating } from '@/lib/rating';
import { formatPlayTime } from '@/types/game';
import type { Game, Tag } from '@/types/game';

export type RecommendScope = 'default' | 'unplayed' | 'wishlist' | 'on_hold' | 'all';

export interface RecommendScopeOption {
  id: RecommendScope;
  label: string;
}

export const RECOMMEND_SCOPES: readonly RecommendScopeOption[] = [
  { id: 'default', get label() { return currentTranslate("recommender.recommended"); } },
  { id: 'unplayed', get label() { return currentTranslate("recommender.unplayedOnly"); } },
  { id: 'wishlist', get label() { return currentTranslate("recommender.planToPlayOnly"); } },
  { id: 'on_hold', get label() { return currentTranslate("recommender.onHoldOnly"); } },
  { id: 'all', get label() { return currentTranslate("recommender.randomFromLibrary"); } },
];

export interface Recommendation {
  game: Game;
  score: number;
  reasons: string[];
}

export interface RecommendInput {
  games: readonly Game[];
  tags: readonly Tag[];
  links: ReadonlyArray<readonly [number, number]>;
  queuedIds: ReadonlySet<number>;
  scope?: RecommendScope;
  excludeIds?: ReadonlySet<number>;
  limit?: number;
  translateTag?: (name: string) => string;
  random?: () => number;
}

const DEFAULT_STATUSES = new Set<Game['status']>(['unplayed', 'wishlist', 'on_hold']);

function normalizeDeveloper(developer: string | null): string {
  return developer ? developer.trim().toLowerCase() : '';
}

function defaultFallbackReason(game: Game): string {
  switch (game.status) {
    case 'wishlist':
      return currentTranslate("recommender.onYourWishList");
    case 'on_hold':
      return currentTranslate("recommender.onHoldAndReadyToResume");
    case 'playing':
      return currentTranslate("recommender.currentlyPlaying");
    case 'completed':
      return currentTranslate("recommender.revisitACompletedGame");
    case 'dropped':
      return currentTranslate("recommender.randomLibraryPick");
    case 'unplayed':
    default:
      return currentTranslate("recommender.aGameYouHavenTStarted");
  }
}

/** Filter candidate pool according to the selected scope with safe fallbacks. */
export function filterRecommendPool(
  games: readonly Game[],
  scope: RecommendScope,
  queuedIds: ReadonlySet<number>,
): Game[] {
  if (games.length === 0) return [];
  if (scope === 'all') return [...games];
  if (scope === 'default') {
    const primary = games.filter((game) => queuedIds.has(game.id) || DEFAULT_STATUSES.has(game.status));
    if (primary.length > 0) return primary;
    const nonDropped = games.filter((game) => game.status !== 'dropped');
    return nonDropped.length > 0 ? nonDropped : [...games];
  }
  return games.filter((game) => game.status === scope);
}

/**
 * Pick one random candidate inside the active scope (falling back to the full
 * library when the scoped pool is empty).
 */
export function pickRandomCandidate(
  games: readonly Game[],
  scope: RecommendScope,
  queuedIds: ReadonlySet<number>,
  random: () => number = Math.random,
): Game | null {
  if (games.length === 0) return null;
  const scoped = filterRecommendPool(games, scope, queuedIds);
  const pool = scoped.length > 0 ? scoped : games;
  const index = Math.min(pool.length - 1, Math.max(0, Math.floor(random() * pool.length)));
  return pool[index] ?? null;
}

/**
 * Score and rank candidate games using backlog queue membership, user taste
 * (favorite / rating >= 8 / completed tags & developers), rating, and mild jitter.
 */
export function recommendGames({
  games,
  tags,
  links,
  queuedIds,
  scope = 'default',
  excludeIds,
  limit = 3,
  translateTag = (name) => name,
  random = Math.random,
}: RecommendInput): Recommendation[] {
  if (games.length === 0 || limit <= 0) return [];

  const pool = filterRecommendPool(games, scope, queuedIds);
  if (pool.length === 0) return [];

  const tagById = new Map<number, Tag>(tags.map((tag) => [tag.id, tag]));
  const gameTags = new Map<number, number[]>();
  const tagFreq = new Map<number, number>();
  for (const [gameId, tagId] of links) {
    const list = gameTags.get(gameId);
    if (list) list.push(tagId);
    else gameTags.set(gameId, [tagId]);
    tagFreq.set(tagId, (tagFreq.get(tagId) ?? 0) + 1);
  }

  const tagWeights = new Map<number, number>();
  const developerWeights = new Map<string, number>();

  for (const game of games) {
    const isLiked =
      game.favorite === 1 ||
      (game.rating !== null && game.rating >= 8) ||
      game.status === 'completed';
    if (!isLiked) continue;

    let strength = 0;
    if (game.favorite === 1) strength += 1.5;
    if (game.rating !== null && game.rating >= 8) strength += 1.2 + (game.rating - 8) * 0.25;
    if (game.status === 'completed') strength += 0.8;

    const dev = normalizeDeveloper(game.developer);
    if (dev) {
      developerWeights.set(dev, (developerWeights.get(dev) ?? 0) + strength);
    }

    for (const tagId of gameTags.get(game.id) ?? []) {
      const freq = Math.max(1, tagFreq.get(tagId) ?? 1);
      const idf = 1 / Math.sqrt(freq);
      tagWeights.set(tagId, (tagWeights.get(tagId) ?? 0) + strength * idf);
    }
  }

  const filtered = excludeIds && excludeIds.size > 0
    ? pool.filter((game) => !excludeIds.has(game.id))
    : pool;
  const candidates = filtered.length >= limit
    ? filtered
    : [
        ...filtered,
        ...pool.filter((game) => excludeIds?.has(game.id) && !filtered.some((f) => f.id === game.id)),
      ];

  const scored: Recommendation[] = candidates.map((game) => {
    let score = 0;
    const reasons: string[] = [];

    if (queuedIds.has(game.id)) {
      score += 35;
      reasons.push(currentTranslate("recommender.inYourBacklog"));
    }

    const dev = normalizeDeveloper(game.developer);
    if (dev && (developerWeights.get(dev) ?? 0) > 0 && game.developer) {
      score += 22;
      reasons.push(currentTranslate("recommender.favoriteDeveloper", { count: game.developer }));
    }

    const matchedTags = (gameTags.get(game.id) ?? [])
      .map((tagId) => ({
        tagId,
        weight: tagWeights.get(tagId) ?? 0,
        name: tagById.get(tagId)?.name,
      }))
      .filter((entry): entry is { tagId: number; weight: number; name: string } => entry.weight > 0 && Boolean(entry.name))
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 2);

    if (matchedTags.length > 0) {
      score += matchedTags.reduce((sum, entry, index) => sum + (index === 0 ? 18 : 12) + Math.min(4, entry.weight), 0);
      const label = matchedTags.map((entry) => translateTag(entry.name)).join(' / ');
      reasons.push(currentTranslate("recommender.matchesYourFavoriteTags", { count: label }));
    }

    if (game.rating !== null && game.rating >= 8) {
      score += 10;
      reasons.push(currentTranslate("recommender.highlyRated", { count: formatRating(game.rating) }));
    }

    if (game.status === 'on_hold' && game.playTimeSeconds > 0) {
      score += 8;
      reasons.push(currentTranslate("recommender.playedForPickUpWhereYou", { count: formatPlayTime(game.playTimeSeconds) }));
    }

    if (reasons.length === 0) {
      reasons.push(defaultFallbackReason(game));
    }

    score += random() * 8;

    return {
      game,
      score,
      reasons: reasons.slice(0, 2),
    };
  });

  scored.sort((a, b) => b.score - a.score || b.game.id - a.game.id);
  return scored.slice(0, limit);
}
