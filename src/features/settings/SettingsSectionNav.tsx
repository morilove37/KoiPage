import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { SectionNav } from '@/components/ui/section-nav';

import { GeometryIcon } from '@/components/ui/geometry-icon';
import { SECTIONS, findSettingsSections, type SettingsSectionId } from './section-search';

export type { SettingsSectionId } from './section-search';

/**
 * Vertical anchor navigation for the settings page.
 *
 * It sits next to the main sidebar
 * and stays pinned while the main scroller moves. Tracking remains anchored to
 * the app's `main` scroller, including async resizing.
 */
export function SettingsSectionNav() {
  const [activeId, setActiveId] = useState<SettingsSectionId>(SECTIONS[0].id);
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const results = findSettingsSections(query);
  const navRef = useRef<HTMLElement>(null);
  // Several short sections can share the same clamped scroll destination near
  // the bottom. Keep the clicked item selected until the user scrolls again.
  const jumpRef = useRef<{ top: number; settled: boolean } | null>(null);

  // Only scroll the sidebar. scrollIntoView would also move the main pane.
  useLayoutEffect(() => {
    const nav = navRef.current;
    const list = nav?.parentElement;
    if (!nav || !list) return;
    const reveal = () => {
      const link = nav.querySelector('a[aria-current]');
      if (!link) return;
      const row = link.getBoundingClientRect();
      const bounds = list.getBoundingClientRect();
      if (row.top < bounds.top) list.scrollTop += row.top - bounds.top;
      else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeId, query]);

  useEffect(() => {
    const nav = navRef.current;
    const scroller = nav?.closest('main');
    if (!nav || !scroller) return;
    const sections = SECTIONS.map(item => document.getElementById(item.id));
    let frame = 0;

    const update = () => {
      frame = 0;
      const jump = jumpRef.current;
      if (jump) {
        if (Math.abs(scroller.scrollTop - jump.top) <= 2) { jump.settled = true; return; }
        if (!jump.settled) return;
        jumpRef.current = null;
      }
      const maximum = scroller.scrollHeight - scroller.clientHeight;
      if (maximum > 1 && scroller.scrollTop >= maximum - 2) {
        setActiveId(SECTIONS[SECTIONS.length - 1].id);
        return;
      }
      // A section becomes current when it reaches the space below the title.
      const readingLine = scroller.getBoundingClientRect().top + parseFloat(getComputedStyle(scroller).scrollPaddingTop);
      let next: SettingsSectionId = SECTIONS[0].id;
      sections.forEach((section, index) => {
        if (section && section.getBoundingClientRect().top <= readingLine + 1) next = SECTIONS[index].id;
      });
      setActiveId(next);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const resumeTracking = (event: Event) => {
      if (event.target instanceof Node && nav.closest('aside')?.contains(event.target)) return;
      jumpRef.current = null;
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
    observer.observe(nav);
    sections.forEach(section => { if (section) observer.observe(section); });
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

  function goTo(id: SettingsSectionId) {
    const nav = navRef.current;
    const scroller = nav?.closest('main');
    const section = document.getElementById(id);
    if (!nav || !scroller || !section) return;
    const desired = scroller.scrollTop + section.getBoundingClientRect().top - scroller.getBoundingClientRect().top - parseFloat(getComputedStyle(scroller).scrollPaddingTop);
    const top = Math.max(0, Math.min(desired, scroller.scrollHeight - scroller.clientHeight));
    jumpRef.current = { top, settled: Math.abs(scroller.scrollTop - top) <= 2 };
    setActiveId(id);
    scroller.scrollTo({ top, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }

  function clearSearch() {
    setQuery('');
    inputRef.current?.focus();
  }

  return (
    <div className="flex min-h-0 flex-col gap-2">
      <div className="flex h-9 shrink-0 items-center gap-1 rounded-lg border border-border bg-background/60 pl-2 pr-1 text-muted-foreground focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20">
        <GeometryIcon name="search" className="size-4" />
        <input ref={inputRef} value={query} placeholder="搜索设置" aria-label="搜索设置分区"
          className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape' && query) {
              event.stopPropagation();
              clearSearch();
            } else if (event.key === 'Enter' && results.length) {
              event.preventDefault();
              goTo(results[0].id);
            } else if (event.key === 'ArrowDown' && results.length) {
              event.preventDefault();
              navRef.current?.querySelector('a')?.focus();
            }
          }} />
        {query && (
          <button type="button" aria-label="清空搜索" title="清空搜索 (Esc)" onClick={clearSearch}
            className="grid size-6 place-items-center rounded-md hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            <GeometryIcon name="close" className="size-4" />
          </button>
        )}
      </div>
      {query.trim() && results.length > 0 && (
        <p className="px-1 text-xs text-muted-foreground">{results.length} 个分区 · ↑↓ 选择 · 回车跳转</p>
      )}
      <div className="min-h-0 overflow-y-auto overscroll-contain" onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          clearSearch();
          return;
        }
        if (!(event.target instanceof HTMLAnchorElement)) return;
        const link = event.target;
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault();
          const next = event.key === 'ArrowUp' ? link.previousElementSibling : link.nextElementSibling;
          if (next instanceof HTMLAnchorElement) next.focus();
          else if (event.key === 'ArrowUp') inputRef.current?.focus();
        }
      }}>
        <SectionNav navRef={navRef} label="设置分区导航" items={results} activeId={activeId} onSelect={goTo} />
        <div role="status" className={results.length ? 'sr-only' : 'px-2 py-4 text-center text-xs text-muted-foreground'}>
          {results.length ? (query && `找到 ${results.length} 个分区`) : (
            <div className="flex flex-col items-center gap-2">
              <GeometryIcon name="search" className="size-5" />
              <span>未找到匹配的分区</span>
              <button type="button" onClick={clearSearch} className="rounded-md px-2 py-1.5 font-medium text-primary hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring">
                显示全部设置
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
