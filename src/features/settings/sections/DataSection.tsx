/**
 * 设置页第 4 段：数据管理（资源存储 / 备份面板 / 数据库备份 / 导出导入）。
 *
 * 这里的四个动作各自会弹系统文件对话框并维护 busy 状态，放在主文件里会跟
 * 十几个别的 section 混在一起，读代码时很难判断「哪个 busy 属于哪个按钮」。
 */

import { useState } from 'react';
import { open, save } from '@tauri-apps/plugin-dialog';

import { Select } from '@/components/ui/select';
import { WebDavSyncPanel } from '../WebDavSyncPanel';
import { BackupPanel } from '@/features/backup/BackupPanel';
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
import { ResourceStorageSettings } from '../ResourceStorageSettings';
import { CollectionImportPanel } from '../CollectionImportPanel';

export function DataSection() {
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
      title: '选择备份目录',
    });
    if (typeof dir !== 'string') return; // cancelled

    setBusy('backup');
    setMessage(null);
    try {
      const dest = await backupDatabase(dir);
      setLastBackup(dest);
      setMessage({ tone: 'ok', text: `备份完成：${dest}` });
    } catch (e) {
      setMessage({ tone: 'error', text: `备份失败：${errorMessage(e)}` });
    } finally {
      setBusy(null);
    }
  }

  async function doExport() {
    const path = await save({
      title: '导出游戏库',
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
        text: `已导出 ${count} 条记录到 ${baseName(path)}`,
      });
    } catch (e) {
      setMessage({ tone: 'error', text: `导出失败：${errorMessage(e)}` });
    } finally {
      setBusy(null);
    }
  }

  async function doImport() {
    const path = await open({
      multiple: false,
      directory: false,
      title: '选择要导入的备份文件',
      filters: [{ name: '游戏库导出文件', extensions: ['json', 'csv'] }],
    });
    if (typeof path !== 'string') return; // cancelled

    setBusy('import');
    setMessage(null);
    try {
      const result = await importGames(path);
      setMessage({
        tone: 'ok',
        text: `导入完成：新增 ${result.imported} 条，跳过 ${result.skipped} 条（已存在或缺少标题/路径）。`,
      });
    } catch (e) {
      setMessage({ tone: 'error', text: `导入失败：${errorMessage(e)}` });
    } finally {
      setBusy(null);
    }
  }

  return (
    <Section
      id="settings-data"
      title="数据管理"
    >
      <div className="space-y-4">
        <ResourceStorageSettings />
        <BackupPanel />
        <WebDavSyncPanel />
        <CollectionImportPanel />
        <div>
          <h3 className="mb-2 text-sm font-medium">备份数据库</h3>
          <Button
            variant="primary"
            disabled={busy !== null}
            onClick={() => void doBackup()}
          >
            {busy === 'backup' ? '备份中…' : '选择目录并备份'}
          </Button>
          {lastBackup ? (
            <p className="mt-2 break-all text-xs text-muted-foreground">
              最近备份：{lastBackup}
            </p>
          ) : null}
        </div>

        <div className="border-t border-border pt-4">
          <h3 className="mb-2 text-sm font-medium">导出 / 导入</h3>
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
              格式
              <Select<ExportFormat>
                aria-label="导出格式"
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
              {busy === 'export' ? '导出中…' : '导出游戏库'}
            </Button>

            <Button disabled={busy !== null} onClick={() => void doImport()}>
              {busy === 'import' ? '导入中…' : '导入游戏库'}
            </Button>
          </div>
        </div>

        {message ? <Status tone={message.tone}>{message.text}</Status> : null}
      </div>
    </Section>
  );
}
