import { useEffect, useRef } from 'react';
import { SectionNav } from '@/components/ui/section-nav';

/** Every in-page block the profile can jump to. */
export type ProfileSectionId = 'friend-library' | 'friend-history' | 'friend-overlap';

export interface ProfileSectionItem {
  id: ProfileSectionId;
  label: string;
}

/** Breathing room between the sticky header's lower edge and the anchored block. */
const GAP = 8;

/**
 * Horizontal restyling of the shared `.section-nav` list.
 *
 * `.section-nav` itself is a plain (unlayered) rule in `src/index.css` for the
 * settings/tools sidebars, so it outranks `@layer utilities`. Everything that
 * collides with it is therefore marked important here, and every selector is
 * scoped to this wrapper: the sidebars keep their column layout and the bar
 * that travels down the row list. A row index cannot describe the varying width
 * of these labels, so the vertical bar is removed and each entry draws its own
 * underline instead.
 */
const horizontalNav = [
  'relative rounded-lg border border-border bg-card/70 p-1',
  '[.glass_&]:border-[hsl(var(--glass-border))] [.glass_&]:bg-[hsl(var(--glass-soft))] [.glass_&]:backdrop-blur-sm',
  // Row grid -> single scrolling line.
  '[&_.section-nav]:!flex [&_.section-nav]:items-center [&_.section-nav]:!gap-1',
  '[&_.section-nav]:overflow-x-auto [&_.section-nav]:overscroll-x-contain',
  '[&_.section-nav]:[scrollbar-width:none] [&_.section-nav::-webkit-scrollbar]:hidden',
  '[&_.section-nav::after]:!hidden',
  // Entries: fixed row height, no shrink, underline slot.
  '[&_.section-nav_a]:relative [&_.section-nav_a]:!h-9 [&_.section-nav_a]:!shrink-0',
  '[&_.section-nav_a]:whitespace-nowrap [&_.section-nav_a]:!px-3',
  '[&_.section-nav_a::after]:absolute [&_.section-nav_a::after]:inset-x-3',
  '[&_.section-nav_a::after]:bottom-0 [&_.section-nav_a::after]:h-0.5',
  '[&_.section-nav_a::after]:rounded-full [&_.section-nav_a::after]:bg-transparent',
  "[&_.section-nav_a::after]:content-[''] [&_.section-nav_a::after]:transition-colors",
  // The active entry keeps the primary text colour but swaps the pill for the underline.
  '[&_.section-nav_a[aria-current]]:!bg-transparent [&_.section-nav_a[aria-current]]:!text-primary',
  '[&_.section-nav_a[aria-current]::after]:!bg-primary',
  'motion-reduce:[&_.section-nav_a::after]:transition-none',
].join(' ');

/**
 * How much of the viewport the sticky page header already covers.
 *
 * The app scroller (`main`) may declare `scroll-padding-top`, but this page's
 * bar is a plain `.page-header` rather than the `.section-page-header` the
 * stylesheet keys the padding off, so the padding alone is often `0px`. Measure
 * the bar instead and keep whichever reservation is larger: an anchor then lands
 * directly under the bar instead of behind it.
 */
function stickyOffset(scroller: HTMLElement, header: HTMLElement | null | undefined) {
  const padding = Number.parseFloat(getComputedStyle(scroller).scrollPaddingTop);
  const covered = header?.getBoundingClientRect().height ?? 0;
  return Math.max(Number.isFinite(padding) ? padding : 0, covered > 0 ? covered + GAP : 0);
}

/**
 * Horizontal anchor navigation inside the sticky profile header.
 *
 * Reuses {@link SectionNav} for the list itself and mirrors the settings/tools
 * tracking: the app's `main` is the only scroller, so scroll position is read
 * against the space below the sticky header.
 *
 * The entry list is supplied by the page, which only includes blocks that
 * actually render, so a shared-library entry can never point at nothing.
 */
export function ProfileSectionNav({ items, activeId, label, onActiveChange }: {
  items: ReadonlyArray<ProfileSectionItem>;
  activeId: ProfileSectionId;
  label: string;
  onActiveChange: (id: ProfileSectionId) => void;
}) {
  const navRef = useRef<HTMLElement>(null);
  // Short blocks can share the same clamped destination near the bottom; keep
  // the clicked entry selected until the user scrolls again.
  const jumpRef = useRef<{ top: number; settled: boolean } | null>(null);
  const key = items.map(item => item.id).join(',');

  useEffect(() => {
    const nav = navRef.current;
    const scroller = nav?.closest('main');
    if (!nav || !scroller) return;
    const header = nav.closest<HTMLElement>('[data-profile-sticky-header]');
    const ids = key ? (key.split(',') as ProfileSectionId[]) : [];
    if (!ids.length) return;
    const sections = ids.map(id => document.getElementById(id));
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
        onActiveChange(ids[ids.length - 1]);
        return;
      }
      const readingLine = scroller.getBoundingClientRect().top + stickyOffset(scroller, header) + 1;
      let next = ids[0];
      sections.forEach((section, index) => {
        if (section && section.getBoundingClientRect().top <= readingLine) next = ids[index];
      });
      onActiveChange(next);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const resumeTracking = () => { jumpRef.current = null; schedule(); };
    const onKeyDown = (event: KeyboardEvent) => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) resumeTracking();
    };
    scroller.addEventListener('scroll', schedule, { passive: true });
    scroller.addEventListener('wheel', resumeTracking, { passive: true });
    scroller.addEventListener('touchstart', resumeTracking, { passive: true });
    scroller.addEventListener('pointerdown', resumeTracking, { passive: true });
    scroller.addEventListener('keydown', onKeyDown);
    const observer = new ResizeObserver(schedule);
    observer.observe(scroller);
    if (header) observer.observe(header);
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
  }, [key, onActiveChange]);

  function goTo(id: ProfileSectionId) {
    const nav = navRef.current;
    const scroller = nav?.closest('main');
    const section = document.getElementById(id);
    if (!nav || !scroller || !section) return;
    const header = nav.closest<HTMLElement>('[data-profile-sticky-header]');
    const desired = scroller.scrollTop + section.getBoundingClientRect().top
      - scroller.getBoundingClientRect().top - stickyOffset(scroller, header);
    const top = Math.max(0, Math.min(desired, scroller.scrollHeight - scroller.clientHeight));
    jumpRef.current = { top, settled: Math.abs(scroller.scrollTop - top) <= 2 };
    onActiveChange(id);
    scroller.scrollTo({ top, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }

  return <div data-profile-section-nav className={horizontalNav}>
    <SectionNav navRef={navRef} label={label} items={items} activeId={activeId} onSelect={goTo} />
  </div>;
}
