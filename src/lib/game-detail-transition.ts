import { flushSync } from 'react-dom';
import type { MouseEvent } from 'react';

type TransitionType = 'open-game-detail' | 'close-game-detail' | 'open-library-folder' | 'close-library-folder';
let active: { type: TransitionType; gameId?: number; transition: ViewTransition } | undefined;

export function isReturningFromGameDetail(): boolean {
  return active?.type === 'close-game-detail';
}

export function isEnteringGameDetail(gameId: number): boolean {
  return active?.gameId === gameId || isReturningFromGameDetail();
}

function supportsPageTransition(): boolean {
  return typeof document.startViewTransition === 'function'
    && CSS.supports('selector(:active-view-transition-type(open-game-detail))')
    && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function waitForPage(checkPage: () => boolean | undefined): Promise<boolean> {
  return new Promise(resolve => {
    const finish = (loaded: boolean) => {
      window.clearTimeout(deadline);
      observer.disconnect();
      resolve(loaded);
    };
    const check = () => {
      const result = checkPage();
      if (result !== undefined) finish(result);
    };
    const observer = new MutationObserver(check);
    // Let the live loading state paint if the initial data is slow.
    const deadline = window.setTimeout(() => finish(false), 160);
    observer.observe(document.getElementById('root') ?? document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-library-state', 'data-detail-state', 'data-folder-view'],
    });
    check();
  });
}

function transitionPage({ type, navigate, checkPage, gameId, expectsPop = false }: {
  type: TransitionType;
  navigate: () => void;
  checkPage: () => boolean | undefined;
  gameId?: number;
  expectsPop?: boolean;
}): void {
  const origin = location.href;
  const originKey: unknown = history.state?.key;
  const stillAtOrigin = () => location.href === origin && history.state?.key === originKey;
  let navigationStarted = false;
  active?.transition.skipTransition();
  active = undefined;

  try {
    const transition = document.startViewTransition({
      types: [type, 'library-page-transition'],
      update: async () => {
        if (active?.transition !== transition || !stillAtOrigin()) {
          transition.skipTransition();
          return;
        }
        navigationStarted = true;
        flushSync(navigate);
        if (!await waitForPage(checkPage)) cancel();
      },
    });
    active = { type, gameId, transition };

    const cancel = () => {
      if (active?.transition === transition) active = undefined;
      transition.skipTransition();
    };
    const onPop = () => {
      if (expectsPop && navigationStarted) {
        expectsPop = false;
        return;
      }
      cancel();
    };
    const cleanup = () => {
      window.removeEventListener('popstate', onPop);
      if (active?.transition === transition) active = undefined;
    };
    window.addEventListener('popstate', onPop);
    void transition.ready.catch(() => {});
    void transition.finished.then(cleanup, cleanup);
  } catch {
    if (stillAtOrigin()) navigate();
  }
}

export function openGameDetail(gameId: number, navigate: (path: string) => void): void {
  const path = `/library/${gameId}`;
  if (!supportsPageTransition() || !document.querySelector('.app-page [data-library-state]')) {
    navigate(path);
    return;
  }

  transitionPage({
    type: 'open-game-detail',
    gameId,
    navigate: () => navigate(path),
    checkPage: () => {
      if (location.pathname !== path || document.querySelector(`[data-detail-state="error"][data-game-id="${gameId}"]`)) return false;
      if (document.querySelector(`[data-game-detail][data-game-id="${gameId}"]`)) return true;
    },
  });
}

export function returnFromGameDetail(navigate: () => void, expectsPop = false): void {
  if (isReturningFromGameDetail()) return;
  const source = document.querySelector('.app-page');
  if (!supportsPageTransition() || !source?.querySelector('[data-game-detail]')) {
    navigate();
    return;
  }

  transitionPage({
    type: 'close-game-detail',
    navigate,
    expectsPop,
    checkPage: () => {
      const destination = document.querySelector('.app-page');
      if (!destination || destination === source) return;
      if (!destination.querySelector('[data-route-loading], [data-detail-state="loading"], [data-library-state="loading"]')) return true;
    },
  });
}

export function transitionLibraryFolder(view: string, returning: boolean, navigate: () => void, expectsPop = false): void {
  if (!supportsPageTransition()) {
    navigate();
    return;
  }
  transitionPage({
    type: returning ? 'close-library-folder' : 'open-library-folder',
    navigate,
    expectsPop,
    checkPage: () => {
      if (location.pathname !== '/folders') return false;
      const page = document.querySelector<HTMLElement>('.app-page [data-folder-view]');
      if (page?.dataset.folderView === view && page.dataset.libraryState !== 'loading') return true;
    },
  });
}

export function listenForLibraryHistoryTransitions(): () => void {
  const onPop = (event: PopStateEvent) => {
    if (!event.isTrusted || isReturningFromGameDetail() || !supportsPageTransition()) return;
    if (location.pathname !== '/library' && location.pathname !== '/folders') return;

    // Capture the outgoing view before the router handles native history back.
    const notifyRouter = () => window.dispatchEvent(new PopStateEvent('popstate', { state: event.state }));
    if (document.querySelector('.app-page [data-game-detail]')) {
      event.stopImmediatePropagation();
      returnFromGameDetail(notifyRouter, true);
    } else if (location.pathname === '/folders') {
      const source = document.querySelector<HTMLElement>('.app-page [data-folder-view]');
      const view = new URLSearchParams(location.search).toString();
      if (!source || source.dataset.folderView === view) return;
      event.stopImmediatePropagation();
      transitionLibraryFolder(view, Number(event.state?.idx) < Number(source.dataset.folderHistory), notifyRouter, true);
    }
  };
  window.addEventListener('popstate', onPop, true);
  return () => window.removeEventListener('popstate', onPop, true);
}

function isPlainLinkClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
    && (!event.currentTarget.target || event.currentTarget.target === '_self');
}

export function openGameDetailFromLink(event: MouseEvent<HTMLAnchorElement>, gameId: number, navigate: (path: string) => void): void {
  if (!isPlainLinkClick(event) || !event.currentTarget.closest('[data-library-state]')) return;
  event.preventDefault();
  openGameDetail(gameId, navigate);
}

export function returnFromGameDetailLink(event: MouseEvent<HTMLAnchorElement>, navigate: () => void): void {
  if (!isPlainLinkClick(event)) return;
  event.preventDefault();
  returnFromGameDetail(navigate);
}
