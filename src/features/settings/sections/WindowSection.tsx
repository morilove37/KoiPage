/**
 * 设置页第 5 段：窗口关闭行为。
 *
 * 只有一个下拉框，但它的「读库 → 归一化 → 写库」三步是完整闭环，
 * 独立成文件后主文件不必再关心 CLOSE_BEHAVIOR_KEY 这类细节。
 */

import { useEffect, useState } from 'react';

import { settingsGet, settingsSet } from '@/lib/db';
import { Select } from '@/components/ui/select';
import { useTranslate } from '@/lib/i18n';
import {
  CLOSE_BEHAVIOR_KEY,
  CLOSE_BEHAVIOR_OPTIONS,
  normalizeCloseBehavior,
  type CloseBehavior,
} from '@/features/window/close-behavior';
import { errorMessage } from '@/features/io/io';

import { Section, Status } from './SettingsPrimitives';

export function WindowCloseBehaviorControl() {
  const t = useTranslate();
  const [behavior, setBehavior] = useState<CloseBehavior>('ask');
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void settingsGet(CLOSE_BEHAVIOR_KEY)
      .then((value) => {
        if (alive) setBehavior(normalizeCloseBehavior(value));
      })
      .catch((cause) => {
        if (alive) setError(errorMessage(cause));
      })
      .finally(() => {
        if (alive) setLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  async function change(next: CloseBehavior) {
    setSaving(true);
    setError(null);
    try {
      await settingsSet(CLOSE_BEHAVIOR_KEY, next);
      setBehavior(next);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  const options = CLOSE_BEHAVIOR_OPTIONS.map(option => ({
    value: option.value,
    label: t(`settingsUi.windowClose.option.${option.value}`),
  }));

  return (
    <div className="space-y-2">
      <div className="max-w-sm space-y-1.5">
        <label htmlFor="close-behavior" className="text-sm font-medium">{t('settingsUi.windowClose.label')}</label>
        <Select<CloseBehavior>
          id="close-behavior"
          aria-label={t('settingsUi.windowClose.aria')}
          value={behavior}
          disabled={!loaded || saving}
          options={options}
          onValueChange={(value) => void change(value)}
        />
      </div>
      {error ? <Status tone="error">{error}</Status> : null}
    </div>
  );
}

export function WindowSection() {
  const t = useTranslate();
  return (
    <Section
      id="settings-window"
      title={t('settingsUi.windowClose.sectionTitle')}
    >
      <WindowCloseBehaviorControl />
    </Section>
  );
}
