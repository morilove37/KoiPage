import { useEffect, useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { errorMessage } from '@/features/io/io';
import { useTranslate } from '@/lib/i18n';
import {
  patchCustomSourcesGet,
  patchCustomSourcesSave,
  patchSettingsGet,
  patchSettingsSave,
} from './api';
import { validateCustomSourceInput } from './model';
import type { CustomPatchSource } from './types';

export interface CustomPatchSourcesDialogProps {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}

export function CustomPatchSourcesDialog({
  open,
  onClose,
  onSaved,
}: CustomPatchSourcesDialogProps) {
  const t = useTranslate();
  const [sources, setSources] = useState<CustomPatchSource[]>([]);
  const [xdelta3Path, setXdelta3Path] = useState('');
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    setError(null);
    void Promise.all([patchCustomSourcesGet(), patchSettingsGet()])
      .then(([list, settings]) => {
        if (!alive) return;
        setSources(list);
        setXdelta3Path(settings.xdelta3Path ?? '');
      })
      .catch((cause) => {
        if (alive) setError(errorMessage(cause));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open]);

  function addSource() {
    const validationError = validateCustomSourceInput(newName, newUrl);
    if (validationError) {
      setError(validationError);
      return;
    }
    setError(null);
    setSources((prev) => [
      ...prev,
      {
        id: `src_${Date.now()}`,
        name: newName.trim(),
        url: newUrl.trim(),
        enabled: true,
      },
    ]);
    setNewName('');
    setNewUrl('');
  }

  async function pickXdelta3() {
    const picked = await openDialog({
      title: t('patches.pickXdeltaTitle'),
      multiple: false,
      directory: false,
      filters: [{ name: t('patches.executablesFilter'), extensions: ['exe'] }],
    });
    if (typeof picked === 'string') {
      setXdelta3Path(picked);
    }
  }

  async function pickJsonFile() {
    const picked = await openDialog({
      title: t('patches.pickJsonTitle'),
      multiple: false,
      directory: false,
      filters: [{ name: t('patches.jsonManifestFilter'), extensions: ['json'] }],
    });
      if (typeof picked === 'string') {
        setNewUrl(picked);
        if (!newName.trim()) {
          const fname = picked.split(/[\\/]/).pop()?.replace(/\.json$/i, '') ?? t('patches.localSourceFallbackName');
          setNewName(fname);
      }
    }
  }

  async function saveAll() {
    setSaving(true);
    setError(null);
    try {
      await Promise.all([
        patchCustomSourcesSave(sources),
        patchSettingsSave(xdelta3Path.trim() ? xdelta3Path.trim() : null),
      ]);
      onSaved();
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('patches.sourcesTitle')}
      description={t('patches.sourcesDescription')}
      className="max-w-xl"
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button type="button" onClick={() => void saveAll()} loading={saving} disabled={loading}>
            {t('patches.saveSettings')}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <section className="space-y-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {t('patches.customJsonSources')}
          </h3>
          {sources.length === 0 ? (
            <p className="rounded-md border border-dashed border-border p-3 text-xs text-muted-foreground">
              {t('patches.noCustomSources')}
            </p>
          ) : (
            <div className="space-y-2">
              {sources.map((src) => (
                <div
                  key={src.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/20 px-3 py-2 text-xs"
                >
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={src.enabled}
                      onChange={(e) =>
                        setSources((prev) =>
                          prev.map((item) =>
                            item.id === src.id ? { ...item, enabled: e.target.checked } : item,
                          ),
                        )
                      }
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{src.name}</div>
                      <div className="truncate text-muted-foreground" title={src.url}>
                        {src.url}
                      </div>
                    </div>
                  </label>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="text-destructive hover:text-destructive"
                    onClick={() =>
                      setSources((prev) => prev.filter((item) => item.id !== src.id))
                    }
                  >
                    {t('patches.remove')}
                  </Button>
                </div>
              ))}
            </div>
          )}

          <div className="grid gap-2 rounded-lg border border-border p-3 sm:grid-cols-[1fr_2fr_auto]">
            <Input
              aria-label={t('patches.sourceNameLabel')}
              placeholder={t('patches.sourceNamePlaceholder')}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <div className="flex gap-1.5">
              <Input
                aria-label={t('patches.manifestUrlLabel')}
                placeholder={t('patches.manifestPlaceholder')}
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
                className="min-w-0 flex-1"
              />
              <Button type="button" size="sm" variant="outline" onClick={() => void pickJsonFile()}>
                {t('patches.local')}
              </Button>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={addSource}>
              {t('patches.add')}
            </Button>
          </div>

          <details data-disclosure className="rounded-md border border-border text-xs">
            <summary className="cursor-pointer px-3 py-2 font-medium text-muted-foreground">
              {t('patches.manifestFormat')}
            </summary>
            <pre className="overflow-x-auto border-t border-border bg-muted/30 p-3 text-[11px] leading-relaxed">
{`{
  "name": "社区补丁清单",
  "patches": [
    {
      "title": "简体中文汉化补丁 v1.0",
      "category": "translation",
      "version": "1.0",
      "author": "某汉化组",
      "released": "2026-01-15",
      "vndbId": "v4",
      "twodfanId": "21",
      "titles": ["CLANNAD"],
      "url": "https://example.com/release",
      "downloadUrl": "https://example.com/patch.7z",
      "sha256": "可选文件校验值"
    }
  ]
}`}
            </pre>
          </details>
        </section>

        <section className="space-y-2 border-t border-border pt-4">
          <Field
            label={t('patches.xdelta3Label')}
            hint={t('patches.xdelta3Hint')}
          >
            <div className="flex gap-2">
              <Input
                value={xdelta3Path}
                onChange={(e) => setXdelta3Path(e.target.value)}
                placeholder={t('patches.xdelta3Placeholder')}
              />
              <Button type="button" variant="outline" onClick={() => void pickXdelta3()}>
                {t('patches.browse')}
              </Button>
            </div>
          </Field>
        </section>

        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
