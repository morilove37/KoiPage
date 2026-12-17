/**
 * F1：设置页「极速启动」开关。
 *
 * 写入 SQLite `settings` 的 {@link STARTUP_SKIP_THEATER_KEY}（与启动早期
 * `main.tsx` 读取的是同一处数据），而不是 localStorage。开关在下次启动时
 * 生效：开启后 `theater.finishNow()` 在挂载前就让开场剧场直接完成。
 */

import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { settingsGet, settingsSet } from '@/lib/db';
import { useTranslate } from '@/lib/i18n';
import {
  parseStartupPreferences,
  serializeStartupPreferences,
  STARTUP_SKIP_THEATER_KEY,
} from '@/lib/startup-preferences';

import { errorMessage } from '@/features/io/io';
import { Status } from './SettingsPrimitives';

export function StartupPreferencesControl() {
  const t = useTranslate();
  const [skipTheater, setSkipTheater] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    void settingsGet(STARTUP_SKIP_THEATER_KEY)
      .then((value) => {
        if (!alive.current) return;
        setSkipTheater(parseStartupPreferences(value).skipTheater);
      })
      .catch((cause) => {
        if (alive.current) setError(errorMessage(cause));
      })
      .finally(() => {
        if (alive.current) setLoaded(true);
      });
    return () => {
      alive.current = false;
    };
  }, []);

  async function change(next: boolean) {
    setSaving(true);
    setError(null);
    // 乐观更新：勾选框立即响应，失败时回滚到上一个值。
    const previous = skipTheater;
    setSkipTheater(next);
    try {
      await settingsSet(STARTUP_SKIP_THEATER_KEY, serializeStartupPreferences({ skipTheater: next }));
    } catch (cause) {
      if (alive.current) {
        setSkipTheater(previous);
        setError(errorMessage(cause));
      }
    } finally {
      if (alive.current) setSaving(false);
    }
  }

  return (
    <div className="space-y-2" data-startup-preferences>
      <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3">
        <input
          type="checkbox"
          role="switch"
          aria-label={t('settings.startupSkipTheater')}
          checked={skipTheater}
          disabled={!loaded || saving}
          onChange={(event) => void change(event.target.checked)}
          className="mt-1 size-4 shrink-0 accent-primary"
        />
        <span>
          <span className="block text-sm font-medium">{t('settings.startupSkipTheater')}</span>
          <span className="mt-1 block text-xs leading-relaxed text-muted-foreground" data-setting-tip="">
            {t('settings.startupSkipTheaterHint')}
          </span>
        </span>
      </label>
      {error ? (
        <div className="flex flex-wrap items-center gap-3">
          <Status tone="error">{error}</Status>
          <Button
            size="sm"
            variant="outline"
            disabled={saving}
            onClick={() => void change(!skipTheater)}
          >
            {t('common.retry')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
