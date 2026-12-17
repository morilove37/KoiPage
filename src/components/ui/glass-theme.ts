import { useSyncExternalStore } from "react";

import { GLASS_CLASS } from "@/lib/theme";

/**
 * 液态玻璃主题是否激活（共享的单例外部 store）。
 *
 * 为什么不用每组件一份 `MutationObserver`：Select / MultiSelect / 浮层菜单 /
 * SearchSuggestions 都可能同时存在多个实例，每个实例各挂一个 observer 监听
 * `<html class>`，主题切换时全部触发。这里把它收敛成全局唯一：只有存在订阅者
 * 时才创建 1 个 observer + 1 个 `prefers-color-scheme` 监听，订阅者归零即释放。
 *
 * DOM 是唯一事实来源：`lib/theme` 把主题表达成 `<html>` 上的 `glass` 类；
 * `useSyncExternalStore` 要求快照是稳定值，因此缓存布尔结果（classList.contains
 * 本身返回原始布尔值，稳定）。
 */

type Listener = () => void;

const listeners = new Set<Listener>();
let observer: MutationObserver | null = null;
let media: MediaQueryList | null = null;
let mediaHandler: (() => void) | null = null;

function hasGlassClass(): boolean {
  return typeof document !== "undefined"
    && !!document.documentElement
    && document.documentElement.classList.contains(GLASS_CLASS);
}

function emit(): void {
  for (const listener of listeners) listener();
}

function startWatching(): void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
  const root = document.documentElement;
  if (!root) return;
  if (!observer) {
    observer = new MutationObserver(() => emit());
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
  }
  if (!media && typeof window !== "undefined" && typeof window.matchMedia === "function") {
    media = window.matchMedia("(prefers-color-scheme: dark)");
    mediaHandler = () => emit();
    media.addEventListener("change", mediaHandler);
  }
}

function stopWatching(): void {
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  if (media && mediaHandler) {
    media.removeEventListener("change", mediaHandler);
  }
  media = null;
  mediaHandler = null;
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  if (listeners.size === 1) startWatching();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stopWatching();
  };
}

export function getGlassSnapshot(): boolean {
  return hasGlassClass();
}

export function getGlassServerSnapshot(): boolean {
  return false;
}

/** 当前是否液态玻璃主题；返回原始布尔值，可安全用于 `useSyncExternalStore`。 */
export function useGlassTheme(): boolean {
  return useSyncExternalStore(subscribe, getGlassSnapshot, getGlassServerSnapshot);
}

/**
 * 浮层（Select / MultiSelect / 建议列表 / 更多菜单）的 Portal 挂载点。
 * 直接在渲染时读 `document.body`，无需先渲染一次再用 effect 触发重渲染；
 * SSR 下返回 null，调用方不渲染 Portal 即可。
 */
export function getGlassPortalTarget(): HTMLElement | null {
  return typeof document !== "undefined" && document.body ? document.body : null;
}

/** 测试 / HMR 用：当前处于活动状态的全局观察者数量（0 或 1）。 */
export function activeGlassObservers(): { observers: number; media: number; listeners: number } {
  return { observers: observer ? 1 : 0, media: media ? 1 : 0, listeners: listeners.size };
}
