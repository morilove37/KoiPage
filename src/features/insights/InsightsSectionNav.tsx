import { useEffect, useRef, useState } from 'react';
import { SectionNav } from '@/components/ui/section-nav';

/**
 * 游玩回顾页的同页分区。顺序即视觉顺序，`InsightsPage` 里每个 `Panel` 的
 * `id` 必须与这里的字面量一致 —— 锚点跳转和滚动跟踪都靠 `getElementById`。
 */
export const INSIGHTS_SECTIONS = [
  { id: 'insights-streak', label: '连续游玩' },
  { id: 'insights-period', label: '环比' },
  { id: 'insights-calendar', label: '游玩日历' },
  { id: 'insights-recap', label: '年度回顾' },
  { id: 'insights-society', label: '厂商档案' },
] as const;

export type InsightsSectionId = typeof INSIGHTS_SECTIONS[number]['id'];

/** 页头（标题 + 本导航）是 sticky 的，跳转要停在它下面。 */
const HEADER_SELECTOR = '[data-insights-header]';
const GAP = 8;

/**
 * 分区顶部的安全距离。
 *
 * 设置页/工具页靠 `main { scroll-padding-top }` 把标题栏让开；本页的 sticky
 * 页头比那条规则更高（多了一行导航），所以取两者较大值，并在 `goTo` 里用同一
 * 个函数，保证「点哪停哪」和「滚到哪算哪」用的是同一个基准线。
 */
function stickyOffset(scroller: HTMLElement): number {
  const padding = Number.parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0;
  const height = scroller.querySelector<HTMLElement>(HEADER_SELECTOR)?.getBoundingClientRect().height ?? 0;
  return Math.max(padding, height > 0 ? height + GAP : 0);
}

/**
 * 页头下方的横向锚点导航。
 *
 * 跟踪逻辑与 `SettingsSectionNav` / `ToolsSectionNav` 保持一致：读的是应用外壳
 * 的 `main` 滚动容器，异步变高（区块从骨架换成真实内容、厂商列表展开）也跟得
 * 上；短区块挤在底部时先保留点击项，等用户自己滚动再恢复跟踪。
 */
export function InsightsSectionNav() {
  const [activeId, setActiveId] = useState<InsightsSectionId>(INSIGHTS_SECTIONS[0].id);
  const navRef = useRef<HTMLElement>(null);
  // Short sections can share the same clamped destination near the bottom; keep
  // the clicked item selected until the user scrolls again.
  const jumpRef = useRef<{ top: number; settled: boolean } | null>(null);

  useEffect(() => {
    const nav = navRef.current;
    const scroller = nav?.closest('main');
    if (!nav || !scroller) return;
    const sections = INSIGHTS_SECTIONS.map(item => document.getElementById(item.id));
    const header = scroller.querySelector<HTMLElement>(HEADER_SELECTOR);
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
        setActiveId(INSIGHTS_SECTIONS[INSIGHTS_SECTIONS.length - 1].id);
        return;
      }
      // A section becomes current when it reaches the space below the header.
      const readingLine = scroller.getBoundingClientRect().top + stickyOffset(scroller);
      let next: InsightsSectionId = INSIGHTS_SECTIONS[0].id;
      sections.forEach((section, index) => {
        if (section && section.getBoundingClientRect().top <= readingLine + 1) next = INSIGHTS_SECTIONS[index].id;
      });
      setActiveId(next);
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
    observer.observe(nav);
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
  }, []);

  function goTo(id: InsightsSectionId) {
    const nav = navRef.current;
    const scroller = nav?.closest('main');
    const section = document.getElementById(id);
    if (!nav || !scroller || !section) return;
    const desired = scroller.scrollTop + section.getBoundingClientRect().top - scroller.getBoundingClientRect().top - stickyOffset(scroller);
    const top = Math.max(0, Math.min(desired, scroller.scrollHeight - scroller.clientHeight));
    jumpRef.current = { top, settled: Math.abs(scroller.scrollTop - top) <= 2 };
    setActiveId(id);
    scroller.scrollTo({ top, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }

  return (
    <SectionNav navRef={navRef} label="游玩回顾分区导航" items={INSIGHTS_SECTIONS} activeId={activeId} onSelect={goTo} />
  );
}

export default InsightsSectionNav;
