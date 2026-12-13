import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useToast } from '@/components/Toast';
import { Button } from '@/components/ui/button';
import { errorMessage } from '@/features/io/io';
import { formatDateTime } from '@/lib/date-format';
import { useLocaleStore, useTranslate } from '@/lib/i18n';

const defaults = { url: '', directory: '/KoiPageSync', username: '', encrypted: false };
type Config = typeof defaults;

export function WebDavSyncPanel() {
  const t = useTranslate();
  const locale = useLocaleStore(state => state.locale);
  const toast = useToast();
  const [config, setConfig] = useState(defaults);
  const [password, setPassword] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [dirty, setDirty] = useState(true);
  const [busy, setBusy] = useState(() => t('webdav.loadingConfig'));
  const [error, setError] = useState('');
  const [files, setFiles] = useState<string[] | null>(null);
  const [chosen, setChosen] = useState('');
  const [prepared, setPrepared] = useState(false);

  const dateOf = (name: string) =>
    formatDateTime(new Date(Number(name.split('.')[1]) * 1000), undefined, locale);

  useEffect(() => {
    let active = true;
    void invoke<Config | null>('webdav_config_get').then(value => {
      if (active && value) {
        setConfig(value);
        setDirty(false);
      }
    }).catch(e => { if (active) setError(errorMessage(e)); })
      .finally(() => { if (active) setBusy(''); });
    return () => { active = false; };
  }, []);

  async function run(label: string, action: () => Promise<string>) {
    setBusy(label);
    setError('');
    try {
      toast(await action());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy('');
    }
  }

  async function save(test: boolean) {
    await invoke('webdav_config_save', { config, password, passphrase });
    setPassword('');
    setPassphrase('');
    setDirty(false);
    if (test) {
      setBusy(t('webdav.testingConnection'));
      await invoke('webdav_test_connection');
    }
    return test ? t('webdav.savedAndOk') : t('webdav.saved');
  }

  async function library(action: 'list' | 'upload' | 'restore') {
    const result = await invoke<string[]>('webdav_sync_library_backup', {
      action, name: chosen || null, confirmed: action === 'restore',
    });
    setFiles(result);
    setChosen('');
    if (action === 'restore') setPrepared(true);
    return {
      list: t('webdav.refreshedRemote'),
      upload: t('webdav.uploadedLibrary'),
      restore: t('webdav.preparedRestore'),
    }[action];
  }

  const input = 'mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm';
  return <section className="space-y-3 rounded-xl border border-border p-4 text-sm">
    <h3 className="font-semibold">{t('webdav.title')}</h3>
    <fieldset disabled={!!busy || prepared} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2" onChange={() => {
        setDirty(true);
        setFiles(null);
        setChosen('');
      }}>
        {([
          ['url', t('webdav.url'), 'https://example.com/dav/'],
          ['directory', t('webdav.directory'), '/KoiPageSync'],
          ['username', t('webdav.username'), t('webdav.usernamePlaceholder')],
        ] as const).map(([key, label, placeholder]) => (
          <label key={key}>{label}
            <input
              className={input}
              placeholder={placeholder}
              value={config[key]}
              onChange={e => setConfig({ ...config, [key]: e.target.value.trim() })}
            />
          </label>
        ))}
        <label>{t('webdav.password')}<input type="password" autoComplete="new-password" className={input}
          placeholder={t('webdav.passwordPlaceholder')} value={password} onChange={e => setPassword(e.target.value)} /></label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={config.encrypted}
          onChange={e => setConfig({ ...config, encrypted: e.target.checked })} />{t('webdav.encryptBeforeUpload')}</label>
        {config.encrypted && <label>{t('webdav.passphrase')}<input type="password" autoComplete="new-password" className={input}
          placeholder={t('webdav.passphrasePlaceholder')} value={passphrase} onChange={e => setPassphrase(e.target.value)} /></label>}
      </div>
      <p className="text-xs text-muted-foreground">{t('webdav.securityHint')}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => void run(t('webdav.saving'), () => save(false))}>{t('webdav.saveConfig')}</Button>
        <Button size="sm" variant="outline" onClick={() => void run(t('webdav.saving'), () => save(true))}>{t('webdav.saveAndTest')}</Button>
      </div>
      <fieldset disabled={dirty} className="space-y-3 border-t border-border pt-3 disabled:opacity-60">
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => void run(t('webdav.uploadingLibrary'), () => library('upload'))}>{t('webdav.uploadLibrary')}</Button>
          <Button size="sm" variant="outline" onClick={() => void run(t('webdav.listingRemote'), () => library('list'))}>{t('webdav.listRemote')}</Button>
          <Button size="sm" variant="outline" onClick={() => void run(t('webdav.syncingSaves'), () => invoke<string>('webdav_sync_game_saves', { gameId: null }))}>{t('webdav.syncAllSaves')}</Button>
        </div>
        <p className="text-xs text-muted-foreground">{t('webdav.syncHint')}</p>
        {files?.length === 0 && <p>{t('webdav.noRemoteBackups')}</p>}
        <div className="max-h-56 overflow-auto">
          {files?.map(name => <div key={name} className="flex items-center justify-between gap-2 py-1">
            <span title={name}>{dateOf(name)} · {name.endsWith('.enc') ? t('webdav.encrypted') : t('webdav.unencrypted')} · {name.split('.')[2].slice(0, 8)}</span>
            <Button size="sm" variant="ghost" onClick={() => setChosen(name)}>{t('webdav.restore')}</Button>
          </div>)}
        </div>
        {chosen && <div className="space-y-2 rounded-lg border border-destructive/40 p-3">
          <p>{t('webdav.confirmRestorePrompt', { date: dateOf(chosen) })}</p>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setChosen('')}>{t('common.cancel')}</Button>
            <Button size="sm" onClick={() => void run(t('webdav.preparingRestore'), () => library('restore'))}>{t('webdav.confirmRestore')}</Button>
          </div>
        </div>}
      </fieldset>
    </fieldset>
    {busy && <div role="status">{busy}<progress className="block w-full" /></div>}
    {error && <p role="alert" className="break-words text-destructive">{error}</p>}
    {prepared && <p role="status">{t('webdav.restorePrepared')}</p>}
  </section>;
}
