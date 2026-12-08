/**
 * 设置页第 2 段：外观（主题 / 强调色 / 玻璃材质 / 自定义背景）。
 *
 * 背景图那一套状态（读库、探测解码失败、拖动即时应用）本来就在主文件里占了
 * 200 多行，主题 section 只是把它们组装起来。拆开后主文件只剩「谁排在谁上面」。
 */

import { useEffect, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';

import { cn } from '@/lib/utils';
import { Skeleton } from '@/components/ui/skeleton';
import {
  DEFAULT_THEME,
  THEMES,
  THEME_DESCRIPTIONS,
  THEME_LABELS,
  type Theme,
  applyTheme,
  isGlassTheme,
  loadTheme,
  setTheme as persistTheme,
} from '@/lib/theme';
import {
  BACKDROP_BLUR_RANGE,
  BACKDROP_FIT_DESCRIPTIONS,
  BACKDROP_FIT_LABELS,
  BACKDROP_FITS,
  BACKDROP_OPACITY_RANGE,
  DEFAULT_BACKDROP,
  type BackdropSettings,
  applyBackdrop,
  backdropAssetGrant,
  backdropSrc,
  loadBackdrop,
  saveBackdrop,
} from '@/lib/backdrop';
import { baseName, errorMessage } from '@/features/io/io';

import { Button, Section, Status } from './SettingsPrimitives';
import { AccentSettings } from '../AccentSettings';
import { GlassAppearanceSettings } from '../GlassAppearanceSettings';

/**
 * Live state of the glass wallpaper.
 *
 * Seeded from the database (not from the DOM) whenever the user enters the
 * glass theme. Unmounting these controls never clears the saved image or options.
 */
function useBackdropState(): {
  backdrop: BackdropSettings;
  setBackdrop: (next: BackdropSettings) => void;
  /** True once the first read has resolved. */
  loaded: boolean;
} {
  const [backdrop, setBackdrop] = useState<BackdropSettings>(DEFAULT_BACKDROP);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    void loadBackdrop().then((stored) => {
      if (!alive) return;
      setBackdrop(stored);
      setLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  return { backdrop, setBackdrop, loaded };
}

/**
 * Watch whether the chosen image can actually be decoded.
 *
 * The wallpaper is a CSS `background-image`, so a renamed or deleted file — or
 * a drive that is no longer mounted — fails silently: there is no element to
 * fire `onerror` on. Loading the same URL into an `Image` is the only way to
 * notice, and it turns "the background just stopped working" into an explicit
 * message next to the picker.
 */
function useBackdropImageError(src: string | undefined): string | null {
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (!src) {
      setFailure(null);
      return;
    }
    let alive = true;
    const probe = new Image();
    probe.onload = () => {
      if (alive) setFailure(null);
    };
    probe.onerror = () => {
      if (!alive) return;
      setFailure('找不到这张背景图片，它可能已被移动、删除，或所在的磁盘未连接。');
    };
    probe.src = src;
    return () => {
      alive = false;
      // Release the decode; an in-flight probe is worth dropping when the user
      // immediately picks another file.
      probe.src = '';
    };
  }, [src]);

  return failure;
}

/** Wallpaper settings shared across all themes. */
function BackdropControls() {
  const { backdrop, setBackdrop, loaded } = useBackdropState();
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const imageError = useBackdropImageError(backdropSrc(backdrop.path));

  async function pickImage() {
    const picked = await open({
      multiple: false,
      directory: false,
      title: '选择背景图片',
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'] }],
    });
    if (typeof picked !== 'string') return; // cancelled

    setError(null);
    setInfo(null);
    // Grant first: painting an ungranted `asset://` URL succeeds in the DOM but
    // never loads, so the order matters for the error message to be truthful.
    try {
      await backdropAssetGrant(picked);
    } catch (e) {
      setError(errorMessage(e));
      return;
    }

    const next: BackdropSettings = { ...backdrop, path: picked };
    setBackdropState(next);
    try {
      await saveBackdrop(next);
      setInfo(`已设置背景图片：${baseName(picked)}`);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  function setBackdropState(next: BackdropSettings) {
    // Apply before persisting so the drag feels instant; the write follows.
    applyBackdrop(next);
    setBackdrop(next);
  }

  async function commit(patch: Partial<BackdropSettings>) {
    // Build the record field by field rather than `{ ...backdrop, ...patch }`:
    // spreading an explicitly-`undefined` property *overwrites* the previous
    // value, so a partial patch would silently reset unrelated fields.
    const next: BackdropSettings = { ...backdrop };
    if (patch.path !== undefined) next.path = patch.path;
    if (patch.opacity !== undefined) next.opacity = patch.opacity;
    if (patch.blur !== undefined) next.blur = patch.blur;
    if (patch.fit !== undefined) next.fit = patch.fit;

    setBackdropState(next);
    setError(null);
    try {
      await saveBackdrop(next);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function clearImage() {
    const next: BackdropSettings = { ...backdrop, path: '' };
    setBackdropState(next);
    setInfo(null);
    setError(null);
    try {
      await saveBackdrop(next);
      setInfo('已移除背景图片。');
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="mt-5 border-t border-border pt-4">
      <h3 className="text-sm font-medium">自定义背景</h3>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button variant="primary" disabled={!loaded} onClick={() => void pickImage()}>
          {backdrop.path ? '更换图片…' : '选择图片…'}
        </Button>
        <Button
          variant="danger"
          disabled={!loaded || backdrop.path === ''}
          onClick={() => void clearImage()}
        >
          移除
        </Button>
      </div>

      {loaded && backdrop.path ? (
        <p className="mt-2 break-all text-xs text-muted-foreground" title={backdrop.path}>
          当前：{baseName(backdrop.path)}
        </p>
      ) : null}
      {imageError ? (
        <div className="mt-2">
          <Status tone="error">{imageError}</Status>
        </div>
      ) : null}

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
          <span className="flex items-center justify-between">
            <span>图片不透明度</span>
            <span className="tabular-nums text-foreground">{backdrop.opacity}%</span>
          </span>
          <input
            type="range"
            min={BACKDROP_OPACITY_RANGE.min}
            max={BACKDROP_OPACITY_RANGE.max}
            step={BACKDROP_OPACITY_RANGE.step}
            value={backdrop.opacity}
            disabled={!loaded || !backdrop.path}
            onChange={(e) => void commit({ opacity: Number.parseInt(e.target.value, 10) })}
            className="h-4 w-full cursor-pointer accent-[hsl(var(--primary))] disabled:cursor-not-allowed disabled:opacity-50"
          />
        </label>

        <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
          <span className="flex items-center justify-between">
            <span>背景模糊</span>
            <span className="tabular-nums text-foreground">{backdrop.blur}px</span>
          </span>
          <input
            type="range"
            min={BACKDROP_BLUR_RANGE.min}
            max={BACKDROP_BLUR_RANGE.max}
            step={BACKDROP_BLUR_RANGE.step}
            value={backdrop.blur}
            disabled={!loaded || !backdrop.path}
            onChange={(e) => void commit({ blur: Number.parseInt(e.target.value, 10) })}
            className="h-4 w-full cursor-pointer accent-[hsl(var(--primary))] disabled:cursor-not-allowed disabled:opacity-50"
          />
        </label>
      </div>

      <div className="mt-4">
        <span className="text-xs text-muted-foreground">填充方式</span>
        <div className="mt-1.5 flex flex-wrap gap-2">
          {BACKDROP_FITS.map((fit) => (
            <button
              key={fit}
              type="button"
              disabled={!loaded}
              onClick={() => void commit({ fit })}
              aria-pressed={backdrop.fit === fit}
              title={BACKDROP_FIT_DESCRIPTIONS[fit]}
              className={cn(
                'rounded-md border px-3 py-1.5 text-xs tap disabled:cursor-not-allowed disabled:opacity-50',
                backdrop.fit === fit
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border bg-background hover:bg-accent hover:text-accent-foreground',
              )}
            >
              {BACKDROP_FIT_LABELS[fit]}
            </button>
          ))}
        </div>
      </div>

      {info ? <div className="mt-3"><Status tone="ok">{info}</Status></div> : null}
      {error ? <div className="mt-3"><Status tone="error">{error}</Status></div> : null}
    </div>
  );
}

/**
 * Miniature, non-interactive preview of the selected theme.
 *
 * It is pure markup + the live CSS variables, so it always agrees with the
 * real UI: if the tokens change, this changes. It deliberately re-uses the
 * shared {@link Skeleton} so the shimmer can be inspected without a reload.
 */
function ThemePreview({ theme }: { theme: Theme }) {
  const isGlass = theme === 'glass';
  return (
    <div className="mt-4" aria-hidden>
      <div
        className={cn(
          'glass-preview relative overflow-hidden rounded-lg border border-border p-3',
          isGlass
            ? 'lg-pane-strong [background:linear-gradient(135deg,hsl(268_92%_62%/.85),hsl(196_94%_56%/.7)_45%,hsl(330_92%_62%/.75))]'
            : 'bg-card',
        )}
      >
        <div className="flex items-center gap-3">
          <div
            className={cn(
              'size-10 shrink-0 rounded-md',
              isGlass ? 'bg-white/20 backdrop-blur-md' : 'bg-primary/80',
            )}
          />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton
              variant="shimmer"
              className={cn('h-3 w-1/2', isGlass && 'bg-white/25')}
            />
            <Skeleton
              className={cn('h-2.5 w-5/6', isGlass && 'bg-white/15')}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

export function ThemeSection() {
  const [theme, setThemeState] = useState<Theme>(DEFAULT_THEME);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void loadTheme().then((stored) => {
      if (alive) {
        setThemeState(stored);
        setLoaded(true);
      }
    });
    return () => {
      alive = false;
    };
  }, []);

  async function choose(next: Theme) {
    // Apply first so the UI reacts instantly, then persist.
    setThemeState(next);
    applyTheme(next);
    setError(null);
    try {
      await persistTheme(next);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <Section
      id="settings-appearance"
      title="外观"
    >
      <div className="flex flex-wrap gap-2">
        {THEMES.map((option) => (
          <button
            key={option}
            type="button"
            onClick={() => void choose(option)}
            disabled={!loaded}
            aria-pressed={theme === option}
            title={THEME_DESCRIPTIONS[option]}
            className={cn(
              'rounded-md border px-4 py-2 text-sm tap',
              theme === option
                ? 'border-primary bg-primary text-primary-foreground shadow-[inset_0_1px_0_0_hsl(0_0%_100%_/_0.18)]'
                : 'border-border bg-background hover:bg-accent hover:text-accent-foreground',
            )}
          >
            {THEME_LABELS[option]}
          </button>
        ))}
      </div>

      <ThemePreview theme={theme} />

      <AccentSettings />
      {loaded && isGlassTheme(theme) ? <GlassAppearanceSettings /> : null}
      <BackdropControls />

      {error ? (
        <div className="mt-3">
          <Status tone="error">{error}</Status>
        </div>
      ) : null}
    </Section>
  );
}
