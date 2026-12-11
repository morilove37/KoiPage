import { useEffect, useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { errorMessage } from '@/features/io/io';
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
      title: '选择 xdelta3.exe（可选）',
      multiple: false,
      directory: false,
      filters: [{ name: '可执行文件', extensions: ['exe'] }],
    });
    if (typeof picked === 'string') {
      setXdelta3Path(picked);
    }
  }

  async function pickJsonFile() {
    const picked = await openDialog({
      title: '选择本地补丁清单 JSON',
      multiple: false,
      directory: false,
      filters: [{ name: 'JSON 清单', extensions: ['json'] }],
    });
    if (typeof picked === 'string') {
      setNewUrl(picked);
      if (!newName.trim()) {
        const fname = picked.split(/[\\/]/).pop()?.replace(/\.json$/i, '') ?? '本地补丁源';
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
      title="补丁源与差分工具设置"
      description="订阅社区 JSON 补丁清单，或配置外部 xdelta3 工具用于带二次压缩的差分补丁。"
      className="max-w-xl"
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            取消
          </Button>
          <Button type="button" onClick={() => void saveAll()} loading={saving} disabled={loading}>
            保存设置
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <section className="space-y-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            自定义 JSON 补丁源
          </h3>
          {sources.length === 0 ? (
            <p className="rounded-md border border-dashed border-border p-3 text-xs text-muted-foreground">
              暂无自定义补丁源。支持 HTTP/HTTPS 清单网址或本地 JSON 文件。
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
                    移除
                  </Button>
                </div>
              ))}
            </div>
          )}

          <div className="grid gap-2 rounded-lg border border-border p-3 sm:grid-cols-[1fr_2fr_auto]">
            <Input
              aria-label="补丁源名称"
              placeholder="名称（如：社区汉化库）"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <div className="flex gap-1.5">
              <Input
                aria-label="清单 URL 或本地路径"
                placeholder="https://.../patches.json 或本地路径"
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
                className="min-w-0 flex-1"
              />
              <Button type="button" size="sm" variant="outline" onClick={() => void pickJsonFile()}>
                本地
              </Button>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={addSource}>
              添加
            </Button>
          </div>

          <details className="rounded-md border border-border text-xs">
            <summary className="cursor-pointer px-3 py-2 font-medium text-muted-foreground">
              查看自定义 JSON 清单格式说明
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
            label="外部 xdelta3 可执行路径（可选）"
            hint="恋页已内置 IPS / BPS / 标准 VCDIFF 解码器；仅当遇到 LZMA 二次压缩的 .xdelta 时需指定 xdelta3.exe。"
          >
            <div className="flex gap-2">
              <Input
                value={xdelta3Path}
                onChange={(e) => setXdelta3Path(e.target.value)}
                placeholder="留空则尝试系统 PATH 中的 xdelta3"
              />
              <Button type="button" variant="outline" onClick={() => void pickXdelta3()}>
                浏览…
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
