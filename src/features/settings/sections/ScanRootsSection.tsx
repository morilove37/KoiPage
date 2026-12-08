/**
 * 设置页第 1 段：扫描根管理。
 *
 * 单独成文件是因为它自带一整套「读列表 / 增删 / 改深度 / 同步 asset scope」
 * 的异步状态，和页面布局没有任何耦合；留在主文件里会让「页面长什么样」
 * 被这堆业务逻辑淹掉。
 */

import { useCallback, useEffect, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';

import {
  preloadedScanRoots,
  scanRootCreate,
  scanRootDelete,
  scanRootsList,
  scanRootUpdate,
  syncAssetScope,
} from '@/lib/db';
import type { ScanRoot } from '@/types/game';
import { useScanFolderTip } from '@/features/scan/ScanFolderTip';
import { baseName, errorMessage } from '@/features/io/io';

import { Button, Section, SkeletonScanRoots, Status } from './SettingsPrimitives';

export function ScanRootsSection() {
  const [roots, setRoots] = useState<ScanRoot[]>(() => preloadedScanRoots() ?? []);
  const [loading, setLoading] = useState(() => preloadedScanRoots() === undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const scanFolderTip = useScanFolderTip();

  const reload = useCallback(async () => {
    try {
      setRoots(await scanRootsList());
      setError(null);
      // Scan roots define where cover images may be read from. The asset scope
      // is not persisted, so re-grant it whenever the root list changes —
      // otherwise covers keep rendering as placeholders until an app restart.
      try {
        await syncAssetScope();
      } catch (scopeError) {
        console.warn('[asset-scope] sync failed:', scopeError);
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function addRoot() {
    const picked = await open({ directory: true, multiple: false, title: '选择扫描根目录' });
    if (typeof picked !== 'string') return; // cancelled
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await scanRootCreate(picked);
      setInfo(`已添加扫描根：${baseName(picked)}`);
      await reload();
    } catch (e) {
      // `path` is UNIQUE, so re-adding the same directory rejects.
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function toggleEnabled(root: ScanRoot) {
    setBusy(true);
    setError(null);
    try {
      await scanRootUpdate(root.id, root.enabled === 1 ? 0 : 1, null);
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function changeDepth(root: ScanRoot, raw: string) {
    const depth = Number.parseInt(raw, 10);
    if (!Number.isFinite(depth) || depth < 1) {
      setError('最大深度必须是不小于 1 的整数');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await scanRootUpdate(root.id, null, depth);
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function removeRoot(root: ScanRoot) {
    setBusy(true);
    setError(null);
    try {
      await scanRootDelete(root.id);
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      id="settings-scan"
      title="扫描根管理"
    >
      <div className="space-y-3">
        {loading ? (
          <SkeletonScanRoots />
        ) : roots.length === 0 ? (
          <p className="text-sm text-muted-foreground">还没有扫描根目录。</p>
        ) : (
          <ul className="space-y-2">
            {roots.map((root) => (
              <li
                key={root.id}
                className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2"
              >
                <span
                  className="min-w-0 flex-1 truncate text-sm"
                  title={root.path}
                >
                  {root.path}
                </span>

                <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  启用
                  <input
                    type="checkbox"
                    checked={root.enabled === 1}
                    disabled={busy}
                    onChange={() => void toggleEnabled(root)}
                    className="h-4 w-4 accent-[hsl(var(--primary))]"
                  />
                </label>

                <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  深度
                  <input
                    type="number"
                    min={1}
                    defaultValue={root.maxDepth}
                    disabled={busy}
                    // Commit on blur/Enter rather than on every keystroke.
                    onBlur={(e) => {
                      if (Number.parseInt(e.target.value, 10) !== root.maxDepth) {
                        void changeDepth(root, e.target.value);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                    }}
                    className="w-16 rounded border border-input bg-background px-2 py-1 text-xs [.glass_&]:bg-white/5"
                  />
                </label>

                <Button
                  variant="danger"
                  disabled={busy}
                  onClick={() => void removeRoot(root)}
                >
                  删除
                </Button>
              </li>
            ))}
          </ul>
        )}

        <div className="flex items-center gap-3">
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => scanFolderTip.guard(() => void addRoot())}
          >
            添加扫描根
          </Button>
          {info ? <Status tone="ok">{info}</Status> : null}
        </div>
        {error ? <Status tone="error">{error}</Status> : null}
        {scanFolderTip.dialog}
      </div>
    </Section>
  );
}
