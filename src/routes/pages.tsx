import { createElement, lazy, useState } from 'react';
import type { ComponentType } from 'react';

interface PageProps { folderPage?: boolean }

function loadPage(importPage: () => Promise<{ default: ComponentType<PageProps> }>) {
  let loaded: ComponentType<PageProps> | undefined;
  let pending: ReturnType<typeof importPage> | undefined;
  const preload = () => pending ??= importPage().then(module => {
    loaded = module.default;
    return module;
  }).catch(error => {
    pending = undefined;
    throw error;
  });
  const LazyPage = lazy(preload);

  function Page(props: PageProps) {
    // Warm pages render immediately. Keep the component stable for visits
    // that began while the import was still in flight.
    const [Component] = useState(() => loaded ?? LazyPage);
    return createElement(Component, props);
  }

  return { Page, preload };
}

export const home = loadPage(() => import('@/features/home/HomePage'));
export const library = loadPage(() => import('@/features/library/LibraryPage'));
export const gameDetail = loadPage(() => import('@/features/detail/GameDetailPage'));
export const player = loadPage(() => import('@/features/media/PlayerPage'));
export const insights = loadPage(() => import('@/features/insights/InsightsPage'));
export const tools = loadPage(() => import('@/features/tools/ToolsPage'));
export const tags = loadPage(() => import('@/features/tags/TagsPage'));
export const settings = loadPage(() => import('@/features/settings/SettingsPage'));
export const friends = loadPage(() => import('@/features/friends/FriendsPage'));
export const friendProfile = loadPage(() => import('@/features/friends/FriendProfilePage'));

export const backgroundPages = [library, tags, tools, friends, settings, gameDetail, friendProfile, home, player, insights];

export function pageForPath(pathname: string) {
  const path = pathname.replace(/\/+$/, '').toLowerCase() || '/';
  switch (path) {
    case '/home': return home;
    case '/player': return player;
    case '/insights': return insights;
    case '/library':
    case '/folders': return library;
    case '/tags': return tags;
    case '/tools': return tools;
    case '/friends': return friends;
    case '/settings': return settings;
    default:
      if (/^\/library\/[^/]+$/.test(path)) return gameDetail;
      if (/^\/friends\/[^/]+$/.test(path)) return friendProfile;
      return undefined;
  }
}
