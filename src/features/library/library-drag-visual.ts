import { projectedIndex } from './manual-order';

export interface SortDropTarget {
  index: number;
  after: boolean;
}

/** Hit the original slots. Translated cards never change the insertion thresholds. */
export function sortDropTarget(area: HTMLElement, x: number, y: number): SortDropTarget | null {
  const hit = document.elementFromPoint(x, y);
  if (!area.contains(hit)) return null;
  let slot = hit?.closest<HTMLElement>('[data-library-sort-slot]');
  let rect = slot?.getBoundingClientRect();
  if (hit === area && !slot) {
    // The gap belongs to the two adjacent halves of the grid cells.
    let nearest = 8;
    for (const child of area.querySelectorAll<HTMLElement>(':scope > [data-library-sort-slot]')) {
      const bounds = child.getBoundingClientRect();
      const distance = Math.hypot(
        Math.max(0, bounds.left - x, x - bounds.right),
        Math.max(0, bounds.top - y, y - bounds.bottom),
      );
      if (distance > nearest) continue;
      nearest = distance;
      slot = child;
      rect = bounds;
    }
  }
  if (!slot || !rect) return null;
  const after = area.dataset.librarySortArea === 'list'
    ? y >= rect.top + rect.height / 2
    : x >= rect.left + rect.width / 2;
  return { index: Number(slot.dataset.librarySortSlot), after };
}

/** A fixed copy follows the pointer even if scrolling unmounts the original card. */
export function liftLibraryEntry(area: HTMLElement, entry: HTMLElement, x: number, y: number) {
  const bounds = (entry.parentElement ?? entry).getBoundingClientRect();
  const grabX = x - bounds.left;
  const grabY = y - bounds.top;
  const preview = document.createElement('div');
  preview.className = 'library-sort-preview';
  preview.dataset.layout = area.dataset.librarySortArea;
  preview.setAttribute('aria-hidden', 'true');
  preview.inert = true;
  preview.style.width = `${bounds.width}px`;
  preview.style.height = `${bounds.height}px`;

  const copy = entry.cloneNode(true) as HTMLElement;
  copy.removeAttribute('data-game-entry');
  copy.removeAttribute('data-game-context-trigger');
  copy.style.transformOrigin = `${grabX}px ${grabY}px`;
  preview.append(copy);

  const transformAt = (left: number, top: number) => `translate3d(${left}px, ${top}px, 0)`;
  const move = (clientX: number, clientY: number) => {
    preview.style.transform = transformAt(clientX - grabX, clientY - grabY);
  };
  move(x, y);
  document.body.append(preview);
  area.dataset.librarySorting = '';

  let affected = new Set<HTMLElement>();
  const clearSlot = (slot: HTMLElement) => {
    delete slot.dataset.librarySortSource;
    delete slot.dataset.librarySortGap;
    delete slot.dataset.librarySortOffscreen;
    slot.style.removeProperty('--library-sort-offset');
  };

  const project = (from: number, to: number) => {
    const slots = new Map(Array.from(
      area.querySelectorAll<HTMLElement>(':scope > [data-library-sort-slot]'),
      slot => [Number(slot.dataset.librarySortSlot), slot],
    ));
    const next = new Map<HTMLElement, { offset?: string; offscreen?: boolean }>();
    for (const [index, slot] of slots) {
      const projected = projectedIndex(index, from, to);
      if (index === projected || index === from) continue;
      const destination = slots.get(projected);
      if (!destination) {
        next.set(slot, { offscreen: true });
        continue;
      }
      const start = slot.getBoundingClientRect();
      const end = destination.getBoundingClientRect();
      next.set(slot, { offset: `${end.left - start.left}px ${end.top - start.top}px` });
    }
    affected.forEach(clearSlot);
    affected = new Set(next.keys());
    for (const [slot, { offset, offscreen }] of next) {
      if (offset) slot.style.setProperty('--library-sort-offset', offset);
      if (offscreen) slot.dataset.librarySortOffscreen = '';
    }
    const source = slots.get(from);
    const gap = slots.get(to);
    if (source) {
      source.dataset.librarySortSource = '';
      affected.add(source);
    }
    if (gap) {
      gap.dataset.librarySortGap = '';
      affected.add(gap);
    }
  };

  const settle = async (index: number) => {
    const slot = area.querySelector<HTMLElement>(`[data-library-sort-slot="${index}"]`);
    if (!slot) return;
    const target = slot.getBoundingClientRect();
    const restingTransform = transformAt(target.left, target.top);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      preview.style.transform = restingTransform;
      return;
    }
    const options = { duration: 170, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' } as const;
    copy.animate([{ transform: getComputedStyle(copy).transform }, { transform: 'none' }], options);
    const motion = preview.animate(
      [{ transform: preview.style.transform }, { transform: restingTransform }],
      options,
    );
    await motion.finished.catch(() => {});
  };

  return {
    move,
    project,
    settle,
    destroy() {
      affected.forEach(clearSlot);
      delete area.dataset.librarySorting;
      for (const animation of preview.getAnimations({ subtree: true })) animation.cancel();
      preview.remove();
    },
  };
}
