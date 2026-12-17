import { useCallback, useEffect, useState } from 'react';

import { useToast } from '@/components/Toast';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { formatDateTime } from '@/lib/date-format';
import { useTranslate } from '@/lib/i18n';
import { invoke } from '@/lib/logging';

interface AutoBackupSettings { enabled: boolean; keep: number; lastAt: string | null; directory: string }
interface AutoBackupEntry { path: string; createdAt: string; bytes: number }
interface AutoBackupRun { created: AutoBackupEntry | null; skipped: string | null; pruned: number }

const MIN_KEEP = 2;
const MAX_KEEP = 60;

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * 每日自动备份控制面板，归入「设置 → 备份与数据」。
 */
export function AutoBackupPanel() {
  const t = useTranslate();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [backup, setBackup] = useState<AutoBackupSettings | null>(null);
  const [entries, setEntries] = useState<AutoBackupEntry[]>([]);
  const [keepDraft, setKeepDraft] = useState('');

  const stamp = (iso: string | null): string => {
    if (!iso) return t('settingsUi.autoBackup.neverBackedUp');
    const parsed = new Date(iso);
    return Number.isNaN(parsed.getTime()) ? iso : formatDateTime(parsed);
  };

  const loadBackup = useCallback(async () => {
    try {
      const [settings, list] = await Promise.all([
        invoke<AutoBackupSettings>('auto_backup_settings_get'),
        invoke<AutoBackupEntry[]>('auto_backup_list'),
      ]);
      setBackup(settings);
      setKeepDraft(String(settings.keep));
      setEntries(list);
    } catch (cause) {
      setError(message(cause));
    }
  }, []);

  useEffect(() => {
    void loadBackup();
  }, [loadBackup]);

  async function run(key: string, action: () => Promise<void>) {
    setBusy(key);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(null);
    }
  }

  const saveBackup = (enabled: boolean, keep: number) => run('backup', async () => {
    const settings = await invoke<AutoBackupSettings>('auto_backup_settings_set', { enabled, keep });
    setBackup(settings);
    setKeepDraft(String(settings.keep));
    await loadBackup();
    toast(enabled ? t('settingsUi.autoBackup.enabledToast') : t('settingsUi.autoBackup.disabledToast'));
  });

  const runBackupNow = () => run('run-backup', async () => {
    const result = await invoke<AutoBackupRun>('auto_backup_run', { force: true });
    await loadBackup();
    toast(result.created
      ? t('settingsUi.autoBackup.backedUpToast', {
          size: size(result.created.bytes),
          pruned: result.pruned > 0 ? t('settingsUi.autoBackup.pruned', { count: result.pruned }) : '',
        })
      : result.skipped ?? t('settingsUi.autoBackup.nothingBackedUp'));
  });

  const deleteBackup = (path: string) => run(`delete:${path}`, async () => {
    await invoke<void>('auto_backup_delete', { path });
    await loadBackup();
    toast(t('settingsUi.autoBackup.deletedToast'));
  });

  return (
    <div id="settings-auto-backup" className="space-y-2 border-t border-border pt-5">
      <h3 className="text-sm font-medium">{t('settingsUi.autoBackup.title')}</h3>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t('settingsUi.autoBackup.description')}
      </p>
      {backup ? (
        <div className="space-y-3">
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={backup.enabled}
              disabled={busy !== null}
              onChange={(event) => void saveBackup(event.target.checked, backup.keep)}
            />
            <span>{t('settingsUi.autoBackup.enableLabel')}</span>
          </label>
          <div className="flex flex-wrap items-end gap-2">
            <Field label={t('settingsUi.autoBackup.keepLabel', { min: MIN_KEEP, max: MAX_KEEP })} className="w-40">
              <Input
                type="number"
                min={MIN_KEEP}
                max={MAX_KEEP}
                value={keepDraft}
                disabled={busy !== null}
                onChange={(event) => setKeepDraft(event.target.value)}
                onBlur={() => {
                  const next = Number(keepDraft);
                  if (Number.isInteger(next) && next !== backup.keep) void saveBackup(backup.enabled, next);
                  else setKeepDraft(String(backup.keep));
                }}
              />
            </Field>
            <Button size="sm" variant="outline" loading={busy === 'run-backup'} onClick={() => void runBackupNow()}>
              {t('settingsUi.autoBackup.runNow')}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{t('settingsUi.autoBackup.lastBackup', { stamp: stamp(backup.lastAt) })}</p>
          {entries.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t('settingsUi.autoBackup.empty')}</p>
          ) : (
            <ul className="max-h-48 space-y-1 overflow-y-auto">
              {entries.map((entry) => (
                <li key={entry.path} className="flex items-center justify-between gap-2 rounded border border-border/60 px-2 py-1 text-xs">
                  <span className="min-w-0 break-all">{stamp(entry.createdAt)} · {size(entry.bytes)}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="shrink-0 text-destructive"
                    disabled={busy !== null}
                    onClick={() => void deleteBackup(entry.path)}
                  >
                    {t('common.delete')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <p className="break-all text-xs text-muted-foreground">{t('settingsUi.autoBackup.location', { path: backup.directory })}</p>
        </div>
      ) : null}
      {error ? <p role="alert" className="break-all text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
