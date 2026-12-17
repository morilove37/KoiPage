/**
 * Deferred, lazily imported settings panels.
 *
 * Entering `/settings` used to mount every diagnostic panel at once, firing a
 * burst of IPC calls (cover cache statistics, log info, backup lists, …) even
 * though most of those blocks are far below the fold. `DeferredPanel` waits
 * until its placeholder scrolls into view (IntersectionObserver) or the user
 * presses its explicit load button before rendering the lazy child.
 *
 * Anchors inside deferred panels stay reachable: `SettingsSectionNav` calls
 * `requestSettingsPanelReveal(anchorId)` when it is asked to jump to an element
 * that is not in the DOM yet, and every deferred panel that declares that
 * anchor in `anchors` loads immediately.
 */

import { Component, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { translate, useLocaleStore, useTranslate } from '@/lib/i18n';

type RevealListener = () => void;

/** anchor element id → listeners waiting to mount the panel that contains it. */
const revealListeners = new Map<string, Set<RevealListener>>();

/**
 * Ask every deferred panel that contains `anchorId` to load right away.
 * Returns true when at least one panel answered.
 */
export function requestSettingsPanelReveal(anchorId: string): boolean {
  let matched = false;
  for (const [anchor, listeners] of revealListeners) {
    if (anchor !== anchorId) continue;
    matched = true;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (cause) {
        console.warn('[settings] deferred panel reveal:', cause);
      }
    }
  }
  return matched;
}

interface LazyBoundaryProps {
  children: ReactNode;
  fallbackId?: string;
}

/** Turns a failed chunk import into an inline message instead of a blank page. */
class LazyBoundary extends Component<LazyBoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error('[settings] failed to load panel:', error);
  }

  render() {
    if (this.state.failed) {
      const t = (key: string) => translate(useLocaleStore.getState().locale, key);
      return (
        <div
          id={this.props.fallbackId}
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/40 px-3 py-3 text-xs text-destructive"
        >
          <span>{t('settingsUi.deferred.loadFailed')}</span>
          <button
            type="button"
            className="rounded-md border border-border px-2 py-1 text-foreground tap hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => window.location.reload()}
          >
            {t('settingsUi.deferred.reload')}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

/** Card-shaped placeholder shown while a lazy section chunk is being fetched. */
export function SettingsPanelSkeleton({ id }: { id?: string }) {
  const t = useTranslate();
  return (
    <section
      id={id}
      aria-busy="true"
      data-settings-skeleton=""
      className="rounded-lg border border-border bg-card p-5 [.glass_&]:rounded-xl [.glass_&]:bg-[hsl(var(--glass))]"
    >
      <span className="sr-only">{t('settingsUi.deferred.loading')}</span>
      <div className="mb-4 space-y-2">
        <Skeleton className="h-4 w-32" />
        <Skeleton variant="shimmer" className="h-3 w-2/3" />
      </div>
      <div className="space-y-2">
        <Skeleton variant="shimmer" className="h-8 w-full" />
        <Skeleton className="h-8 w-4/5" />
      </div>
    </section>
  );
}

export interface DeferredPanelProps {
  /** Element ids inside the lazy child; requesting a reveal for one forces this panel open. */
  anchors?: ReadonlyArray<string>;
  /**
   * When set, the placeholder itself is a card with this id (used for whole
   * sections that render their own `Section`). Otherwise a compact inline
   * placeholder is rendered inside the surrounding card.
   */
  fallbackId?: string;
  /** Label of the explicit "load now" button. */
  label: string;
  children: ReactNode;
}

export function DeferredPanel({ anchors = [], fallbackId, label, children }: DeferredPanelProps) {
  const t = useTranslate();
  const [active, setActive] = useState(false);
  const sentinelRef = useRef<HTMLElement | null>(null);
  const anchorKey = anchors.join('|');

  useEffect(() => {
    if (active) return;
    const el = sentinelRef.current;
    if (!el) return;
    let done = false;
    let observer: IntersectionObserver | null = null;
    const activate = () => {
      if (done) return;
      done = true;
      observer?.disconnect();
      setActive(true);
    };

    const registered: Array<[string, RevealListener]> = [];
    for (const name of anchorKey ? anchorKey.split('|') : []) {
      let listeners = revealListeners.get(name);
      if (!listeners) {
        listeners = new Set();
        revealListeners.set(name, listeners);
      }
      listeners.add(activate);
      registered.push([name, activate]);
    }

    if (typeof IntersectionObserver === 'undefined') {
      // Old webview: never hide the panel behind an observer that cannot fire.
      activate();
    } else {
      observer = new IntersectionObserver(
        entries => {
          if (entries.some(entry => entry.isIntersecting || entry.intersectionRatio > 0)) activate();
        },
        // Mount slightly before the block touches the edge so expanding a card
        // does not visibly pop from placeholder to content.
        { rootMargin: '96px 0px' },
      );
      observer.observe(el);
    }

    return () => {
      done = true;
      observer?.disconnect();
      for (const [name, listener] of registered) {
        const listeners = revealListeners.get(name);
        listeners?.delete(listener);
        if (listeners && listeners.size === 0) revealListeners.delete(name);
      }
    };
  }, [active, anchorKey]);

  if (active) {
    return (
      <LazyBoundary fallbackId={fallbackId}>
        <Suspense fallback={<SettingsPanelSkeleton id={fallbackId} />}>{children}</Suspense>
      </LazyBoundary>
    );
  }

  const button = (
    <button
      type="button"
      onClick={() => setActive(true)}
      className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground tap hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [.glass_&]:bg-white/5"
    >
      {label}
    </button>
  );

  if (fallbackId) {
    return (
      <section
        id={fallbackId}
        ref={node => {
          sentinelRef.current = node;
        }}
        data-settings-deferred=""
        className="rounded-lg border border-dashed border-border bg-card/60 p-5 [.glass_&]:rounded-xl [.glass_&]:bg-[hsl(var(--glass))]"
      >
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span data-setting-tip="">{t('settingsUi.deferred.sectionHint')}</span>
          {button}
        </div>
      </section>
    );
  }

  return (
    <div
      ref={node => {
        sentinelRef.current = node;
      }}
      data-settings-deferred=""
      className="flex flex-wrap items-center gap-2 rounded-md border border-dashed border-border/80 px-3 py-3 text-xs text-muted-foreground"
    >
      <span data-setting-tip="">{t('settingsUi.deferred.panelHint')}</span>
      {button}
    </div>
  );
}
