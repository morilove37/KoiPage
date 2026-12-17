import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { pinyinReadyVersion, subscribePinyinReady } from '@/lib/pinyin-search';
import { useLocation } from 'react-router-dom';
import { SectionNav } from '@/components/ui/section-nav';
import { useTranslate } from '@/lib/i18n';
import { settingsAnchorKey, settingsSectionKey } from './section-i18n';

import { GeometryIcon } from '@/components/ui/geometry-icon';
import {
  SECTION_GROUPS,
  SECTIONS,
  findSettingsSections,
  resolveSettingsSectionId,
  type SettingsSectionId,
} from './section-search';
import { findMatchedSubAnchors } from './section-anchors';
import { requestSettingsPanelReveal } from './lazy-panel';
import { shouldFocusSettingsSearch } from './settings-shortcut';

export type { SettingsSectionId } from './section-search';

const HIGHLIGHT_MS = 2400;

function destination(scroller: HTMLElement, target: HTMLElement) {
  const padding = parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0;
  const top = scroller.scrollTop + target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - padding;
  return Math.max(0, Math.min(top, scroller.scrollHeight - scroller.clientHeight));
}

function NavGroup({
  label,
  first = false,
  items,
  activeId,
  onSelect,
}: {
  label: string;
  first?: boolean;
  items: ReadonlyArray<{ id: SettingsSectionId; label: string }>;
  activeId: SettingsSectionId;
  onSelect: (id: SettingsSectionId) => void;
}) {
  const groupNavRef = useRef<HTMLElement>(null);
  return (
    <div data-nav-group className={first ? undefined : 'mt-2.5 border-t border-border/50 pt-2.5'}>
      <p className="mb-1 select-none px-2.5 text-[11px] font-medium tracking-wide text-muted-foreground/65">
        {label}
      </p>
      <SectionNav navRef={groupNavRef} label={label} items={items} activeId={activeId} onSelect={onSelect} />
    </div>
  );
}

/**
 * Vertical anchor navigation for the settings page.
 *
 * It sits next to the main sidebar and stays pinned while the main scroller
 * moves. Sections are grouped when browsing and flattened when searching.
 */
