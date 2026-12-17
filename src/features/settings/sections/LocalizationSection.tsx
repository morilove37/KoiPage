/**
 * 设置页第 3 段：资料汉化开关。
 *
 * 开关状态来自 `useLocalizationStore`，写入走 `setLocalizationEnabled`；
 * 组件本身很短，但和页面布局无关，所以一起搬出来让主文件只负责排序。
 */

import { useEffect, useState } from 'react';

import { cn } from '@/lib/utils';
import {
  loadLocalizationPreference,
  setLocalizationEnabled,
  useLocalizationStore,
} from '@/lib/localization';
import { errorMessage } from '@/features/io/io';
import { useTranslate } from '@/lib/i18n';

import { Section, Status } from './SettingsPrimitives';

export function LocalizationControl() {
  const t = useTranslate();
  const { enabled, loaded } = useLocalizationStore();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void loadLocalizationPreference().catch(cause => setError(errorMessage(cause)));
  }, []);
  async function toggle() {
    setSaving(true);
    setError(null);
    try { await setLocalizationEnabled(!enabled); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setSaving(false); }
  }
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p id="localization-label" className="text-sm font-medium">{t('settingsUi.localization.label')}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{t('settingsUi.localization.description')}</p>
        </div>
        <button
          type="button" role="switch" aria-checked={enabled} aria-labelledby="localization-label"
          disabled={!loaded || saving} onClick={() => void toggle()}
          className={cn('relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50', enabled ? 'bg-primary' : 'bg-muted-foreground/40')}
        >
          <span className={cn('inline-block h-4 w-4 rounded-full bg-white transition-transform', enabled ? 'translate-x-6' : 'translate-x-1')} />
        </button>
      </div>
      {error ? <Status tone="error">{error}</Status> : null}
    </div>
  );
}

export function LocalizationSection() {
  const t = useTranslate();
  return (
    <Section id="settings-localization" title={t('settingsUi.localization.sectionTitle')}>
      <LocalizationControl />
    </Section>
  );
}
