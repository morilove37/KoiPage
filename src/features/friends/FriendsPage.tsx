/**
 * i18n 状态：页面标题与副标题、侧栏导航与好友码区、登录/注册表单的字段标签与
 * 按钮、资料与隐私区块、发现好友与好友列表的区块标题、空态、主要按钮、确认框
 * 都已接入 `t()`。
 * 仍保留中文的部分：`offlineStatusLabel()`（在 `./model`，不在本次可改范围）、
 * `formatSyncTime()` 的 `zh-CN` 日期格式、后端返回的错误消息（`errorMessage()`
 * 原样透出），以及带用户名的长句 toast（留到后续统一处理）。
 */
import {useCallback,useEffect,useRef,useState} from 'react';
import {Link,useSearchParams} from 'react-router-dom';
import {GeometryIcon} from '@/components/ui/geometry-icon';
import {cn} from '@/lib/utils';
import {startVisibilityInterval} from '@/lib/visibility-interval';
import {MailboxPanel} from './MailboxPanel';
import {useMailbox} from './useMailbox';
import {Button,buttonClassName} from '@/components/ui/button';
import {Card,CardContent,CardHeader,CardTitle} from '@/components/ui/card';
import {Field,Input} from '@/components/ui/input';
import {Badge} from '@/components/ui/badge';
import {ConfirmDialog} from '@/components/ui/dialog';
import {formatPlayTime} from '@/types/game';
import {writeText} from '@tauri-apps/plugin-clipboard-manager';
import {useTranslate} from '@/lib/i18n';
import {errorMessage} from '@/features/io/io';
import {LegalDocuments} from '@/features/legal/LegalDocuments';
import {RegistrationConsent} from '@/features/legal/RegistrationConsent';
import {emptyRegistrationConsent,isRegistrationConsentValid,isPolicyService} from '@/features/legal/consent';
import * as api from './api';
import {startFriendsPolling} from './polling';
import {clearSnapshotCache,createSnapshotController,elapsedSeconds,normalizePrivacy,offlineStatusLabel,readFriendsSnapshot,sortFriends} from './model';
import {useFriendsStore} from './store';
import {FriendAvatar as Avatar} from './FriendAvatar';
import {avatarPreset} from './avatar-catalog';
import {AvatarPickerDialog} from './AvatarPickerDialog';
import {ReportDialog} from './ReportDialog';
import {useToast} from '@/components/Toast';
import {TitleBadges} from './TitleBadge';
import {TitleRedemption,TitleSettings,useTitleActions,visibleTitles} from './TitleSettings';
import type {Account,FriendsStatus,ViewSnapshot,HideableGame,UserSearchResult,FriendRelation,TitleState} from './types';
import type {ReportReason} from './api';

function formatSyncTime(value:string|number|null|undefined):string|null{
  if(value===null||value===undefined||value==='')return null;
  const date=typeof value==='number'?new Date(value*1000):new Date(value);
  return Number.isNaN(date.getTime())?null:date.toLocaleString('zh-CN');
}
/** 关系标签要跟着界面语言走，所以把 `t` 传进来而不是在模块级写死中文。 */
function relationLabel(relation:FriendRelation,t:(key:string)=>string):string{
  return relation==='friend'?t('friends.relationFriend'):relation==='incoming'?t('friends.relationIncoming'):relation==='outgoing'?t('friends.relationOutgoing'):t('friends.relationNone');
}

interface ReportTarget {id:string;username:string;nickname:string;gameKey:string|null;defaultReason:ReportReason}