export function SettingsSectionNav() {
  const t = useTranslate();
  const { hash } = useLocation();
  const [activeId, setActiveId] = useState<SettingsSectionId>(SECTIONS[0].id);
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const pinyinReady = useSyncExternalStore(subscribePinyinReady, pinyinReadyVersion, () => 0);
  const trimmedQuery = query.trim();
  const results = useMemo(() => { void pinyinReady; return findSettingsSections(query); }, [query, pinyinReady]);
  const listRef = useRef<HTMLDivElement>(null);
  const searchNavRef = useRef<HTMLElement>(null);
  // Several short sections can share the same clamped scroll destination near
  // the bottom. Keep the clicked item selected until the user scrolls again.
  const jumpRef = useRef<{ id: string; sectionId: SettingsSectionId; top: number; settled: boolean } | null>(null);
  // Last search result may point at a block inside a merged card (e.g. 日志 →
  // 维护与诊断 › 运行日志与诊断包). Offer those as sub-entries while searching.
  const searchItems = useMemo(() => { void pinyinReady;
    if (!trimmedQuery) return [];
    const items: Array<{ id: string; label: string }> = [];
    for (const section of results) {
      items.push({ id: section.id, label: t(settingsSectionKey(section.id)) });
      for (const anchor of findMatchedSubAnchors(section.id, trimmedQuery).slice(0, 4)) {
        items.push({ id: anchor.id, label: `${t(settingsSectionKey(section.id))} › ${t(settingsAnchorKey(anchor.id))}` });
      }
    }
    return items;
  }, [results, trimmedQuery, t, pinyinReady]);
  // Target requested while its deferred panel was still a placeholder.
  const [pendingTarget, setPendingTarget] = useState<{ id: string; instant: boolean } | null>(null);
  const highlightedRef = useRef<HTMLElement | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  const clearHighlight = useCallback(() => {
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
    const previous = highlightedRef.current;
    if (previous) {
      delete previous.dataset.settingsHighlight;
      previous.style.outline = '';
      previous.style.outlineOffset = '';
      previous.style.borderRadius = '';
      previous.style.transition = '';
      highlightedRef.current = null;
    }
  }, []);
  useEffect(() => clearHighlight, [clearHighlight]);

  /** Briefly ring the matched block inside a merged card. */
  const flashAnchor = useCallback((anchorId: string) => {
    const sectionId = resolveSettingsSectionId(anchorId);
    if (!sectionId || sectionId === anchorId) return;
    const el = document.getElementById(anchorId);
    if (!el || el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return;
    clearHighlight();
    const previousStyle = {
      outline: el.style.outline,
      outlineOffset: el.style.outlineOffset,
      borderRadius: el.style.borderRadius,
      transition: el.style.transition,
    };
    el.dataset.settingsHighlight = 'true';
    el.style.outline = '2px solid hsl(var(--primary))';
    el.style.outlineOffset = '6px';
    el.style.borderRadius = previousStyle.borderRadius || '10px';
    el.style.transition = 'outline-color 600ms ease';
    highlightedRef.current = el;
    highlightTimerRef.current = window.setTimeout(() => {
      el.dataset.settingsHighlight = '';
      delete el.dataset.settingsHighlight;
      el.style.outline = previousStyle.outline;
      el.style.outlineOffset = previousStyle.outlineOffset;
      el.style.borderRadius = previousStyle.borderRadius;
      el.style.transition = previousStyle.transition;
      highlightedRef.current = null;
      highlightTimerRef.current = null;
    }, HIGHLIGHT_MS);
  }, [clearHighlight]);

  const applyScroll = useCallback((cleanId: string, sectionId: SettingsSectionId, instant: boolean): boolean => {
    const list = listRef.current;
    const scroller = list?.closest('main');
    const target = document.getElementById(cleanId) ?? document.getElementById(sectionId);
    if (!list || !scroller || !target) return false;
    const top = destination(scroller, target);
    jumpRef.current = { id: cleanId, sectionId, top, settled: Math.abs(scroller.scrollTop - top) <= 2 };
    setActiveId(sectionId);
    const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    scroller.scrollTo({
      top,
      behavior: instant || reduced ? 'instant' : 'smooth',
    });
    // `cleanId` may be an alias or a sub-anchor; only flash when the element
    // is a real block inside the resolved section card.
    if (cleanId !== sectionId && target.id === cleanId && !!document.getElementById(sectionId)) {
      flashAnchor(cleanId);
    }
    return true;
  }, [flashAnchor]);

  const scrollToTarget = useCallback((rawId: string, instant = false) => {
    const cleanId = rawId.replace(/^#/, '').trim();
    const sectionId = resolveSettingsSectionId(cleanId);
    if (!sectionId) return;
    // A placeholder can already have the requested id.
    requestSettingsPanelReveal(cleanId);
    if (applyScroll(cleanId, sectionId, instant)) {
      setPendingTarget(null);
      return;
    }
    // The block may live inside a deferred (React.lazy + IntersectionObserver)
    // panel that is still a placeholder. Ask it to load now and retry on
    // subsequent frames until its content mounts.
    setPendingTarget({ id: cleanId, instant });
  }, [applyScroll]);

  useEffect(() => {
    if (!pendingTarget) return;
    const sectionId = resolveSettingsSectionId(pendingTarget.id);
    if (!sectionId) return;
    let frame = 0;
    let tries = 0;
    let cancelled = false;
    const attempt = () => {
      if (cancelled) return;
      if (applyScroll(pendingTarget.id, sectionId, pendingTarget.instant)) {
        setPendingTarget(null);
        return;
      }
      if (++tries < 180) frame = requestAnimationFrame(attempt);
    };
    frame = requestAnimationFrame(attempt);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [pendingTarget, applyScroll]);

  // `/` (like GitHub search) focuses the settings search box from anywhere on
  // the page, unless the user is already typing in a field or a dialog is open.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!shouldFocusSettingsSearch(event, target)) return;
      const input = inputRef.current;
      if (!input) return;
      event.preventDefault();
      input.focus();
      input.select();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Only scroll the sidebar. scrollIntoView would also move the main pane.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const reveal = () => {
      const link = list.querySelector('a[aria-current]');
      if (!link) return;
      const row = link.getBoundingClientRect();
      const groupHeading = !link.previousElementSibling
        ? link.closest('[data-nav-group]')?.querySelector('p')?.getBoundingClientRect()
        : undefined;
      const topEdge = groupHeading ? Math.min(row.top, groupHeading.top) : row.top;
      const bounds = list.getBoundingClientRect();
      if (topEdge < bounds.top) list.scrollTop += topEdge - bounds.top;
      else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeId, query]);

  useEffect(() => {
    const list = listRef.current;
    const scroller = list?.closest('main');
    if (!list || !scroller) return;
    const content = scroller.querySelector('.section-page-header')?.parentElement;
    let frame = 0;

    const update = () => {
      frame = 0;
      const jump = jumpRef.current;
      if (jump) {
        // Lazy panels above the target can grow or replace their DOM nodes.
        const target = document.getElementById(jump.id) ?? document.getElementById(jump.sectionId);
        const nextTop = target ? destination(scroller, target) : jump.top;
        if (Math.abs(nextTop - jump.top) > 2) {
          jump.top = nextTop;
          jump.settled = true;
          scroller.scrollTo({ top: nextTop, behavior: 'instant' });
          return;
        }
        if (Math.abs(scroller.scrollTop - jump.top) <= 2) { jump.settled = true; return; }
        if (!jump.settled) return;
        jumpRef.current = null;
      }
      const maximum = scroller.scrollHeight - scroller.clientHeight;
      if (maximum > 1 && scroller.scrollTop >= maximum - 2) {
        const last = [...SECTIONS].reverse().find(item => document.getElementById(item.id));
        setActiveId(last?.id ?? SECTIONS[0].id);
        return;
      }
      // A section becomes current when it reaches the space below the title.
      const scrollPadding = parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0;
      const readingLine = scroller.getBoundingClientRect().top + scrollPadding;
      let next: SettingsSectionId = SECTIONS[0].id;
      SECTIONS.forEach(({ id }) => {
        const section = document.getElementById(id);
        if (section && section.getBoundingClientRect().top <= readingLine + 1) next = id;
      });
      setActiveId(next);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const resumeTracking = (event: Event) => {
      if (event.target instanceof Node && list.closest('aside')?.contains(event.target)) return;
      jumpRef.current = null;
      setPendingTarget(null);
      schedule();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) resumeTracking(event);
    };
    scroller.addEventListener('scroll', schedule, { passive: true });
    scroller.addEventListener('wheel', resumeTracking, { passive: true });
    scroller.addEventListener('touchstart', resumeTracking, { passive: true });
    scroller.addEventListener('pointerdown', resumeTracking, { passive: true });
    scroller.addEventListener('keydown', onKeyDown);
    const observer = new ResizeObserver(schedule);
    observer.observe(scroller);
    observer.observe(list);
    if (content) observer.observe(content);
    schedule();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      scroller.removeEventListener('scroll', schedule);
      scroller.removeEventListener('wheel', resumeTracking);
      scroller.removeEventListener('touchstart', resumeTracking);
      scroller.removeEventListener('pointerdown', resumeTracking);
      scroller.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  useEffect(() => {
    if (!hash) return;
    const frame = requestAnimationFrame(() => scrollToTarget(hash, true));
    return () => cancelAnimationFrame(frame);
  }, [hash, scrollToTarget]);

  useEffect(() => {
    const onHashChange = () => {
      if (window.location.hash) scrollToTarget(window.location.hash);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [scrollToTarget]);

  function goTo(id: string) {
    scrollToTarget(id);
  }

  function clearSearch() {
    setQuery('');
    inputRef.current?.focus();
  }

  const browsingGroups = useMemo(
    () => SECTION_GROUPS.map(group => ({
      id: group.id,
      label: t(`settingsUi.group.${group.id}`),
      items: SECTIONS.filter(section => section.group === group.id).map(section => ({
        id: section.id,
        label: t(settingsSectionKey(section.id)),
      })),
    })),
    [t],
  );

  return (
    <div className="settings-section-nav flex min-h-0 flex-col gap-2.5">
      <div className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background/60 pl-2.5 pr-1 text-muted-foreground focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20 [.glass_&]:border-glass-border [.glass_&]:bg-white/10 [.glass_&]:backdrop-blur-md">
        <GeometryIcon name="search" className="size-3.5 shrink-0" />
        <input ref={inputRef} value={query} placeholder={t('settingsUi.nav.searchPlaceholder')} aria-label={t('settingsUi.nav.searchAria')}
          aria-keyshortcuts="/"
          title={t('settingsUi.nav.searchTitle')}
          className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape' && query) {
              event.stopPropagation();
              clearSearch();
            } else if (event.key === 'Enter' && searchItems.length) {
              event.preventDefault();
              goTo(searchItems[0].id);
            } else if (event.key === 'ArrowDown' && searchItems.length) {
              event.preventDefault();
              listRef.current?.querySelector('a')?.focus();
            }
          }} />
        {query ? (
          <button type="button" aria-label={t('settingsUi.nav.clearAria')} title={t('settingsUi.nav.clearTitle')} onClick={clearSearch}
            className="grid size-6 place-items-center rounded-md hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            <GeometryIcon name="close" className="size-4" />
          </button>
        ) : (
          <kbd aria-hidden="true" className="mr-1 hidden shrink-0 rounded border border-border px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground lg:inline-block">/</kbd>
        )}
      </div>
      {trimmedQuery && searchItems.length > 0 && (
        <p className="px-1 text-xs text-muted-foreground">{t('settingsUi.nav.resultHint', { count: searchItems.length })}</p>
      )}
      <div ref={listRef} className="min-h-0 overflow-y-auto overscroll-contain pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          clearSearch();
          return;
        }
        if (!(event.target instanceof HTMLAnchorElement)) return;
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault();
          const links = Array.from(listRef.current?.querySelectorAll<HTMLAnchorElement>('a') ?? []);
          const currentIndex = links.indexOf(event.target);
          if (currentIndex < 0) return;
          if (event.key === 'ArrowDown') {
            links[currentIndex + 1]?.focus();
          } else if (currentIndex === 0) {
            inputRef.current?.focus();
          } else {
            links[currentIndex - 1]?.focus();
          }
        }
      }}>
        {trimmedQuery ? (
          <SectionNav
            navRef={searchNavRef}
            label={t('settingsUi.nav.searchResultsLabel')}
            items={searchItems}
            activeId={searchItems.some(item => item.id === activeId) ? activeId : searchItems[0]?.id ?? activeId}
            onSelect={goTo}
          />
        ) : (
          <div className="flex flex-col">
            {browsingGroups.map((group, index) => (
              <NavGroup
                key={group.id}
                label={group.label}
                first={index === 0}
                items={group.items}
                activeId={activeId}
                onSelect={goTo}
              />
            ))}
          </div>
        )}
        <div role="status" className={searchItems.length ? 'sr-only' : 'px-2 py-4 text-center text-xs text-muted-foreground'}>
          {searchItems.length ? (trimmedQuery && t('settingsUi.nav.foundResults', { count: searchItems.length })) : (
            <div className="flex flex-col items-center gap-2">
              <GeometryIcon name="search" className="size-5" />
              <span>{t('settingsUi.nav.noMatch')}</span>
              <button type="button" onClick={clearSearch} className="rounded-md px-2 py-1.5 font-medium text-primary hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring">
                {t('settingsUi.nav.showAll')}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
