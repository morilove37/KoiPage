/**
 * 设置页：反馈。
 *
 * 这是唯一一条把「用户描述 + 本机日志」送出本机的链路，所以两件事写死在
 * 这里，而不是交给调用方决定：
 *
 *   1. **必须已登录好友账号**。服务端按会话身份记录提交者（管理后台据此
 *      显示昵称），未登录时按钮直接禁用并说明原因，而不是提交后报错。
 *   2. **日志默认附带，但可以关**。附带的是 `logging::export_text()` 那份
 *      已脱敏文本（token / 密码 / URL 内嵌账号在写入时就被替换成
 *      `[REDACTED]`），由 Rust 侧截断到服务端上限；前端只决定带不带。
 */

import { useEffect, useState } from 'react';

import { Select } from '@/components/ui/select';
import { friendsStatus, friendsSubmitFeedback } from '@/features/friends/api';
import type { FeedbackCategory } from '@/features/friends/api';
import { errorMessage } from '@/features/io/io';
import { useLocaleStore } from '@/lib/i18n';

import { Button, Section, Status } from './SettingsPrimitives';

const MAX_DETAIL = 4000;

const CATEGORIES: ReadonlyArray<{ value: FeedbackCategory; label: string }> = [
  { value: 'bug', label: '问题反馈' },
  { value: 'idea', label: '功能建议' },
  { value: 'other', label: '其他' },
];

export function FeedbackSection() {
  const locale = useLocaleStore(state => state.locale);
  const [account, setAccount] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [category, setCategory] = useState<FeedbackCategory>('bug');
  const [detail, setDetail] = useState('');
  const [includeLogs, setIncludeLogs] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void friendsStatus()
      .then(status => { if (alive) setAccount(status.account ? `@${status.account.username}` : null); })
      // 读不到状态按「未登录」处理：宁可不发，也不发一条没有身份的反馈。
      .catch(() => { if (alive) setAccount(null); })
      .finally(() => { if (alive) setLoaded(true); });
    return () => { alive = false; };
  }, []);

  const length = detail.trim().length;
  const ready = account !== null && length > 0 && length <= MAX_DETAIL && !busy;

  async function submit() {
    if (!ready) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const result = await friendsSubmitFeedback({ category, detail: detail.trim(), includeLogs, locale });
      setDetail('');
      setSuccess(result.duplicate
        ? '这条反馈刚刚已经提交过，维护者那边会按同一条处理。'
        : '反馈已提交，维护者会尽快查看。感谢你的帮助！');
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      id="settings-feedback"
      title="反馈"
      description="把遇到的问题或想要的功能直接发给维护者，可以连同本机日志一起提交，方便定位问题。"
    >
      {!loaded ? <Status tone="info">正在读取账号状态…</Status> : null}

      {loaded && !account ? (
        <Status tone="info">
          反馈需要好友账号：请先在「好友」页登录，服务端才能把反馈和你对上。本机游戏库、存档不受影响。
        </Status>
      ) : null}

      {account ? (
        <div className="space-y-3">
          <p className="text-sm">
            提交者：<span className="font-medium">{account}</span>
          </p>

          <div className="grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)] sm:items-start">
            <label className="text-sm" htmlFor="feedback-category">
              <span className="text-xs text-muted-foreground">类别</span>
              <Select<FeedbackCategory>
                id="feedback-category"
                value={category}
                onValueChange={setCategory}
                options={CATEGORIES}
                disabled={busy}
                aria-label="反馈类别"
              />
            </label>

            <label className="text-sm" htmlFor="feedback-detail">
              <span className="flex items-center justify-between text-xs text-muted-foreground">
                <span>问题描述</span>
                <span className={length > MAX_DETAIL ? 'text-destructive' : undefined}>
                  {length} / {MAX_DETAIL}
                </span>
              </span>
              <textarea
                id="feedback-detail"
                value={detail}
                disabled={busy}
                rows={6}
                spellCheck={false}
                placeholder="例如：在游戏库里把排序切成手动排序后，拖动卡片没有反应。"
                onChange={event => setDetail(event.target.value)}
                className="mt-1 w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              />
            </label>
          </div>

          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={includeLogs}
              disabled={busy}
              onChange={event => setIncludeLogs(event.target.checked)}
              className="mt-0.5 size-4 shrink-0 accent-primary"
            />
            <span className="text-xs leading-relaxed text-muted-foreground">
              附带最近的运行日志（默认勾选）。日志在写入磁盘前已自动隐藏密码、令牌与网址里的账号，只保留出错信息与操作记录。
            </span>
          </label>

          <div className="flex items-center gap-2">
            <Button variant="primary" disabled={!ready} onClick={() => void submit()}>
              {busy ? '正在提交…' : '提交反馈'}
            </Button>
            <span className="text-xs text-muted-foreground">同一账号 10 分钟内最多 5 条。</span>
          </div>

          {error ? <Status tone="error">提交失败：{error}</Status> : null}
          {success ? <Status tone="ok">{success}</Status> : null}
        </div>
      ) : null}
    </Section>
  );
}
