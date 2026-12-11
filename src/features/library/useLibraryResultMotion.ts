import { useCallback, useLayoutEffect, useRef } from 'react';
import type { PointerEvent, RefObject } from 'react';
import { flushSync } from 'react-dom';

const motionOptions = { duration: 210, easing: 'cubic-bezier(0.22, 0.8, 0.2, 1)' };

function visibleEntries(root: HTMLElement, viewport: DOMRect, contentTop: number) {
  const entries = new Map<string, { element: HTMLElement; bounds: DOMRect }>();
  root.querySelectorAll<HTMLElement>('[data-game-entry]').forEach(element => {
    const id = element.dataset.gameEntry;
    const bounds = element.getBoundingClientRect();
    if (id && bounds.height && bounds.bottom > contentTop && bounds.top < viewport.bottom) {
      entries.set(id, { element, bounds });
    }
  });
  return entries;
}

export function useLibraryResultMotion(rootRef: RefObject<HTMLDivElement>, scrollScope: string) {
  const running = useRef(new Set<Animation>());
  const leavingLayer = useRef<HTMLDivElement | null>(null);
  const heldPress = useRef<AbortController | null>(null);

  const stop = useCallback(() => {
    heldPress.current?.abort();
    heldPress.current = null;
    running.current.forEach(animation => animation.cancel());
    running.current.clear();
    leavingLayer.current?.remove();
    leavingLayer.current = null;
  }, []);
  useLayoutEffect(() => stop, [scrollScope, stop]);

  const holdResultMotion = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (heldPress.current || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
    const entry = event.target.closest('[data-game-entry]');
    const moving = entry?.getAnimations?.().find(animation => animation.id === 'library-result-move' && animation.playState === 'running');
    if (!moving) return;

    // Keep a moving card under the pointer until the browser dispatches its click.
    moving.pause();
    const press = new AbortController();
    const pointerId = event.pointerId;
    heldPress.current = press;
    const resume = () => {
      press.abort();
      if (heldPress.current === press) heldPress.current = null;
      requestAnimationFrame(() => {
        if (running.current.has(moving)) moving.play();
      });
    };
    const release = (pointer: globalThis.PointerEvent) => {
      if (pointer.pointerId === pointerId) resume();
    };
    window.addEventListener('pointerup', release, { signal: press.signal, capture: true });
    window.addEventListener('pointercancel', release, { signal: press.signal, capture: true });
    window.addEventListener('blur', resume, { signal: press.signal, once: true });
  }, []);

  const animateResults = useCallback((change: () => void) => {
    const root = rootRef.current;
    const main = root?.closest('main');
    if (!root || !main || typeof main.animate !== 'function' || root.querySelector('[data-library-sorting]')
        || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      stop();
      change();
      return;
    }

    const viewport = main.getBoundingClientRect();
    const contentTop = Math.min(viewport.bottom, Math.max(viewport.top, root.querySelector('header')?.getBoundingClientRect().bottom ?? viewport.top));
    const previous = visibleEntries(root, viewport, contentTop);
    stop();
    flushSync(change);
    const next = visibleEntries(root, viewport, contentTop);

    const track = (animation: Animation) => {
      running.current.add(animation);
      const forget = () => running.current.delete(animation);
      void animation.finished.then(forget, forget);
    };
    next.forEach(({ element, bounds }, id) => {
      const prior = previous.get(id)?.bounds;
      if (prior) {
        const x = prior.left - bounds.left;
        const y = prior.top - bounds.top;
        const distance = Math.hypot(x, y);
        if (distance < 1) return;
        if (distance < 300) {
          track(element.animate([{ translate: `${x}px ${y}px` }, { translate: 'none' }], { ...motionOptions, id: 'library-result-move' }));
          return;
        }
      }
      track(element.animate([{ opacity: 0.3, translate: '0 4px' }, { opacity: 1, translate: 'none' }], { ...motionOptions, id: 'library-result-enter' }));
    });

    const removed = Array.from(previous).filter(([id]) => !next.has(id));
    if (!removed.length || contentTop >= viewport.bottom) return;
    // Copies are only visual. The real results and tab order are updated immediately.
    const layer = document.createElement('div');
    layer.inert = true;
    layer.setAttribute('aria-hidden', 'true');
    layer.dataset.libraryResultExit = '';
    Object.assign(layer.style, {
      position: 'fixed', overflow: 'hidden', pointerEvents: 'none', zIndex: '25',
      left: `${viewport.left}px`, top: `${contentTop}px`, width: `${viewport.width}px`, height: `${viewport.bottom - contentTop}px`,
    });
    for (const [, { element, bounds }] of removed) {
      const copy = element.cloneNode(true) as HTMLElement;
      copy.removeAttribute('data-game-entry');
      copy.removeAttribute('data-game-context-trigger');
      copy.removeAttribute('id');
      copy.querySelectorAll('[id]').forEach(child => child.removeAttribute('id'));
      Object.assign(copy.style, {
        position: 'absolute', transform: 'none', translate: 'none',
        left: `${bounds.left - viewport.left}px`, top: `${bounds.top - contentTop}px`, width: `${bounds.width}px`, height: `${bounds.height}px`,
      });
      layer.append(copy);
    }
    (root.closest('#root') ?? document.body).append(layer);
    leavingLayer.current = layer;
    const exit = layer.animate([{ opacity: 0.75 }, { opacity: 0 }], { duration: 120, easing: 'ease-out', id: 'library-result-leave' });
    track(exit);
    const removeLayer = () => {
      layer.remove();
      if (leavingLayer.current === layer) leavingLayer.current = null;
    };
    void exit.finished.then(removeLayer, removeLayer);
  }, [rootRef, stop]);

  return { animateResults, holdResultMotion, stopResultMotion: stop };
}
