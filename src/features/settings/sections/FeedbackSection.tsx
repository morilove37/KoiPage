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
import { useLocaleStore, useTranslate } from '@/lib/i18n';

import { Button, Section, Status } from './SettingsPrimitives';

const MAX_DETAIL = 4000;

const CATEGORY_VALUES: readonly FeedbackCategory[] = ['bug', 'idea', 'other'];

export function FeedbackSection() {
  const t = useTranslate();
  const locale = useLocaleStore(state => state.locale);
  const [account, setAccount] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [category, setCategory] = useState<FeedbackCategory>('bug');
  const [detail, setDetail] = useState('');
  const [includeLogs, setIncludeLogs] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<null | { duplicate: boolean }>(null);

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
      setSuccess({ duplicate: result.duplicate });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      id="settings-feedback"
      title={t('settingsUi.feedback.title')}
      description={t('settingsUi.feedback.description')}
    >
      {!loaded ? <Status tone="info">{t('settingsUi.feedback.readingAccount')}</Status> : null}

      {loaded && !account ? (
        <Status tone="info">
          {t('settingsUi.feedback.needAccount')}
        </Status>
      ) : null}

      {account ? (
        <div className="space-y-3">
          <p className="text-sm">
            {t('settingsUi.feedback.submitter')}<span className="font-medium">{account}</span>
          </p>

          <div className="grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)] sm:items-start">
            <label className="text-sm" htmlFor="feedback-category">
              <span className="text-xs text-muted-foreground">{t('settingsUi.feedback.category')}</span>
              <Select<FeedbackCategory>
                id="feedback-category"
                value={category}
                onValueChange={setCategory}
                options={CATEGORY_VALUES.map(value => ({ value, label: t(`settingsUi.feedback.category.${value}`) }))}
                disabled={busy}
                aria-label={t('settingsUi.feedback.categoryAria')}
              />
            </label>

            <label className="text-sm" htmlFor="feedback-detail">
              <span className="flex items-center justify-between text-xs text-muted-foreground">
                <span>{t('settingsUi.feedback.detailLabel')}</span>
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
                placeholder={t('settingsUi.feedback.detailPlaceholder')}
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
              {t('settingsUi.feedback.includeLogs')}
            </span>
          </label>

          <div className="flex items-center gap-2">
            <Button variant="primary" disabled={!ready} onClick={() => void submit()}>
              {busy ? t('settingsUi.feedback.submitting') : t('settingsUi.feedback.submit')}
            </Button>
            <span className="text-xs text-muted-foreground">{t('settingsUi.feedback.rateLimit')}</span>
          </div>

          {error ? <Status tone="error">{t('settingsUi.feedback.submitFailed', { error })}</Status> : null}
          {success ? <Status tone="ok">{t(success.duplicate ? 'settingsUi.feedback.duplicate' : 'settingsUi.feedback.success')}</Status> : null}
        </div>
      ) : null}
    </Section>
  );
}