export default function FriendsPage(){
  const t=useTranslate();
  const status=useFriendsStore(s=>s.status),account=status?.account;
  // The effects below only care about *which* account is signed in, so they key
  // on the id. Reading the whole `account` object would make every profile edit
  // tear down and rebuild the snapshot controller and the polling loop.
  const accountId=account?.id;
  const [params,setParams]=useSearchParams();
  const tab=params.get('tab')??'friends';
  const section=['friends','mail','discover','settings'].includes(tab)?tab:'friends';
  const go=(value:string)=>setParams(value==='friends'?{}:{tab:value});
  const mail=useMailbox(account?.id);
  const toast=useToast();
  useEffect(()=>{setSearchResults(null);setAddTarget(null);setReportTarget(null);setConfirm(null);setNewPassword('');setTitleState(null);setTitleSupported(null);setAvatarOpen(false);},[account?.id]);
  const [viewState,setViewState]=useState<{accountId:string;value:ViewSnapshot|null}>(()=>({accountId:account?.id??'',value:account?readFriendsSnapshot(account.id):null})),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const view=viewState.accountId===account?.id?viewState.value:null;
  const [mode,setMode]=useState<'login'|'register'|'reset'>('login'),[username,setUsername]=useState(''),[password,setPassword]=useState(''),[resetCode,setResetCode]=useState('');
  const [registrationConsent,setRegistrationConsent]=useState(emptyRegistrationConsent);
  const [nickname,setNickname]=useState(''),[avatar,setAvatar]=useState(0),[newPassword,setNewPassword]=useState('');
  const [avatarOpen,setAvatarOpen]=useState(false);
  const [addQuery,setAddQuery]=useState(''),[searching,setSearching]=useState(false),[searchResults,setSearchResults]=useState<UserSearchResult[]|null>(null),[addTarget,setAddTarget]=useState<UserSearchResult|null>(null);
  const [reportTarget,setReportTarget]=useState<ReportTarget|null>(null);
  const [games,setGames]=useState<HideableGame[]>([]),[query,setQuery]=useState(''),[clock,setClock]=useState(Date.now());
  const [friendQuery,setFriendQuery]=useState(''),[onlineOnly,setOnlineOnly]=useState(false);
  const [titleState,setTitleState]=useState<TitleState|null>(null);
  const [confirm,setConfirm]=useState<{action:'remove'|'block';user:Account}|null>(null);
  const controller=useRef<ReturnType<typeof createSnapshotController>|null>(null);
  const active=useRef(true);
  const refreshStatus=useCallback(async()=>{const state=useFriendsStore.getState(),epoch=state.epoch;const next=await api.friendsStatus();if(active.current)state.apply(next,epoch);return next;},[]);
  useEffect(()=>{active.current=true;void refreshStatus().catch(e=>{if(active.current)setError(errorMessage(e));});return()=>{active.current=false;};},[refreshStatus]);
  useEffect(()=>{let alive=true;setGames([]);if(accountId)void api.friendsLibraryGames().then(value=>{if(alive)setGames(value);}).catch(()=>{});return()=>{alive=false;};},[accountId]);
  useEffect(()=>{setNickname(account?.nickname??'');setAvatar(avatarPreset(account?.avatar??0).id);},[accountId,account?.nickname,account?.avatar]);
  useEffect(()=>{
    if(!accountId){setViewState({accountId:'',value:null});clearSnapshotCache();return;}
    let alive=true;
    const next=createSnapshotController({accountId,load:api.friendsSnapshot,onChange:v=>{if(alive){setViewState({accountId,value:v});if(v&&!v.stale){setError(current=>current.includes('FRIENDS_NETWORK')?'':current);void refreshStatus().catch(()=>{});}}},onError:e=>{if(alive){setError(errorMessage(e));void refreshStatus().catch(()=>{});}}});
    controller.current=next;
    const stopPolling=startFriendsPolling(()=>next.refresh());
    return()=>{alive=false;stopPolling();next.dispose();if(controller.current===next)controller.current=null;};
  },[accountId,refreshStatus]);
  useEffect(()=>{const stop=startVisibilityInterval(1000,()=>setClock(Date.now()),{immediate:false});return stop;},[]);
  const [titleSupported,setTitleSupported]=useState<boolean|null>(null);
  const [titleAttempt,setTitleAttempt]=useState(0);
  useEffect(()=>{
    if(!accountId){setTitleState(null);setTitleSupported(null);return;}
    let alive=true;
    api.friendsTitleState().then(value=>{if(!alive)return;setTitleState(value);setTitleSupported(value!==null);}).catch(cause=>{
      if(!alive)return;
      // 旧版好友服务不提供头衔接口。
      if(String(cause).includes('FRIENDS_UNAVAILABLE')||String(cause).includes('FRIENDS_INPUT')){setTitleState(null);setTitleSupported(false);return;}
      setTitleSupported(true);
    });
    return()=>{alive=false;};
  },[accountId,titleAttempt]);
  const myTitles=visibleTitles(titleState);
  const previewTitles=titleState?myTitles:(view?.me.titles??account?.titles??[]);
  const titleActions=useTitleActions({
    state:titleState,
    disabled:!account||busy||titleSupported===false,
    onState:value=>{if(useFriendsStore.getState().status?.account?.id===account?.id)setTitleState(value);},
    onSaved:()=>{if(useFriendsStore.getState().status?.account?.id===account?.id)void controller.current?.refresh();},
  });
  async function perform(action:()=>Promise<FriendsStatus|void>,message='',identity=false,onSuccess?:()=>void,onError?:(message:string)=>void){
    if(busy)return;setBusy(true);setError('');
    const state=useFriendsStore.getState(),epoch=identity?state.invalidate():state.epoch;
    if(identity){controller.current?.reset();setViewState({accountId:account?.id??'',value:null});}
    try{const next=await action();if(!active.current)return;if(next)state.apply(next,epoch);if(message)toast(message);onSuccess?.();await controller.current?.refresh();}
    catch(e){if(active.current){const message=errorMessage(e);setError(message);onError?.(message);void refreshStatus().catch(()=>{});}}
    finally{if(active.current)setBusy(false);}
  }
  const config=status?.config;
  const requiresConsent=mode==='register'||isPolicyService(config?.serverUrl??'');
  useEffect(()=>{setRegistrationConsent(emptyRegistrationConsent());},[config?.serverUrl]);
  const privacy=normalizePrivacy(config);
  const togglePrivacy=(patch:Partial<typeof privacy>)=>void perform(()=>api.savePrivacy({...privacy,...patch}),t('friends.privacySaved'));
  const action=(name:string,target:string,value:Record<string,unknown>={})=>void perform(async()=>{
    const result=await api.friendsAction(name,target,value);
    if(searchResults!==null&&addQuery.trim()){
      try{setSearchResults(await api.friendsSearchUsers(addQuery.trim()));}catch{setSearchResults(null);}
    }
    return result;
  },t('friends.actionsDone'));
  async function searchUsers(){
    const text=addQuery.trim();
    if(!text||searching)return;
    setSearching(true);setError('');setSearchResults(null);
    try{const results=await api.friendsSearchUsers(text);if(active.current)setSearchResults(results);}
    catch(cause){if(active.current)setError(errorMessage(cause));}
    finally{if(active.current)setSearching(false);}
  }
  const requestUser=(user:UserSearchResult)=>void perform(async()=>{
    const result=await api.friendsRequestUser(user.id);
    setAddTarget(null);setSearchResults(null);setAddQuery('');
    toast(result.status==='friends'?t('friends.alreadyFriends'):t('friends.requestSent',{username:user.username}));
  },'');
  function openAvatarPicker(){
    if(!titleState&&titleSupported===true)setTitleAttempt(value=>value+1);
    setAvatarOpen(true);
  }
  const saveAvatar=(presetId:number)=>void perform(
    ()=>api.friendsAction('profile',null,{nickname:account?.nickname??'',avatar:presetId}),
    t('friends.avatarUpdated'),
    false,
    ()=>setAvatarOpen(false),
    toast,
  );
  const submitReport=(input:{reason:ReportReason;detail:string})=>{
    if(!reportTarget)return;
    const target=reportTarget;
    void perform(async()=>{
      const result=await api.friendsReport({target:target.id,gameKey:target.gameKey,reason:input.reason,detail:input.detail||null});
      setReportTarget(null);
      toast(result.duplicate?t('friends.reportDuplicate'):t('friends.reportSubmitted'));
    },'');
  };
  const matchingGames=games.filter(g=>!query.trim()||`${g.title}\n${g.originalTitle??''}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const selected=matchingGames.slice(0,200);
  const friends=sortFriends(view?.friends??[]);
  const filteredFriends=friends.filter(friend=>(!onlineOnly||friend.online)&&`${friend.nickname}\n${friend.username}`.toLocaleLowerCase().includes(friendQuery.trim().toLocaleLowerCase()));
  const librarySynced=formatSyncTime(status?.librarySyncedAt),historySynced=formatSyncTime(status?.historySyncedAt);
  return <div className={'mx-auto flex max-w-7xl flex-col gap-6 p-4 sm:p-6 lg:p-8'}>
    <header className="page-header -mx-4 -mt-4 -mb-2 flex flex-wrap items-center justify-between gap-3 px-4 pt-4 pb-2 sm:-mx-6 sm:-mt-6 sm:px-6 sm:pt-6 lg:-mx-8 lg:-mt-8 lg:px-8 lg:pt-8"><div><h1 className="text-2xl font-semibold">{t('friends.title')}</h1><p className="mt-1 text-sm text-muted-foreground">{t('friends.description')}</p></div>
      <div className="flex items-center gap-2">{account?<Button variant="outline" disabled={busy||status?.deletionPending} onClick={()=>void perform(api.logoutFriends,t('friends.logoutDone'),true)}>{t('friends.logout')}</Button>:null}</div></header>
    {!account?<div className="text-xs text-muted-foreground"><LegalDocuments/></div>:null}
    {error?<p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{error}</p>:null}
    {status?.libraryError?<p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm leading-relaxed text-destructive">{account?<>{privacy.shareLibrary?t('friends.libraryErrorShared'):t('friends.libraryErrorHidden')}</>:<>{t('friends.libraryErrorAnonymous')}</>}</p>:null}
    {!account&&status?.historyError?<p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{t('friends.historyErrorAnonymous')}</p>:null}
    {status?.deletionPending?<section role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/40 p-4 text-sm">{t('friends.deletionPending')}<Link to="/settings#settings-account" className={buttonClassName({variant:'outline',size:'sm'})}>{t('friends.deletionPendingAction')}</Link></section>:null}
    {account&&status&&!status.connected&&!status.deletionPending?<section role="status" className="rounded-lg border border-border bg-muted/40 p-4 text-sm">
      <p className="font-medium">{t('friends.connectionLostTitle')}</p>
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t('friends.connectionLostHint')}</p>
      <Button size="sm" variant="outline" className="mt-3" disabled={busy} onClick={()=>void perform(api.friendsStatus)}>{t('friends.refreshConnection')}</Button>
    </section>:null}

    {!status?<p role="status" className="py-8 text-center text-muted-foreground">{t('friends.loading')}</p>:!account?<Card><CardHeader><CardTitle>{t('friends.join')}</CardTitle></CardHeader><CardContent>
      <div className="mb-5 flex gap-2">{(['login','register','reset'] as const).map(item=><Button key={item} size="sm" variant={mode===item?'default':'outline'} disabled={busy} onClick={()=>{setMode(item);setPassword('');setRegistrationConsent(emptyRegistrationConsent());setError('');}}>{item==='login'?t('friends.login'):item==='register'?t('friends.register'):t('friends.resetPassword')}</Button>)}</div>
      {mode==='register'?<p className="mb-4 max-w-lg text-xs leading-relaxed text-muted-foreground">{t('friends.registerNote')}</p>:null}
      <form className="grid max-w-lg gap-4" onSubmit={e=>{e.preventDefault();if(requiresConsent&&(!isRegistrationConsentValid(registrationConsent)||!isPolicyService(config?.serverUrl??''))){setError(t('friends.consentRequired'));return;}const attempt={mode,username,password,nickname,resetCode,consent:requiresConsent?registrationConsent:undefined};setPassword('');setResetCode('');void perform(()=>api.authenticateFriends(attempt),mode==='register'?t('friends.registerSuccess'):t('friends.loginSuccess'),true);}}>
        <Field label={t('friends.username')} hint={t('friends.usernameHint')}><Input autoComplete="username" required value={username} onChange={e=>setUsername(e.target.value)} disabled={busy}/></Field>
        {mode==='register'?<><Field label={t('friends.nickname')}><Input value={nickname} maxLength={32} onChange={e=>setNickname(e.target.value)} disabled={busy}/></Field></>:null}
        {mode==='reset'?<Field label={t('friends.resetCode')}><Input required autoComplete="off" value={resetCode} onChange={e=>setResetCode(e.target.value)} disabled={busy}/></Field>:null}
        <Field label={mode==='reset'?t('friends.newPassword'):t('friends.password')} hint={t('friends.passwordHint')}><Input type="password" required minLength={12} maxLength={72} pattern="[!-~]{12,72}" title={t('friends.passwordRuleTitle')} autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete={mode==='login'?'current-password':'new-password'} value={password} onChange={e=>setPassword(e.target.value)} disabled={busy}/></Field>
        {requiresConsent?<RegistrationConsent value={registrationConsent} onChange={setRegistrationConsent} serverUrl={config?.serverUrl??''} disabled={busy}/>:null}
        <Button type="submit" disabled={busy||!config?.serverUrl||(requiresConsent&&(!isRegistrationConsentValid(registrationConsent)||!isPolicyService(config.serverUrl)))}>{busy?t('friends.processing'):mode==='login'?t('friends.submitLogin'):mode==='register'?t('friends.submitRegister'):t('friends.submitReset')}</Button>
      </form></CardContent></Card>:<>
      <div className={'grid items-start gap-6 lg:grid-cols-[220px_minmax(0,1fr)]'}>
        <aside className="space-y-4 lg:sticky lg:top-28">
          <div className="rounded-2xl border border-border bg-card p-5 [.glass_&]:rounded-xl">
            <div className="flex items-center gap-3"><Avatar user={account}/><div className="min-w-0"><p className="truncate text-sm font-semibold">{account.nickname}</p><div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1"><TitleBadges titles={previewTitles}/><span className="truncate text-xs text-muted-foreground">@{account.username}</span></div></div></div>
            <p className="mt-4 flex items-center gap-2 text-xs text-muted-foreground"><span className={cn('size-2 rounded-full ring-2 ring-background',status.connected&&!config?.invisible?'bg-emerald-500':'bg-muted-foreground/40')}/>{config?.invisible?t('friends.invisible'):status.connected?t('friends.connected'):t('friends.disconnected')}</p>
            <div className="mt-4 border-t border-border pt-4"><p className="text-[11px] text-muted-foreground">{t('friends.friendCode')}</p><div className="mt-1 flex items-center justify-between gap-1"><code className="select-all text-xs tracking-wide">{account.friendCode}</code><Button size="sm" variant="outline" onClick={()=>void perform(async()=>{await writeText(account.friendCode);},t('friends.codeCopied'))}>{t('common.copy')}</Button></div></div>
            <Link to="/friends/me" className={cn(buttonClassName({variant:'secondary',size:'sm'}),'mt-3 w-full justify-between px-3 text-xs')}>{t('friends.myProfile')} <span aria-hidden="true">↗</span></Link>
          </div>
          <nav aria-label={t('friends.navAria')} className={'grid grid-cols-2 gap-1.5 rounded-2xl border border-border bg-card p-2 lg:grid-cols-1 [.glass_&]:rounded-xl'}>
            {([{id:'friends',label:t('friends.tabFriends'),icon:'friends',count:0},{id:'mail',label:t('friends.tabMail'),icon:'mail',count:mail.mailbox?.unread??0},{id:'discover',label:t('friends.tabDiscover'),icon:'search',count:view?.incoming.length??0},{id:'settings',label:t('friends.tabSettings'),icon:'settings',count:0}] as const).map(item=><button key={item.id} type="button" aria-current={section===item.id?'page':undefined} onClick={()=>go(item.id)} className={cn('flex min-w-0 items-center gap-2.5 rounded-xl border px-3 py-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',section===item.id?'border-primary/30 bg-primary/10 font-medium text-primary':'border-transparent text-muted-foreground hover:border-border hover:bg-muted hover:text-foreground')}><GeometryIcon name={item.icon}/><span className="truncate">{item.label}</span>{item.count>0?<span className="ml-auto rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-primary-foreground" aria-label={item.id==='mail'?t('friends.unreadMail',{count:item.count}):t('friends.pendingRequestsAria',{count:item.count})}>{item.count>99?'99+':item.count}</span>:null}</button>)}
          </nav>
          <p className="hidden px-3 text-xs leading-6 text-muted-foreground lg:block">{t('friends.sidebarTagline')}</p>
        </aside>
        <main className="min-w-0 space-y-5">
          {section==='mail'?<MailboxPanel key={account.id} mail={mail}/>:null}
          {section==='settings'?<><div><h2 className="text-xl font-semibold">{t('friends.tabSettings')}</h2><p className="mt-1 text-sm text-muted-foreground">{t('friends.profileSectionDescription')}</p></div>
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card><CardHeader><CardTitle>{t('friends.profileSectionTitle')}</CardTitle></CardHeader><CardContent className="space-y-4">
          <div className="flex items-center gap-3">
            <Avatar user={account}/>
            <div className="min-w-0 flex-1"><div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1"><p className="min-w-0 truncate font-medium">{account.nickname}</p><TitleBadges titles={previewTitles}/></div><p className="mt-0.5 truncate text-xs text-muted-foreground">@{account.username}</p><p className="truncate text-xs text-muted-foreground">{config?.invisible?t('friends.invisible'):status.connected?t('friends.connected'):t('friends.disconnected')}</p></div>
            <div className="flex shrink-0 flex-col items-end gap-1"><Button size="sm" variant="outline" disabled={busy} onClick={openAvatarPicker}>{t('friends.changeAvatar')}</Button><Link to="/friends/me" className={cn(buttonClassName({variant:'ghost',size:'sm'}),'h-8 px-2 text-xs')}>{t('friends.viewProfile')}</Link></div>
          </div>
          <div className="flex flex-wrap items-center gap-2"><span className="text-xs text-muted-foreground">{t('friends.friendCode')}</span><code className="select-all rounded bg-muted px-2 py-1 text-sm">{account.friendCode}</code><Button size="sm" variant="ghost" onClick={()=>void perform(async()=>{await writeText(account.friendCode);},t('friends.codeCopied'))}>{t('common.copy')}</Button></div>
          <form className="space-y-3" onSubmit={e=>{e.preventDefault();void perform(()=>api.friendsAction('profile',null,{nickname,avatar}),t('friends.profileSaved'));}}>
            <Field label={t('friends.nickname')}><Input required value={nickname} maxLength={32} onChange={e=>setNickname(e.target.value)} disabled={busy}/></Field>
            <p className="text-xs leading-relaxed text-muted-foreground">{t('friends.currentAvatar',{name:avatarPreset(avatar).name,work:avatarPreset(avatar).work})}</p>
            <Button type="submit" size="sm" disabled={busy}>{t('friends.saveProfile')}</Button>
          </form>
          <details><summary className="cursor-pointer text-xs text-muted-foreground">{t('friends.changePassword')}</summary><form className="mt-3 flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();const value=newPassword;setNewPassword('');void perform(()=>api.changeFriendsPassword(value),t('friends.passwordUpdated'));}}><Input type="password" autoComplete="new-password" autoCapitalize="none" autoCorrect="off" spellCheck={false} pattern="[!-~]{12,72}" title={t('friends.passwordRuleTitle')} aria-label={t('friends.newPassword')} minLength={12} maxLength={72} required value={newPassword} onChange={e=>setNewPassword(e.target.value)} className="min-w-0 flex-1" disabled={busy}/><Button type="submit" size="sm" disabled={busy}>{t('friends.updatePassword')}</Button></form></details>
        </CardContent></Card>
        <Card><CardHeader><CardTitle>{t('friends.privacyTitle')}</CardTitle></CardHeader><CardContent className="space-y-4">
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 accent-primary" checked={privacy.shareGame} disabled={busy} onChange={e=>togglePrivacy({shareGame:e.target.checked})}/><span>{t('friends.shareGame')}<span className="mt-1 block text-xs text-muted-foreground">{t('friends.shareGameHint')}</span></span></label>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 accent-primary" checked={privacy.shareLibrary} disabled={busy} onChange={e=>togglePrivacy({shareLibrary:e.target.checked})}/><span>{t('friends.shareLibrary')}<span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{t('friends.shareLibraryHint')}</span></span></label>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 accent-primary" checked={privacy.shareHistory} disabled={busy} onChange={e=>togglePrivacy({shareHistory:e.target.checked})}/><span>{t('friends.shareHistory')}<span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{t('friends.shareHistoryHint')}</span></span></label>
          <div className="space-y-1.5 rounded-md bg-muted/50 p-3">
            <p role="status" className={`text-xs leading-relaxed ${status.libraryError?'text-destructive':'text-muted-foreground'}`}>{status.libraryError?t('friends.librarySyncFailed'):status.libraryPending?t('friends.libraryPending'):privacy.shareLibrary?librarySynced?t('friends.librarySyncedAt',{time:librarySynced}):t('friends.libraryAwaitingSync'):status.libraryPending===false?t('friends.libraryOff'):t('friends.libraryOffPending')}</p>
            <p role="status" className={`text-xs leading-relaxed ${status.historyError?'text-destructive':'text-muted-foreground'}`}>{status.historyError?t('friends.historySyncFailed'):status.historyPending?t('friends.historyPending'):privacy.shareHistory?historySynced?t('friends.historySyncedAt',{time:historySynced}):t('friends.historyAwaitingSync'):status.historyPending===false?t('friends.historyOff'):t('friends.historyOffPending')}</p>
            <p className="text-xs leading-relaxed text-muted-foreground">{t('friends.syncNote')}</p>
          </div>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 accent-primary" checked={privacy.invisible} disabled={busy} onChange={e=>togglePrivacy({invisible:e.target.checked})}/><span>{t('friends.invisible')}<span className="mt-1 block text-xs text-muted-foreground">{t('friends.invisibleHint')}</span></span></label>
          <details><summary className="cursor-pointer text-sm">{t('friends.hiddenGames',{count:privacy.hiddenGameIds.length})}</summary><div className="mt-3 space-y-2"><Input aria-label={t('friends.hiddenGamesSearch')} placeholder={t('friends.hiddenGamesPlaceholder')} value={query} onChange={e=>setQuery(e.target.value)}/><div className="max-h-48 space-y-2 overflow-y-auto">{selected.map(game=><label key={game.id} className="flex items-center gap-2 text-xs"><input type="checkbox" className="accent-primary" checked={privacy.hiddenGameIds.includes(game.id)} disabled={busy} onChange={e=>togglePrivacy({hiddenGameIds:e.target.checked?[...privacy.hiddenGameIds,game.id]:privacy.hiddenGameIds.filter(id=>id!==game.id)})}/><span className="truncate">{game.title}</span></label>)}</div>{matchingGames.length>200?<p role="status" className="text-xs text-muted-foreground">{t('friends.hiddenGamesTruncated')}</p>:null}{!games.length?<p className="text-xs text-muted-foreground">{t('friends.hiddenGamesEmpty')}</p>:null}</div></details>
          <p className="text-xs leading-relaxed text-muted-foreground">{t('friends.hiddenGamesNote')}</p>
        </CardContent></Card>
        <TitleRedemption key={account.id} disabled={titleActions.busy} claiming={titleActions.claiming} onClaim={titleActions.claim}/>
      </div>
          </>:null}
          {section==='discover'?<>
      {(view?.incoming.length||view?.outgoing.length)?<Card className="rounded-2xl border-primary/25"><CardHeader className="p-6 pb-4"><CardTitle className="text-lg"><span id="friend-requests">{t('friends.requests')}</span>{view.incoming.length?<Badge variant="secondary" className="ml-2 align-middle">{t('friends.pendingCount',{count:view.incoming.length})}</Badge>:null}</CardTitle><p className="text-sm text-muted-foreground">{t('friends.requestsDescription')}</p></CardHeader><CardContent className="space-y-3">
        {view.incoming.map(request=><div key={request.id} id={`friend-request-${request.user.id}`} className="flex flex-wrap items-center gap-3 rounded-md border border-border p-3"><Avatar user={request.user}/><span className="min-w-0 flex-1 truncate text-sm">{request.user.nickname} <span className="text-muted-foreground">@{request.user.username}</span> {t('friends.incomingRequest')}</span><Button size="sm" disabled={busy} onClick={()=>action('accept',request.id)}>{t('friends.accept')}</Button><Button size="sm" variant="ghost" disabled={busy} onClick={()=>action('reject',request.id)}>{t('friends.reject')}</Button></div>)}
        {view.outgoing.map(request=><div key={request.id} className="flex flex-wrap items-center gap-3 rounded-md border border-dashed border-border p-3 text-sm"><span className="min-w-0 flex-1 truncate">{t('friends.outgoingRequest',{name:`${request.user.nickname} @${request.user.username}`})}</span><Button size="sm" variant="ghost" disabled={busy} onClick={()=>action('cancel',request.id)}>{t('friends.cancelRequest')}</Button></div>)}
      </CardContent></Card>:null}
      <Card className="rounded-2xl"><CardHeader className="p-6 pb-4"><CardTitle className="text-lg">{t('friends.discoverTitle')}</CardTitle><p className="text-sm text-muted-foreground">{t('friends.discoverDescription')}</p></CardHeader><CardContent className="space-y-3">
        <form className="flex max-w-lg flex-wrap gap-2" onSubmit={e=>{e.preventDefault();void searchUsers();}}>
          <Input aria-label={t('friends.searchFriend')} placeholder={t('friends.searchPlaceholder')} value={addQuery} maxLength={32} onChange={e=>setAddQuery(e.target.value)} disabled={busy||searching} className="min-w-0 flex-1"/>
          <Button type="submit" disabled={busy||searching||!addQuery.trim()} loading={searching}>{searching?t('friends.searching'):t('common.search')}</Button>
        </form>
        <p className="text-xs leading-relaxed text-muted-foreground">{t('friends.searchHint')}</p>
        {searchResults!==null?<div className="space-y-2">{searchResults.length?searchResults.map(user=><div key={user.id} className="flex flex-wrap items-center gap-3 rounded-md border border-border p-3">
          <Avatar user={user}/>
          <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{user.nickname}</p><p className="truncate text-xs text-muted-foreground">@{user.username}{user.friendCode?<> · <code className="select-all">{user.friendCode}</code></>:null}</p></div>
          <Badge variant="secondary">{relationLabel(user.relation,t)}</Badge>
          {user.relation==='none'?<Button size="sm" disabled={busy} onClick={()=>setAddTarget(user)}>{t('friends.add')}</Button>:null}
          {user.relation==='incoming'?<a href={`#friend-request-${user.id}`} className={buttonClassName({variant:'outline',size:'sm'})}>{t('friends.handleRequest')}</a>:null}
        </div>):<p role="status" className="text-xs text-muted-foreground">{t('friends.noResults')}</p>}</div>:null}
      </CardContent></Card>
          </>:null}
          {section==='friends'?<>
      <div className="flex items-center justify-between"><div><h2 className="text-xl font-semibold">{t('friends.myFriendsTitle')}</h2><p className="mt-1 text-xs text-muted-foreground">{t('friends.friendCount',{count:friends.length})}<span className="mx-2">·</span>{view?.stale?t('friends.statusStale'):t('friends.onlineCount',{count:friends.filter(friend=>friend.online).length})}</p></div><Button size="sm" variant="outline" disabled={busy} onClick={()=>void controller.current?.refresh()}>{t('friends.refresh')}</Button></div>
      {friends.length?<div className="flex flex-wrap items-center gap-3"><Input aria-label={t('friends.searchFriend')} placeholder={t('friends.friendSearchPlaceholder')} value={friendQuery} onChange={e=>setFriendQuery(e.target.value)} className="max-w-sm"/><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={onlineOnly} onChange={e=>setOnlineOnly(e.target.checked)}/>{t('friends.onlineOnly')}</label></div>:null}
      {view?.stale?<p role="status" className="text-sm text-muted-foreground">{t('friends.stale')}</p>:null}
      {!view?<p role="status" className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">{error?t('friends.listUnavailable'):t('friends.listLoading')}</p>:!friends.length?<p className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">{t('friends.empty')}</p>:!filteredFriends.length?<p role="status" className="text-sm text-muted-foreground">{t('friends.noMatch')}</p>:<div className="grid gap-4 xl:grid-cols-2">{filteredFriends.map(friend=><div key={friend.id} className="group relative flex min-w-0 items-start gap-4 rounded-2xl border border-border bg-card p-5 transition-colors hover:border-primary/30">
        <Link to={`/friends/${encodeURIComponent(friend.id)}`} aria-label={t('friends.viewProfileOf',{name:friend.nickname})} className="shrink-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><Avatar user={friend}/></Link>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-1 gap-y-1"><Link to={`/friends/${encodeURIComponent(friend.id)}`} className="truncate rounded font-medium hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{friend.nickname}</Link><TitleBadges titles={friend.titles}/><span className="truncate text-xs text-muted-foreground">@{friend.username}</span></div>
          <p className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground"><span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full ring-2 ring-background",friend.online&&!view.stale?"bg-emerald-500":"bg-muted-foreground/35")}/>{view.stale?t('friends.statusStale'):friend.online?friend.game?t('friends.playing'):t('friends.online'):offlineStatusLabel(friend.lastSeenAt,view,clock)}</p>
          {!view.stale&&friend.online&&friend.game?<><p className="mt-2 break-words text-sm font-medium text-primary">{friend.game.title}</p><p className="mt-1 text-xs text-muted-foreground">{t('friends.playedThisSession',{time:formatPlayTime(elapsedSeconds(friend.game,view,clock))})}</p></>:null}
          <div className="mt-4 flex items-center justify-between gap-3">
            <Link to={`/friends/${encodeURIComponent(friend.id)}`} className={cn(buttonClassName({variant:'outline',size:'sm'}),'gap-1.5 pl-3 pr-2.5')}>{t('friends.openLibrary')} <span aria-hidden="true">→</span></Link>
            <details className="relative"><summary aria-label={t('friends.manage',{name:friend.nickname})} className="flex size-7 cursor-pointer list-none items-center justify-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden"><span aria-hidden="true">•••</span></summary><div className="absolute bottom-8 right-0 z-10 flex w-36 flex-col rounded-xl border border-border bg-background p-1.5 text-foreground shadow-lg [.glass_&]:border-[hsl(var(--glass-border))] [.glass_&]:bg-[hsl(var(--glass-strong))] [.glass_&]:backdrop-blur-glass [.glass_&]:backdrop-saturate-150 [.glass_&]:shadow-glass-lg">
              <button type="button" className="rounded-lg px-3 py-2 text-left text-xs hover:bg-muted" disabled={busy} onClick={()=>setReportTarget({id:friend.id,username:friend.username,nickname:friend.nickname,gameKey:null,defaultReason:'cover'})}>{t('friends.report')}</button>
              <button type="button" disabled={busy} className="rounded-lg px-3 py-2 text-left text-xs hover:bg-muted" onClick={()=>setConfirm({action:'block',user:friend})}>{t('friends.block')}</button>
              <button type="button" disabled={busy} className="rounded-lg px-3 py-2 text-left text-xs text-destructive hover:bg-destructive/5" onClick={()=>setConfirm({action:'remove',user:friend})}>{t('friends.remove')}</button>
            </div></details>
          </div>
        </div>
      </div>)}</div>}
      {view?.blocked.length?<details className="rounded-lg border border-border bg-card p-4"><summary className="cursor-pointer text-sm">{t('friends.blockedTitle',{count:view.blocked.length})}</summary><div className="mt-3 space-y-2">{view.blocked.map(user=><div key={user.id} className="flex items-center justify-between gap-3 text-sm"><span>{user.nickname}</span><Button size="sm" variant="ghost" disabled={busy} onClick={()=>action('unblock',user.id)}>{t('friends.unblock')}</Button></div>)}</div></details>:null}
            {!friends.length&&view?<Button variant="outline" onClick={()=>go('discover')}>{t('friends.firstFriend')}</Button>:null}
          </>:null}
        </main>
      </div>
    </>}
    <ConfirmDialog open={Boolean(confirm)} title={confirm?.action==='block'?t('friends.confirmBlockTitle'):t('friends.confirmRemoveTitle')} description={confirm?t('friends.confirmBlockBody',{name:confirm.user.nickname}):''} confirmText={confirm?.action==='block'?t('friends.block'):t('friends.remove')} destructive onCancel={()=>setConfirm(null)} onConfirm={()=>{if(confirm){action(confirm.action,confirm.user.id);setConfirm(null);}}}/>
    <ConfirmDialog open={Boolean(addTarget)} title={t('friends.confirmSendTitle')} description={addTarget?t('friends.confirmSendBody',{username:addTarget.username,nickname:addTarget.nickname}):''} confirmText={t('friends.sendRequest')} busy={busy} onCancel={()=>setAddTarget(null)} onConfirm={()=>{if(addTarget)requestUser(addTarget);}}/>
    {account&&avatarOpen?<AvatarPickerDialog key={account.id} current={avatar} saving={busy} onClose={()=>setAvatarOpen(false)} onConfirm={saveAvatar}>
      <TitleSettings state={titleState} disabled={titleActions.busy} onSave={titleActions.save}/>
    </AvatarPickerDialog>:null}
    <ReportDialog open={Boolean(reportTarget)} busy={busy} defaultReason={reportTarget?.defaultReason??'cover'} target={reportTarget?{username:reportTarget.username,nickname:reportTarget.nickname}:null} onClose={()=>setReportTarget(null)} onSubmit={submitReport}/>
  </div>;
}
