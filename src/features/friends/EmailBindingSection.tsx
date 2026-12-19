import {useEffect,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Field,Input} from '@/components/ui/input';
import {useToast} from '@/components/Toast';
import {errorMessage} from '@/features/io/io';
import {useTranslate} from '@/lib/i18n';
import * as api from './api';
import type {Account,FriendsStatus} from './types';

export function EmailBindingSection({
  account,
  disabled,
  onBound,
}:{
  account:Account;
  disabled:boolean;
  onBound:(status:FriendsStatus)=>void;
}){
  const t=useTranslate();
  const toast=useToast();
  const bound=account.emailBound===true;
  const [open,setOpen]=useState(false);
  const [email,setEmail]=useState('');
  const [code,setCode]=useState('');
  const [currentPassword,setCurrentPassword]=useState('');
  const [cooldown,setCooldown]=useState(0);
  const [sending,setSending]=useState(false);
  const [saving,setSaving]=useState(false);
  const [localError,setLocalError]=useState('');

  useEffect(()=>{
    if(cooldown<=0)return;
    const timer=window.setTimeout(()=>setCooldown(value=>Math.max(0,value-1)),1000);
    return()=>window.clearTimeout(timer);
  },[cooldown]);

  async function sendCode(){
    const trimmed=email.trim();
    if(!trimmed||sending||saving||disabled||cooldown>0)return;
    setSending(true);
    setLocalError('');
    try{
      await api.sendFriendsEmailCode({purpose:bound?'change':'bind',email:trimmed});
      setCooldown(60);
      toast(t('friends.emailCodeSent'));
    }catch(cause){
      setLocalError(errorMessage(cause));
    }finally{
      setSending(false);
    }
  }

  async function submit(event:React.FormEvent){
    event.preventDefault();
    if(saving||sending||disabled)return;
    setSaving(true);
    setLocalError('');
    try{
      const next=await api.bindFriendsEmail({
        email:email.trim(),
        code:code.trim(),
        ...(bound?{currentPassword}:{}),
      });
      setEmail('');
      setCode('');
      setCurrentPassword('');
      setCooldown(0);
      setOpen(false);
      onBound(next);
      toast(bound?t('friends.emailChanged'):t('friends.emailBoundSuccess'));
    }catch(cause){
      setLocalError(errorMessage(cause));
    }finally{
      setSaving(false);
    }
  }

  return <div className="space-y-3 rounded-lg border border-border/70 bg-muted/30 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
        <p className="text-xs font-medium">{t('friends.emailSecurityTitle')}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {bound
            ? t('friends.emailBoundStatus',{email:account.emailMasked||'***'})
            : t('friends.emailUnboundStatus')}
        </p>
      </div>
      <Button type="button" size="sm" variant="outline" disabled={disabled||saving} onClick={()=>{setOpen(value=>!value);setLocalError('');}}>
        {open?t('common.cancel'):bound?t('friends.changeEmailAction'):t('friends.bindEmailAction')}
      </Button>
    </div>
    {!bound?<div role="alert" className="flex items-start gap-2.5 rounded-md border border-amber-500/70 bg-amber-500/10 px-3 py-2.5 text-amber-800 dark:border-amber-400/60 dark:bg-amber-400/10 dark:text-amber-200">
      <span aria-hidden="true" className="mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-full bg-amber-500 text-xs font-black leading-none text-white dark:bg-amber-400 dark:text-zinc-950">!</span>
      <div className="min-w-0 space-y-0.5">
        <p className="text-sm font-bold leading-snug">{t('friends.emailUnboundWarningTitle')}</p>
        <p className="text-xs font-medium leading-relaxed">{t('friends.emailUnboundWarning')}</p>
      </div>
    </div>:null}
    {open?<form className="space-y-3 border-t border-border/60 pt-3" onSubmit={e=>void submit(e)}>
      {localError?<p role="alert" className="text-xs text-destructive">{localError}</p>:null}
      {bound?<Field label={t('friends.currentPassword')}>
        <Input type="password" required minLength={12} maxLength={72} pattern="[!-~]{12,72}" title={t('friends.passwordRuleTitle')} autoComplete="current-password" value={currentPassword} onChange={e=>setCurrentPassword(e.target.value)} disabled={disabled||saving}/>
      </Field>:null}
      <Field label={bound?t('friends.newEmail'):t('friends.email')} hint={bound?t('friends.changeEmailHint'):t('friends.bindEmailHint')}>
        <div className="flex gap-2">
          <Input type="email" required autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} disabled={disabled||saving||sending} className="min-w-0 flex-1"/>
          <Button type="button" size="sm" variant="outline" disabled={disabled||saving||sending||cooldown>0||!email.trim()} onClick={()=>void sendCode()}>
            {sending?t('friends.sendingCode'):cooldown>0?t('friends.resendCooldown',{seconds:cooldown}):t('friends.sendCode')}
          </Button>
        </div>
      </Field>
      <Field label={t('friends.emailCode')}>
        <Input type="text" inputMode="numeric" required minLength={6} maxLength={6} pattern="\d{6}" autoComplete="one-time-code" value={code} onChange={e=>setCode(e.target.value)} disabled={disabled||saving}/>
      </Field>
      <p className="text-xs leading-relaxed text-muted-foreground">{t('friends.emailBindingNotice')}</p>
      <Button type="submit" size="sm" disabled={disabled||saving}>
        {saving?t('friends.processing'):bound?t('friends.submitChangeEmail'):t('friends.submitBindEmail')}
      </Button>
    </form>:null}
  </div>;
}
