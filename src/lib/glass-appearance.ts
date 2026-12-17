/** Pane controls deliberately do not depend on an optional wallpaper image. */
export const GLASS_OPACITY_KEY = 'glass_pane_opacity';
export const GLASS_BLUR_KEY = 'glass_pane_blur';
export interface GlassAppearance { opacity: number; blur: number }
export const DEFAULT_GLASS_APPEARANCE: Readonly<GlassAppearance> = { opacity: 72, blur: 24 };

export function parseGlassAppearance(opacity: string | null, blur: string | null): GlassAppearance {
  const bounded = (value: string | null, min: number, max: number, fallback: number) => {
    if (!value?.trim()) return fallback;
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback;
  };
  return {
    opacity: bounded(opacity, 40, 100, DEFAULT_GLASS_APPEARANCE.opacity),
    blur: bounded(blur, 0, 60, DEFAULT_GLASS_APPEARANCE.blur),
  };
}

export function applyGlassAppearance(settings: GlassAppearance, root = typeof document === 'undefined' ? undefined : document.documentElement): void {
  if (!root) return;
  const safe = parseGlassAppearance(String(settings.opacity), String(settings.blur));
  root.style.setProperty('--lg-pane-alpha', String(safe.opacity / 100));
  root.style.setProperty('--lg-pane-blur', `${safe.blur}px`);
}

/**
 * F3：环境动效节流。
 *
 * 液态玻璃背景的漂移光斑与角标动画在标签页隐藏（document.hidden）或窗口失焦时
 * 没有观看者，却仍会唤醒合成器/主线程。这里统一在 html 根元素上写
 * data-motion-paused="true"，由 index.css 用 animation-play-state: paused 冻结
 * （不重置进度，回来时无缝继续）。
 */
export const MOTION_PAUSED_ATTR = 'data-motion-paused';

export interface AmbientMotionEnv {
  document: {
    hidden: boolean;
    documentElement: HTMLElement;
    addEventListener: Document['addEventListener'];
    removeEventListener: Document['removeEventListener'];
  };
  window: {
    addEventListener: Window['addEventListener'];
    removeEventListener: Window['removeEventListener'];
  };
  /** 窗口是否处于焦点；缺省读取 document.hasFocus()。 */
  hasFocus?: () => boolean;
}

export function setAmbientMotionPaused(paused: boolean, root: HTMLElement | undefined = typeof document === 'undefined' ? undefined : document.documentElement): void {
  if (!root) return;
  if (paused) root.setAttribute(MOTION_PAUSED_ATTR, 'true');
  else root.removeAttribute(MOTION_PAUSED_ATTR);
}

/** 当前是否应当暂停环境动画：标签页隐藏或窗口未聚焦。 */
export function shouldPauseAmbientMotion(hidden: boolean, hasFocus: boolean): boolean {
  return hidden || !hasFocus;
}

/** 安装 visibilitychange / blur / focus / pagehide 监听，返回清理函数。 */
export function installGlassMotionPause(env?: AmbientMotionEnv): () => void {
  const doc = env?.document ?? (typeof document === 'undefined' ? undefined : document);
  const win = env?.window ?? (typeof window === 'undefined' ? undefined : window);
  if (!doc || !win) return () => {};
  const focused = env?.hasFocus ?? (() => (typeof document !== 'undefined' && typeof document.hasFocus === 'function' ? document.hasFocus() : true));
  const sync = (overrideFocus?: boolean) => {
    const hasFocus = overrideFocus ?? focused();
    setAmbientMotionPaused(shouldPauseAmbientMotion(Boolean(doc.hidden), hasFocus), doc.documentElement);
  };
  const onVisibility = () => sync();
  const onBlur = () => { if (!doc.hidden) sync(false); };
  const onFocus = () => sync(true);
  const onPageHide = () => sync(false);
  doc.addEventListener('visibilitychange', onVisibility);
  win.addEventListener('blur', onBlur as EventListener);
  win.addEventListener('focus', onFocus as EventListener);
  win.addEventListener('pagehide', onPageHide as EventListener);
  sync();
  return () => {
    doc.removeEventListener('visibilitychange', onVisibility);
    win.removeEventListener('blur', onBlur as EventListener);
    win.removeEventListener('focus', onFocus as EventListener);
    win.removeEventListener('pagehide', onPageHide as EventListener);
    setAmbientMotionPaused(false, doc.documentElement);
  };
}
