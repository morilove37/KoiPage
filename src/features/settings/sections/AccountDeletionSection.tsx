/**
 * 设置页第 7 段：账号注销（设计项 15）。
 *
 * 这是全页唯一会不可逆破坏服务器数据的表单，值得独占一个文件：
 * 「输入 @用户名 → 确认对话框 → 调后端 → 清本地身份」这条链路一旦被
 * 混进别的 section，改动风险会明显变高。
 */

import { useEffect, useState } from 'react';

import { SecurityEmailCode } from '@/features/friends/SecurityEmailCode';
import { ConfirmDialog } from '@/components/ui/dialog';
import { friendsDeleteAccount, friendsResumeDeletion, friendsStatus } from '@/features/friends/api';
import { useFriendsStore } from '@/features/friends/store';
import type { Account } from '@/features/friends/types';
import { errorMessage } from '@/features/io/io';
import { useTranslate } from '@/lib/i18n';

import { Button, Section, Status } from './SettingsPrimitives';

/**
 * Two-step destructive flow: type the account's own `@username`, then confirm
 * in a destructive ConfirmDialog. On success the cached frontend identity is
 * dropped (`useFriendsStore.invalidate()`); a failed call surfaces the backend
 * error and never claims success.
 */
export function AccountDeletionSection() {
  const t = useTranslate();
  const [account, setAccount] = useState<Account | null>(null);
  const [deletionPending, setDeletionPending] = useState(false);
  const [resumePassword, setResumePassword] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [typed, setTyped] = useState('');
  const [emailCode,setEmailCode] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoaded(false);
    setLoadError(null);
    void friendsStatus()
      .then(status => { if (alive) { setAccount(status.account); setDeletionPending(status.deletionPending === true); } })
      .catch(cause => { if (alive) setLoadError(errorMessage(cause)); })
      .finally(() => { if (alive) setLoaded(true); });
    return () => { alive = false; };
  }, [reload]);

  const required = account ? `@${account.username}` : '';
  const matches = account !== null && typed.trim() === required;

  async function removeAccount(reauthenticate = false) {
    if ((!account && !deletionPending) || busy) return;
    setBusy(true);
    setDeleteError(null);
    setSuccess(false);
    try {
      if (reauthenticate && account) await friendsResumeDeletion(resumePassword, account.id);
      else await friendsDeleteAccount(account?.id,emailCode);
      useFriendsStore.getState().invalidate();
      setAccount(null);
      setDeletionPending(false);
      setTyped('');
      setConfirming(false);
      setSuccess(true);
    } catch (cause) {
      setConfirming(false);
      setDeleteError(errorMessage(cause));
      try { setDeletionPending((await friendsStatus()).deletionPending === true); } catch { /* Keep the existing pending state. */ }
    } finally {
      setEmailCode('');
      setResumePassword('');
      setBusy(false);
    }
  }

  return (
    <Section
      id="settings-account"
      title={t('settingsUi.accountDeletion.title')}
      description={t('settingsUi.accountDeletion.description')}
    >
      <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3">
        <p className="text-sm font-medium text-destructive">{t('settingsUi.accountDeletion.dangerTitle')}</p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {t('settingsUi.accountDeletion.dangerDescription')}
        </p>
      </div>
      {!loaded ? <Status tone="info">{t('settingsUi.accountDeletion.readingAccount')}</Status> : null}
      {loadError ? <div className="mt-3 space-y-2">
        <Status tone="error">{t('settingsUi.accountDeletion.loadFailed', { error: loadError })}</Status>
        <Button onClick={() => setReload(value => value + 1)}>{t('settingsUi.accountDeletion.reload')}</Button>
      </div> : null}
      {loaded && !loadError && !account && !success && !deletionPending ? <Status tone="info">{t('settingsUi.accountDeletion.notLoggedIn')}</Status> : null}
      {deletionPending ? <div className="mt-3 space-y-2">
        <Status tone="info">{t('settingsUi.accountDeletion.pending')}</Status>
        <Button disabled={busy} onClick={() => void removeAccount()}>{busy ? t('settingsUi.accountDeletion.confirming') : t('settingsUi.accountDeletion.retryConfirm')}</Button>
        {account ? <details data-disclosure className="rounded-md border border-border p-3"><summary className="cursor-pointer text-sm">{t('settingsUi.accountDeletion.reauthSummary')}</summary>
          <p className="mt-2 text-xs text-muted-foreground">{t('settingsUi.accountDeletion.reauthOnly', { username: account.username })}</p>
          <input type="password" autoComplete="current-password" aria-label={t('settingsUi.accountDeletion.reauthPasswordAria')} value={resumePassword} disabled={busy} onChange={event => setResumePassword(event.target.value)} className="mt-2 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm"/>
          <div className="mt-2"><Button disabled={busy || resumePassword.length < 12} onClick={() => void removeAccount(true)}>{t('settingsUi.accountDeletion.reauthConfirm')}</Button></div>
        </details> : null}
      </div> : null}
      {account && !deletionPending ? <div className="mt-3 space-y-2">
        <p className="text-sm">{t('settingsUi.accountDeletion.currentAccount')}<span className="font-medium">{required}</span>{account.nickname && account.nickname !== account.username ? t('settingsUi.accountDeletion.nicknameSuffix', { nickname: account.nickname }) : ''}</p>
        <label className="block text-sm" htmlFor="account-delete-confirm">
          <span className="text-xs text-muted-foreground">{t('settingsUi.accountDeletion.typePrefix')} <span className="select-text font-medium text-foreground">{required}</span> {t('settingsUi.accountDeletion.typeSuffix')}</span>
          <input
            id="account-delete-confirm"
            value={typed}
            disabled={busy}
            autoComplete="off"
            spellCheck={false}
            placeholder={required}
            onChange={event => setTyped(event.target.value)}
            className="mt-1 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          />
        </label>
        {account.emailBound && <SecurityEmailCode key={account.id} purpose="delete" masked={account.emailMasked} value={emailCode} onChange={setEmailCode} disabled={busy}/>}
        <Button variant="danger" disabled={!matches || busy || (account.emailBound && emailCode.length!==6)} onClick={() => setConfirming(true)}>{t('settingsUi.accountDeletion.deleteButton')}</Button>
      </div> : null}
      {deleteError ? <Status tone="error">{t('settingsUi.accountDeletion.deleteFailed', { error: deleteError })}</Status> : null}
      {success ? <Status tone="ok">{t('settingsUi.accountDeletion.success')}</Status> : null}
      <ConfirmDialog
        open={confirming}
        title={t('settingsUi.accountDeletion.confirmTitle')}
        confirmText={t('settingsUi.accountDeletion.confirmButton')}
        destructive
        busy={busy}
        description={<div className="space-y-2 text-sm">
          <p>{t('settingsUi.accountDeletion.confirmPart1Prefix')} <span className="select-text font-medium">{required}</span>{t('settingsUi.accountDeletion.confirmPart1Suffix')}</p>
          <p>{t('settingsUi.accountDeletion.confirmPart2')}</p>
        </div>}
        onCancel={() => { if (!busy) setConfirming(false); }}
        onConfirm={() => void removeAccount()}
      />
    </Section>
  );
}
