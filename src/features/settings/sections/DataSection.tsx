/**
 * 设置页第 4 段：数据管理（资源存储 / 备份面板 / 数据库备份 / 导出导入）。
 *
 * 这里的四个动作各自会弹系统文件对话框并维护 busy 状态，放在主文件里会跟
 * 十几个别的 section 混在一起，读代码时很难判断「哪个 busy 属于哪个按钮」。
 */

import { useState } from 'react';
import { open, save } from '@tauri-apps/plugin-dialog';

import { Select } from '@/components/ui/select';
import { BackupPanel } from '@/features/backup/BackupPanel';
import { useTranslate } from '@/lib/i18n';
import {
  type ExportFormat,
  backupDatabase,
  baseName,
  defaultExportFileName,
  errorMessage,
  exportGames,
  importGames,
} from '@/features/io/io';

import { Button, Section, Status } from './SettingsPrimitives';
import { AutoBackupPanel } from '../AutoBackupPanel';
import { ResourceStorageSettings } from '../ResourceStorageSettings';
import { CollectionImportPanel } from '../CollectionImportPanel';

export function DataSection() {
  const t = useTranslate();
  const [busy, setBusy] = useState<'backup' | 'export' | 'import' | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(
    null,
  );
  const [lastBackup, setLastBackup] = useState<string | null>(null);
  const [format, setFormat] = useState<ExportFormat>('json');

  async function doBackup() {
    const dir = await open({
      directory: true,
      multiple: false,
      title: t('settingsUi.data.chooseBackupDirTitle'),
    });
    if (typeof dir !== 'string') return; // cancelled

    setBusy('backup');
    setMessage(null);
    try {
      const dest = await backupDatabase(dir);
      setLastBackup(dest);
      setMessage({ tone: 'ok', text: t('settingsUi.data.backupDone', { dest }) });
    } catch (e) {
      setMessage({ tone: 'error', text: t('settingsUi.data.backupFailed', { error: errorMessage(e) }) });
    } finally {
      setBusy(null);
    }
  }

  async function doExport() {
    const path = await save({
      title: t('settingsUi.data.exportDialogTitle'),
      defaultPath: defaultExportFileName(format),
      filters:
        format === 'json'
          ? [{ name: 'JSON', extensions: ['json'] }]
          : [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (typeof path !== 'string') return; // cancelled

    setBusy('export');
    setMessage(null);
    try {
      const count = await exportGames(format, path);
      setMessage({
        tone: 'ok',
        text: t('settingsUi.data.exportDone', { count, file: baseName(path) }),
      });
    } catch (e) {
      setMessage({ tone: 'error', text: t('settingsUi.data.exportFailed', { error: errorMessage(e) }) });
    } finally {
      setBusy(null);
    }
  }

  async function doImport() {
    const path = await open({
      multiple: false,
      directory: false,
      title: t('settingsUi.data.importDialogTitle'),
      filters: [{ name: t('settingsUi.data.importFilterName'), extensions: ['json', 'csv'] }],
    });
    if (typeof path !== 'string') return; // cancelled

    setBusy('import');
    setMessage(null);
    try {
      const result = await importGames(path);
      setMessage({
        tone: 'ok',
        text: t('settingsUi.data.importDone', { imported: result.imported, skipped: result.skipped }),
      });
    } catch (e) {
      setMessage({ tone: 'error', text: t('settingsUi.data.importFailed', { error: errorMessage(e) }) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <Section
      id="settings-data"
      title={t('settingsUi.data.title')}
      description={t('settingsUi.data.description')}
    >
      <div className="space-y-5">
        <ResourceStorageSettings />
        <AutoBackupPanel />
        <BackupPanel />
        <div className="space-y-4 border-t border-border pt-5">
          <div>
            <h3 className="mb-2 text-sm font-medium">{t('settingsUi.data.singleBackupTitle')}</h3>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                disabled={busy !== null}
                onClick={() => void doBackup()}
              >
                {busy === 'backup' ? t('settingsUi.data.backingUp') : t('settingsUi.data.backupButton')}
              </Button>
              <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
                {t('settingsUi.data.format')}
                <Select<ExportFormat>
                  aria-label={t('settingsUi.data.exportFormatAria')}
                  value={format}
                  onValueChange={setFormat}
                  disabled={busy !== null}
                  options={[
                    { value: 'json', label: 'JSON' },
                    { value: 'csv', label: 'CSV' },
                  ]}
                  className="w-24"
                />
              </span>

              <Button disabled={busy !== null} onClick={() => void doExport()}>
                {busy === 'export' ? t('settingsUi.data.exporting') : t('settingsUi.data.exportButton')}
              </Button>

              <Button disabled={busy !== null} onClick={() => void doImport()}>
                {busy === 'import' ? t('settingsUi.data.importing') : t('settingsUi.data.importButton')}
              </Button>
            </div>
            {lastBackup ? (
              <p className="mt-2 break-all text-xs text-muted-foreground">
                {t('settingsUi.data.lastBackup', { path: lastBackup })}
              </p>
            ) : null}
          </div>

          {message ? <Status tone={message.tone}>{message.text}</Status> : null}
        </div>
        <CollectionImportPanel />
      </div>
    </Section>
  );
}
