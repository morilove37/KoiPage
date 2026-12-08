/**
 * 设置页第 6 段：资料匹配（搜索源 / 默认数据源 / 标题语言 / 批量刷新）。
 *
 * 这一段和「资料」功能区的字段常量绑得很紧（TITLE_LANGUAGE_KEY 等），
 * 但它的 UI 只是三个下拉框，搬出主文件不影响任何调用方。
 */

import { useEffect, useState } from 'react';

import { settingsGet, settingsSet } from '@/lib/db';
import { Select } from '@/components/ui/select';
import type { MetadataProvider } from '@/lib/db';
import {
  TITLE_LANGUAGE_KEY,
  ALL_PROVIDERS,
  PROVIDER_LABELS,
  normalizeTitlePreference,
  type MetadataTitlePreference,
} from '@/features/metadata/fields';
import { DEFAULT_SOURCE_KEY, normalizeDefaultSource } from '@/features/metadata/preferences';
import { SearchSourcesSettings } from '@/features/metadata/SearchSourcesSettings';
import { MetadataRefreshPanel } from '@/features/metadata/MetadataRefreshPanel';
import { errorMessage } from '@/features/io/io';

import { Section, Status } from './SettingsPrimitives';

export function MetadataSection() {
  const [preference, setPreference] = useState<MetadataTitlePreference>('zh');
  const [defaultSource, setDefaultSource] = useState<MetadataProvider>('vndb');
  const [enabledSources, setEnabledSources] = useState<MetadataProvider[]>([...ALL_PROVIDERS]);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void Promise.all([settingsGet(TITLE_LANGUAGE_KEY), settingsGet(DEFAULT_SOURCE_KEY)])
      .then(([value, source]) => {
        if (alive) {
          setPreference(normalizeTitlePreference(value));
          setDefaultSource(normalizeDefaultSource(source));
        }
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

  async function change(next: MetadataTitlePreference) {
    setSaving(true);
    setError(null);
    try {
      await settingsSet(TITLE_LANGUAGE_KEY, next);
      setPreference(next);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  async function changeSource(next: MetadataProvider) {
    setSaving(true);
    setError(null);
    try {
      await settingsSet(DEFAULT_SOURCE_KEY, next);
      setDefaultSource(next);
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setSaving(false); }
  }

  return (
    <Section
      id="settings-metadata"
      title="资料匹配"
    >
      <div className="mb-4 max-w-sm space-y-1.5">
        <SearchSourcesSettings onChange={setEnabledSources} />
        <label htmlFor="metadata-default-source" className="text-xs font-medium text-muted-foreground">默认数据源</label>
        <Select<MetadataProvider>
          id="metadata-default-source"
          aria-label="默认数据源"
          value={normalizeDefaultSource(defaultSource, enabledSources)}
          disabled={!loaded || saving || !enabledSources.length}
          options={enabledSources.map(value => ({ value, label: PROVIDER_LABELS[value] }))}
          onValueChange={value => void changeSource(value)}
        />
      </div>
      <div className="max-w-sm space-y-1.5">
        <label htmlFor="metadata-title-language" className="text-xs font-medium text-muted-foreground">标题语言</label>
        <Select<MetadataTitlePreference>
          id="metadata-title-language"
          aria-label="标题语言"
          value={preference}
          disabled={!loaded || saving}
          options={[
            { value: 'zh', label: '中文名优先（推荐）' },
            { value: 'ja', label: '日文原名优先' },
            { value: 'source', label: '数据源标题（可能是英文）' },
          ]}
          onValueChange={(value) => void change(value)}
        />
      </div>
      {error ? <Status tone="error">{error}</Status> : null}
      <MetadataRefreshPanel />
    </Section>
  );
}
