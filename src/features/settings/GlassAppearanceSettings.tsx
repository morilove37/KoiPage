import { useEffect, useRef, useState } from 'react';
import { settingsGet, settingsSet } from '@/lib/db';
import { applyGlassAppearance, DEFAULT_GLASS_APPEARANCE, GLASS_BLUR_KEY, GLASS_OPACITY_KEY, parseGlassAppearance } from '@/lib/glass-appearance';
import type { GlassAppearance } from '@/lib/glass-appearance';
import { useTranslate } from '@/lib/i18n';
import { snapshotValue } from '@/lib/settings-snapshot';
import type { SettingsSnapshot } from '@/lib/settings-snapshot';

/**
 * Apply the stored glass pane opacity/blur.
 *
 * `snapshot` is the startup settings read; passing it avoids two more
 * `settings_get` calls before the first paint. Without it the keys are read
 * directly, which is what the settings page does when it mounts.
 */
export async function initGlassAppearance(snapshot?: SettingsSnapshot): Promise<GlassAppearance> {
  const [opacity, blur] = snapshot
    ? [snapshotValue(snapshot, GLASS_OPACITY_KEY), snapshotValue(snapshot, GLASS_BLUR_KEY)]
    : await Promise.all([settingsGet(GLASS_OPACITY_KEY), settingsGet(GLASS_BLUR_KEY)]);
  const appearance = parseGlassAppearance(opacity ?? null, blur ?? null);
  applyGlassAppearance(appearance);
  return appearance;
}

export function GlassAppearanceSettings() {
  const t = useTranslate();
  const [appearance, setAppearance] = useState<GlassAppearance>({ ...DEFAULT_GLASS_APPEARANCE });
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useRef(appearance);
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    let alive = true;
    void initGlassAppearance().then(value => {
      if (alive) { current.current = value; setAppearance(value); setLoaded(true); }
    }).catch(cause => { if (alive) setError(String(cause)); });
    return () => { alive = false; };
  }, []);

  function change(patch: Partial<GlassAppearance>) {
    const next = { ...current.current, ...patch };
    current.current = next;
    setAppearance(next);
    applyGlassAppearance(next);
    setError(null);
    // Serialize full snapshots so rapid dragging cannot persist an older value last.
    writes.current = writes.current.catch(() => {}).then(async () => {
      if (current.current !== next) return;
      await settingsSet(GLASS_OPACITY_KEY, String(next.opacity));
      await settingsSet(GLASS_BLUR_KEY, String(next.blur));
    }).catch(cause => setError(t('settingsUi.glass.saveFailed', { message: String(cause) })));
  }

  return <div className="mt-5 border-t border-border pt-4" data-glass-appearance>
    <h3 className="text-sm font-medium">{t('settingsUi.glass.title')}</h3>
    <div className="mt-4 grid gap-4 sm:grid-cols-2">
      <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
        <span className="flex justify-between"><span>{t('settingsUi.glass.opacity')}</span><span className="tabular-nums text-foreground">{appearance.opacity}%</span></span>
        <input aria-label={t('settingsUi.glass.opacity')} type="range" min="40" max="100" step="1" value={appearance.opacity} disabled={!loaded}
          onChange={event => change({ opacity: Number(event.target.value) })} className="w-full cursor-pointer accent-primary" />
      </label>
      <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
        <span className="flex justify-between"><span>{t('settingsUi.glass.blur')}</span><span className="tabular-nums text-foreground">{appearance.blur}px</span></span>
        <input aria-label={t('settingsUi.glass.blur')} type="range" min="0" max="60" step="1" value={appearance.blur} disabled={!loaded}
          onChange={event => change({ blur: Number(event.target.value) })} className="w-full cursor-pointer accent-primary" />
      </label>
    </div>
    <button type="button" disabled={!loaded} className="mt-3 text-xs text-primary hover:underline" onClick={() => change(DEFAULT_GLASS_APPEARANCE)}>{t('settingsUi.glass.reset')}</button>
    {error ? <p role="alert" className="mt-2 text-xs text-destructive">{error}</p> : null}
  </div>;
}
