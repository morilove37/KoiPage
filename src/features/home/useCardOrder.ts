import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { flushSync } from 'react-dom';
import { defaultOrder, exchangeCards, layoutKey, readOrder, type HomeCardId } from './card-preferences';

const selector = '[data-home-card]';

export function useCardOrder(onDragStart?: () => void) {
  const [order, setOrder] = useState(() => {
    try { return readOrder(localStorage.getItem(layoutKey)); }
    catch { return defaultOrder; }
  });
  const cancel = useRef<(() => void) | null>(null);
  const onDragStartRef = useRef(onDragStart);
  onDragStartRef.current = onDragStart;
  useEffect(() => () => cancel.current?.(), []);

  function save(next: HomeCardId[]) {
    setOrder(next);
    try { localStorage.setItem(layoutKey, JSON.stringify(next)); }
    catch { /* Keep the current session usable without storage. */ }
  }

  function start(event: ReactPointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || cancel.current) return;
    const root = event.currentTarget;
    const target = event.target as Element;
    const source = target.closest<HTMLElement>(selector);
    if (!source || !root.contains(source)) return;
    const control = target.closest('button, input, textarea, a, select, label, [role="button"], [contenteditable], [role="slider"]');
    if (control && control !== source) return;

    const { clientX, clientY, pointerId } = event;
    const scroll = root.closest<HTMLElement>('.app-page');
    const controller = new AbortController();
    const options = { signal: controller.signal };
    let x = clientX, y = clientY, frame = 0;
    let origin: DOMRect | undefined;
    let destination: HTMLElement | null = null;
    let initialScroll = 0;

    function draw() {
      if (!origin) return;
      if (scroll) {
        const bounds = scroll.getBoundingClientRect();
        const speed = Math.max(0, y - bounds.bottom + 52) - Math.max(0, bounds.top + 52 - y);
        if (speed) scroll.scrollTop += Math.max(-18, Math.min(18, speed / 3));
      }
      source!.style.translate = `${x - clientX}px ${y - clientY + (scroll?.scrollTop ?? 0) - initialScroll}px`;
      const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>(selector);
      const next = hit && root.contains(hit) && hit !== source && hit.hasAttribute('data-stat') === source!.hasAttribute('data-stat') ? hit : null;
      if (next !== destination) {
        destination?.classList.remove('home-drop');
        destination = next;
        destination?.classList.add('home-drop');
      }
    }

    function tick() {
      draw();
      frame = requestAnimationFrame(tick);
    }

    function move(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;
      x = e.clientX;
      y = e.clientY;
      if (origin || Math.hypot(x - clientX, y - clientY) < 6) return;
      origin = source!.getBoundingClientRect();
      initialScroll = scroll?.scrollTop ?? 0;
      root.setPointerCapture(pointerId);
      root.classList.add('home-sorting');
      source!.classList.add('home-lift');
      onDragStartRef.current?.();
      tick();
    }

    function finish(commit = false) {
      controller.abort();
      cancel.current = null;
      cancelAnimationFrame(frame);
      if (!origin) return;
      if (root.hasPointerCapture(pointerId)) root.releasePointerCapture(pointerId);
      const cards = () => Array.from(root.querySelectorAll<HTMLElement>(selector));
      const before = new Map(cards().map(el => [el.dataset.homeCard, el.getBoundingClientRect()]));
      source!.style.removeProperty('translate');
      source!.classList.remove('home-lift');
      root.classList.remove('home-sorting');
      destination?.classList.remove('home-drop');
      if (commit && destination) {
        const next = exchangeCards(order, source!.dataset.homeCard!, destination.dataset.homeCard!);
        flushSync(() => save(next));
      }
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      for (const el of cards()) {
        const old = before.get(el.dataset.homeCard);
        const rect = el.getBoundingClientRect();
        if (!old?.width || !rect.width) continue;
        const dx = old.left - rect.left, dy = old.top - rect.top;
        if (!dx && !dy && old.width === rect.width) continue;
        el.animate([
          { transformOrigin: 'top left', transform: `translate(${dx}px, ${dy}px) scale(${old.width / rect.width}, ${old.height / rect.height})` },
          { transformOrigin: 'top left', transform: 'none' },
        ], { duration: 310, easing: 'cubic-bezier(.2,.85,.22,1)' });
      }
    }

    cancel.current = () => finish();
    window.addEventListener('pointermove', move, options);
    window.addEventListener('pointerup', e => {
      if (e.pointerId !== pointerId) return;
      x = e.clientX;
      y = e.clientY;
      draw();
      finish(true);
    }, options);
    window.addEventListener('dragstart', e => e.preventDefault(), options);
    window.addEventListener('pointercancel', cancel.current, options);
    window.addEventListener('blur', cancel.current, options);
    window.addEventListener('keydown', e => { if (e.key === 'Escape') finish(); }, options);
  }

  return { order, start, changed: order.some((id, i) => id !== defaultOrder[i]), reset: () => save(defaultOrder) };
}
