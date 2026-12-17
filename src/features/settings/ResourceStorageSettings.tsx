import { useToast } from '@/components/Toast';
import { useCallback, useEffect, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { useTranslate } from '@/lib/i18n';
import { invoke } from '@/lib/logging';

interface StorageInfo {
  directory: string;
  databasePath: string;
  available: boolean;
  copiedFiles: number;
  restartRequired: boolean;
  pendingDirectory: string | null;
}

export function ResourceStorageSettings() {
  const t = useTranslate();
  const [info, setInfo] = useState<StorageInfo | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  const storageError = useCallback((cause: unknown): string => {
    const message = String(cause);
    return /resource_storage_.*not found|not found.*resource_storage_/i.test(message)
      ? t('settingsUi.storage.unsupported')
      : message;
  }, [t]);

  useEffect(() => {
    let active = true;
    void invoke<StorageInfo>('resource_storage_info')
      .then(value => { if (active) setInfo(value); })
      .catch(cause => { if (active) setError(storageError(cause)); });
    return () => { active = false; };
  }, [storageError]);

  async function choose() {
    setBusy(true); setError(null);
    try {
      const path = await open({ directory: true, multiple: false, title: t('settingsUi.storage.chooseTitle') });
      if (typeof path === 'string') setSelected(path);
    } catch (cause) { setError(storageError(cause)); }
    finally { setBusy(false); }
  }

  async function migrate() {
    if (!selected) return;
    setBusy(true); setError(null);
    try {
      const result = await invoke<StorageInfo>('resource_storage_change', { parentPath: selected });
      setInfo(result); setSelected(null);
      toast(t('settingsUi.storage.migratedToast', { count: result.copiedFiles }));
    } catch (cause) { setError(storageError(cause)); }
    finally { setBusy(false); }
  }

  async function restart() {
    setBusy(true); setError(null);
    try { await invoke<void>('resource_storage_restart'); }
    catch (cause) { setError(storageError(cause)); setBusy(false); }
  }

  return <div className="space-y-3" aria-busy={busy}>
    <h3 className="text-sm font-medium">{t('settingsUi.storage.title')}</h3>
    <p className="text-xs text-muted-foreground">{t('settingsUi.storage.description1')}</p>
    <p className="text-xs text-muted-foreground">{t('settingsUi.storage.description2')}</p>
    {info ? <dl className="space-y-1 text-xs text-muted-foreground">
      <div><dt className="inline">{t('settingsUi.storage.currentDirectory')}</dt><dd className="inline break-all">{info.directory}</dd></div>
      <div><dt className="inline">{t('settingsUi.storage.database')}</dt><dd className="inline break-all">{info.databasePath}</dd></div>
    </dl> : null}
    {info && !info.available ? <p role="alert" className="text-xs text-destructive">{t('settingsUi.storage.unavailable')}</p> : null}
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" disabled={busy || !info || !info.available || info.restartRequired} onClick={() => void choose()}>{t('settingsUi.storage.chooseLocation')}</Button>
    </div>
    {selected ? <div className="space-y-2 rounded-md bg-muted/40 p-3">
      <p className="break-all text-xs">{t('settingsUi.storage.newLocation', { path: selected })}</p>
      <p className="text-xs text-muted-foreground">{t('settingsUi.storage.migrateHint')}</p>
      <div className="flex gap-2">
        <Button disabled={busy} onClick={() => void migrate()}>{busy ? t('settingsUi.storage.migrating') : t('settingsUi.storage.migrate')}</Button>
        <Button variant="ghost" disabled={busy} onClick={() => setSelected(null)}>{t('common.cancel')}</Button>
      </div>
    </div> : null}
    {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    <Dialog open={Boolean(info?.restartRequired)} onClose={() => {}} title={t('settingsUi.storage.restartTitle')}
      description={t('settingsUi.storage.restartDescription')}
      footer={<Button disabled={busy} onClick={() => void restart()}>{busy ? t('settingsUi.storage.restarting') : t('settingsUi.storage.restartAction')}</Button>}>
      <p className="text-sm leading-relaxed">{t('settingsUi.storage.restartBody')}</p>
      {info?.pendingDirectory ? <p className="mt-3 break-all text-xs text-muted-foreground">{t('settingsUi.storage.pendingDirectory', { path: info.pendingDirectory })}</p> : null}
      {info?.pendingDirectory && <p className="mt-3 text-sm text-muted-foreground">{t('settingsUi.storage.restartFallback')}</p>}
      {error ? <p role="alert" className="mt-3 text-xs text-destructive">{error}</p> : null}
    </Dialog>
  </div>;
}
