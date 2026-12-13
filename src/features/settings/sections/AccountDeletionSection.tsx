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

import { Button, Section, Status } from './SettingsPrimitives';

/**
 * Two-step destructive flow: type the account's own `@username`, then confirm
 * in a destructive ConfirmDialog. On success the cached frontend identity is
 * dropped (`useFriendsStore.invalidate()`); a failed call surfaces the backend
 * error and never claims success.
 */
export function AccountDeletionSection() {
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
  const [success, setSuccess] = useState<string | null>(null);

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
    setSuccess(null);
    try {
      if (reauthenticate && account) await friendsResumeDeletion(resumePassword, account.id);
      else await friendsDeleteAccount(account?.id,emailCode);
      useFriendsStore.getState().invalidate();
      setAccount(null);
      setDeletionPending(false);
      setTyped('');
      setConfirming(false);
      setSuccess('账号已注销，本机登录状态已清除。本机游戏库、存档与资料未受影响。');
    } catch (cause) {
      setConfirming(false);
      setDeleteError(`注销失败：${errorMessage(cause)}`);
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
      title="账号注销"
      description="永久删除好友账号及其服务器数据，此操作不可恢复。"
    >
      <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3">
        <p className="text-sm font-medium text-destructive">危险操作</p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          删除账号、好友关系及云端同步数据，本机游戏库与存档保留。
        </p>
      </div>
      {!loaded ? <Status tone="info">正在读取账号状态…</Status> : null}
      {loadError ? <div className="mt-3 space-y-2">
        <Status tone="error">无法读取账号状态：{loadError}</Status>
        <Button onClick={() => setReload(value => value + 1)}>重新读取</Button>
      </div> : null}
      {loaded && !loadError && !account && !success && !deletionPending ? <Status tone="info">当前未登录好友账号。请先在「好友」页登录，再回来注销。</Status> : null}
      {deletionPending ? <div className="mt-3 space-y-2">
        <Status tone="info">上次注销结果尚待确认，好友同步已暂停，登录凭据已保留。请重试确认；只有服务器确认认证账号已删除后才会显示完成。</Status>
        <Button disabled={busy} onClick={() => void removeAccount()}>{busy ? '正在确认…' : '重试并确认注销结果'}</Button>
        {account ? <details className="rounded-md border border-border p-3"><summary className="cursor-pointer text-sm">原登录会话已失效？验证原账号后继续注销</summary>
          <p className="mt-2 text-xs text-muted-foreground">仅验证 @{account.username}，不会切换注销对象。</p>
          <input type="password" autoComplete="current-password" aria-label="原注销账号的密码" value={resumePassword} disabled={busy} onChange={event => setResumePassword(event.target.value)} className="mt-2 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm"/>
          <div className="mt-2"><Button disabled={busy || resumePassword.length < 12} onClick={() => void removeAccount(true)}>验证原账号并继续注销</Button></div>
        </details> : null}
      </div> : null}
      {account && !deletionPending ? <div className="mt-3 space-y-2">
        <p className="text-sm">当前账号：<span className="font-medium">{required}</span>{account.nickname && account.nickname !== account.username ? `（${account.nickname}）` : ''}</p>
        <label className="block text-sm" htmlFor="account-delete-confirm">
          <span className="text-xs text-muted-foreground">输入 <span className="select-text font-medium text-foreground">{required}</span> 以确认注销</span>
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
        <Button variant="danger" disabled={!matches || busy || (account.emailBound && emailCode.length!==6)} onClick={() => setConfirming(true)}>注销账号</Button>
      </div> : null}
      {deleteError ? <Status tone="error">{deleteError}</Status> : null}
      {success ? <Status tone="ok">{success}</Status> : null}
      <ConfirmDialog
        open={confirming}
        title="确认注销账号？"
        confirmText="永久注销账号"
        destructive
        busy={busy}
        description={<div className="space-y-2 text-sm">
          <p>将删除账号 <span className="select-text font-medium">{required}</span>，以及好友关系、公开游戏库和游玩记录同步数据。</p>
          <p>此操作不可恢复，也无法找回。本机游戏库、存档与资料不受影响。</p>
        </div>}
        onCancel={() => { if (!busy) setConfirming(false); }}
        onConfirm={() => void removeAccount()}
      />
    </Section>
  );
}
