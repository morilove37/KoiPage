// i18n: 本文件的标题、状态徽章、说明段落、按钮文案、开关与页脚许可文字已接入 i18n；
// 仍保留中文的是 launch/quit 等操作返回的 toast 文案（带动态版本与状态分支，留待后续统一处理）
// 以及后端返回的错误消息（经 errorMessage 原样透出）。
import { useToast } from '@/components/Toast';
import { useCallback, useEffect, useRef, useState } from 'react';
import { openPath, openUrl, revealItemInDir } from '@tauri-apps/plugin-opener';
import { Button } from '@/components/ui/button';
import { settingsGet, settingsSet } from '@/lib/db';
import { errorMessage } from '@/features/io/io';
import { useTranslate } from '@/lib/i18n';
import { startVisibilityInterval } from '@/lib/visibility-interval';
import { cn } from '@/lib/utils';
import { lunaLaunch, lunaQuit, lunaStatus } from './io';
import type { LunaStatus } from './io';

const DOCS = 'https://docs.lunatranslator.org/zh/README';
const USAGE = 'https://docs.lunatranslator.org/zh/basicuse';
const PROJECT = 'https://github.com/HIllya51/LunaTranslator';

export function LunaToolSection() {
  const t = useTranslate();
  const [status, setStatus] = useState<LunaStatus | null>(null);
  const [autostart, setAutostart] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const alive = useRef(true);
  const operation = useRef(false);
  const reading = useRef(false);

  const refresh = useCallback(async () => {
    const next = await lunaStatus();
    if (alive.current) setStatus(next);
    return next;
  }, []);
  useEffect(() => {
    alive.current = true;
    const preference = settingsGet('luna_autostart').then(value => {
      if (alive.current) setAutostart(['1', 'true', 'yes', 'on'].includes(value?.trim().toLowerCase() ?? ''));
    });
    void Promise.allSettled([refresh(), preference]).then(results => {
      const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failed && alive.current) setError(errorMessage(failed.reason));
    })
      .finally(() => { if (alive.current) setLoading(false); });
    return () => { alive.current = false; };
  }, [refresh]);
  useEffect(() => {
    if (loading) return;
    const poll = () => {
      // 第二道防线：startVisibilityInterval 已经在隐藏时清掉定时器，这里再挡一次
      // 排队中的 tick（和 lib/visibility-interval.ts 里 tick 的写法保持一致）。
      if (document.visibilityState !== 'visible' || operation.current || reading.current) return;
      reading.current = true;
      void refresh().catch(e => { if (alive.current) setError(errorMessage(e)); }).finally(() => { reading.current = false; });
    };
    // 用项目统一的可见性定时器代替裸 setInterval：最小化的 Tauri 窗口不等于
    // 隐藏的浏览器标签页，浏览器节流不一定生效，裸定时器会每 3 秒空转一次 IPC。
    // 该工具自带 visibilitychange 处理并在重新可见时补一次 tick，所以原先手写的
    // window.addEventListener('focus', poll) 必须删掉，否则会重复触发。
    return startVisibilityInterval(3000, poll, { immediate: false });
  }, [loading, refresh]);

  async function act(task: () => Promise<string | null>) {
    if (operation.current || loading) return;
    operation.current = true; setBusy(true); setError(null); void 0;
    try {
      const result = await task();
      if (alive.current && result) toast(result);
    } catch (e) { if (alive.current) setError(errorMessage(e)); }
    finally { operation.current = false; if (alive.current) setBusy(false); }
  }
  async function launch() {
    const started = await lunaLaunch();
    let next = await refresh();
    for (let i = 0; started && !next.running && i < 5; i++) {
      await new Promise(resolve => window.setTimeout(resolve, 400));
      next = await refresh();
    }
    return !started ? '内置 LunaTranslator 已在运行。'
      : next.running ? '已启动 LunaTranslator，请在翻译器中选择文本提取方式与翻译接口。' : '已请求启动 LunaTranslator，请稍候；若未出现，请查看官方教程。';
  }
  async function quit() {
    try {
      const stopped = await lunaQuit();
      await refresh();
      return stopped ? 'LunaTranslator 已退出。' : 'LunaTranslator 当前未运行。';
    } catch (e) {
      await refresh().catch(() => {});
      throw e;
    }
  }
  return <div data-luna-tools className="space-y-4">
    <div className="space-y-2 rounded-lg border border-border bg-primary/5 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">{t('tools.lunaTitle')} {status?.version ?? '12.1.2.9'}</p>
        <span role="status" className={cn('rounded-full px-2 py-0.5 text-[11px]', status?.running ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-muted text-muted-foreground')}>
          {loading ? t('tools.preparing') : status?.running ? t('tools.running') : status?.available ? t('tools.idle') : t('tools.unavailable')}
        </span>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">{t('tools.lunaDescription')}</p>
      <p className="text-xs leading-relaxed text-muted-foreground">{t('tools.lunaOfflineHint')}</p>
      {status?.path ? <p className="break-all text-[11px] text-muted-foreground" title={status.path}>{t('tools.lunaPath', { path: status.path })}</p> : null}
    </div>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={loading || busy || !status?.available || status.running} loading={busy} onClick={() => void act(launch)}>{status?.running ? t('tools.lunaLaunched') : t('tools.lunaLaunch')}</Button>
      <Button size="sm" variant="outline" disabled={loading || busy || !status?.running} onClick={() => void act(quit)}>{t('tools.lunaQuit')}</Button>
      <Button size="sm" variant="outline" disabled={loading || busy || !status?.path} onClick={() => void act(async () => { await revealItemInDir(status!.path); return null; })}>{t('tools.lunaOpenDir')}</Button>
      <Button size="sm" variant="outline" disabled={loading || busy} onClick={() => void act(async () => { await refresh(); return '已重新检查内置 LunaTranslator。'; })}>{t('tools.lunaRecheck')}</Button>
      <Button size="sm" variant="ghost" onClick={() => { void openUrl(USAGE).catch(e => setError(errorMessage(e))); }}>{t('tools.lunaGuide')}</Button>
    </div>
    <div className="flex items-center justify-between gap-4 border-t border-border pt-4">
      <div className="space-y-1"><h3 id="luna-autostart-label" className="text-sm font-medium">{t('tools.lunaAutostart')}</h3><p className="text-xs leading-relaxed text-muted-foreground">{t('tools.lunaAutostartHint')}</p></div>
      <button type="button" role="switch" aria-labelledby="luna-autostart-label" aria-checked={autostart} disabled={loading || busy || (!autostart && !status?.available)}
        onClick={() => void act(async () => { const next = !autostart; await settingsSet('luna_autostart', next ? '1' : '0'); if (alive.current) setAutostart(next); return next ? '已开启 Luna 随游戏启动。' : '已关闭 Luna 随游戏启动。'; })}
        className={cn('relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50', autostart ? 'bg-primary' : 'bg-muted-foreground/40')}>
        <span className={cn('inline-block h-4 w-4 rounded-full bg-white transition-transform', autostart ? 'translate-x-6' : 'translate-x-1')} />
      </button>
    </div>
    <p className="text-[11px] leading-relaxed text-muted-foreground">{t('tools.lunaFooter')}</p>
    <div className="flex flex-wrap gap-x-4 gap-y-2 text-[11px] text-muted-foreground">
      <button type="button" className="text-primary hover:underline" onClick={() => { void openUrl(PROJECT).catch(e => setError(errorMessage(e))); }}>{t('tools.lunaProject')}</button>
      <button type="button" className="text-primary hover:underline" onClick={() => { void openUrl(DOCS).catch(e => setError(errorMessage(e))); }}>{t('tools.lunaDocs')}</button>
      <button type="button" disabled={!status?.licensePath} className="text-primary hover:underline disabled:opacity-50" onClick={() => { if (status) void openPath(status.licensePath).catch(e => setError(errorMessage(e))); }}>{t('tools.lunaLicense')}</button>
      <button type="button" disabled={!status?.sourcePath} className="text-primary hover:underline disabled:opacity-50" onClick={() => { if (status) void revealItemInDir(status.sourcePath).catch(e => setError(errorMessage(e))); }}>{t('tools.lunaSource')}</button>
    </div>
    {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
  </div>;
}
