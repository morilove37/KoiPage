import { PersistentToast, ToastNotice } from "@/components/Toast";
import { formatDateTime } from "../../lib/date-format.ts";
/**
 * i18n 状态：页面标题与副标题、侧栏导航与好友码区、登录/注册表单的字段标签与
 * 按钮、资料与隐私区块、发现好友与好友列表的区块标题、空态、主要按钮、确认框
 * 都已接入 `t()`。
 * 仍保留中文的部分：`offlineStatusLabel()`（在 `./model`，不在本次可改范围）、
 * `formatSyncTime()` 的 `zh-CN` 日期格式、后端返回的错误消息（`errorMessage()`
 * 原样透出），以及带用户名的长句 toast（留到后续统一处理）。
 */
import {lazy,Suspense,useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Link,useSearchParams} from 'react-router-dom';
import {GeometryIcon} from '@/components/ui/geometry-icon';
import {cn} from '@/lib/utils';
import {useMailbox} from './useMailbox';
import {useInteractions} from './useInteractions';
import type {ShareDialogFriend} from './ShareToFriendDialog';
import {unreadForFriend} from './interaction-model';
import {Button,buttonClassName} from '@/components/ui/button';
import {Card,CardContent,CardHeader,CardTitle} from '@/components/ui/card';
import {Field,Input} from '@/components/ui/input';
import {Badge} from '@/components/ui/badge';
import {ConfirmDialog} from '@/components/ui/dialog';
import {writeText} from '@tauri-apps/plugin-clipboard-manager';
import {useTranslate} from '@/lib/i18n';
import {errorMessage} from '@/features/io/io';
import {RegistrationConsent} from '@/features/legal/RegistrationConsent';
import './mailbox.css';
import './friends-page.css';

const MailboxPanel=lazy(()=>import('./MailboxPanel').then(module=>({default:module.MailboxPanel})));
const InteractPanel=lazy(()=>import('./InteractPanel').then(module=>({default:module.InteractPanel})));
const ShareToFriendDialog=lazy(()=>import('./ShareToFriendDialog').then(module=>({default:module.ShareToFriendDialog})));
const LegalDocuments=lazy(()=>import('@/features/legal/LegalDocuments').then(module=>({default:module.LegalDocuments})));
import {emptyRegistrationConsent,isRegistrationConsentValid,isPolicyService} from '@/features/legal/consent';
import * as api from './api';
import {startFriendsPolling} from './polling';
import {clearSnapshotCache,createSnapshotController,normalizePrivacy,offlineStatusLabel,readFriendsSnapshot,sortFriends} from './model';
import {LiveElapsed} from './LiveElapsed';
import {HIDDEN_GAMES_SAVE_DELAY_MS,createHiddenGamesSaver,sameHiddenGames,toggleHiddenGame} from './privacy-draft';
import type {HiddenGamesSaver} from './privacy-draft';
import {useFriendsStore} from './store';
import {FriendAvatar as Avatar} from './FriendAvatar';
import {avatarPreset} from './avatar-catalog';
import {AvatarPickerDialog} from './AvatarPickerDialog';
import {ReportDialog} from './ReportDialog';
import {useToast} from '@/components/Toast';
import {TitleBadges} from './TitleBadge';
import {TitleRedemption,TitleSettings,useTitleActions,visibleTitles} from './TitleSettings';
import {SecurityEmailCode} from './SecurityEmailCode';
import {EmailBindingSection} from './EmailBindingSection';
import type {Account,FriendsStatus,ViewSnapshot,HideableGame,UserSearchResult,FriendRelation,TitleState,InteractionKind} from './types';
import type {ReportReason} from './api';

function formatSyncTime(value:string|number|null|undefined):string|null{
  if(value===null||value===undefined||value==='')return null;
  const date=typeof value==='number'?new Date(value*1000):new Date(value);
  return Number.isNaN(date.getTime())?null:formatDateTime(date);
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
  const [passwordCode,setPasswordCode]=useState('');
  useEffect(()=>setPasswordCode(''),[accountId,account?.emailMasked]);
  const [params,setParams]=useSearchParams();
  const tab=params.get('tab')??'friends';
  const section=['friends','interact','mail','discover','settings'].includes(tab)?tab:'friends';
  const go=(value:string)=>setParams(value==='friends'?{}:{tab:value});
  const mail=useMailbox(account?.id);
  const interact=useInteractions(account?.id);
  const [shareDialog,setShareDialog]=useState<{open:boolean;kind?:InteractionKind;lockedFriend?:ShareDialogFriend|null}>({open:false});
  const toast=useToast();
  useEffect(()=>{setSearchResults(null);setAddTarget(null);setReportTarget(null);setConfirm(null);setNewPassword('');setTitleState(null);setTitleSupported(null);setAvatarOpen(false);setShareDialog({open:false});},[account?.id]);
  const [viewState,setViewState]=useState<{accountId:string;value:ViewSnapshot|null}>(()=>({accountId:account?.id??'',value:account?readFriendsSnapshot(account.id):null})),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const view=viewState.accountId===account?.id?viewState.value:null;
  const [mode,setMode]=useState<'login'|'register'|'reset'>('login'),[username,setUsername]=useState(''),[password,setPassword]=useState(''),[resetCode,setResetCode]=useState('');
  const [email,setEmail]=useState(''),[emailCode,setEmailCode]=useState(''),[resetMethod,setResetMethod]=useState<'email'|'admin'>('email');
  const [emailCooldown,setEmailCooldown]=useState(0),[sendingEmailCode,setSendingEmailCode]=useState(false);
  useEffect(()=>{
    if(emailCooldown<=0)return;
    const timer=window.setTimeout(()=>setEmailCooldown(value=>Math.max(0,value-1)),1000);
    return()=>window.clearTimeout(timer);
  },[emailCooldown]);
  const [registrationConsent,setRegistrationConsent]=useState(emptyRegistrationConsent);
  const [nickname,setNickname]=useState(''),[avatar,setAvatar]=useState(0),[newPassword,setNewPassword]=useState('');
  const [avatarOpen,setAvatarOpen]=useState(false);
  const [addQuery,setAddQuery]=useState(''),[searching,setSearching]=useState(false),[searchResults,setSearchResults]=useState<UserSearchResult[]|null>(null),[addTarget,setAddTarget]=useState<UserSearchResult|null>(null);
  const [reportTarget,setReportTarget]=useState<ReportTarget|null>(null);
  const [games,setGames]=useState<HideableGame[]>([]),[query,setQuery]=useState('');
  const [friendQuery,setFriendQuery]=useState('');
  const [presence,setPresence]=useState<'all'|'online'|'playing'>('all');
  const [refreshing,setRefreshing]=useState(false);
  const friendSearch=useRef<HTMLInputElement>(null);
  const directory=useRef<HTMLDivElement>(null);
  // Keep the visible part of a long directory in place when a filter removes rows.
  // Reserve only the viewport remainder, never the height of the full list.
  function changePresence(next:typeof presence){
    const panel=directory.current;
    const scroller=panel?.closest('main');
    if(panel&&scroller){
      const remaining=scroller.getBoundingClientRect().bottom-panel.getBoundingClientRect().top;
      panel.style.minHeight=scroller.scrollTop>0?`${Math.max(0,remaining)}px`:'';
    }
    setPresence(next);
  }
  useEffect(()=>{
    const panel=directory.current;
    const scroller=panel?.closest('main');
    if(!panel||!scroller||section!=='friends')return;
    const reset=()=>{panel.style.minHeight='';};
    const onScroll=()=>{if(scroller.scrollTop<=0)reset();};
    scroller.addEventListener('scroll',onScroll,{passive:true});
    window.addEventListener('resize',reset);
    return ()=>{
      scroller.removeEventListener('scroll',onScroll);
      window.removeEventListener('resize',reset);
    };
  },[section,accountId]);
  useEffect(()=>{setFriendQuery('');setPresence('all');},[accountId]);
  const [titleState,setTitleState]=useState<TitleState|null>(null);
  const [confirm,setConfirm]=useState<{action:'remove'|'block';user:Account}|null>(null);
  const controller=useRef<ReturnType<typeof createSnapshotController>|null>(null);
  const active=useRef(true);
  const refreshStatus=useCallback(async()=>{const state=useFriendsStore.getState(),epoch=state.epoch;const next=await api.friendsStatus();if(active.current)state.apply(next,epoch);return next;},[]);
  useEffect(()=>{active.current=true;void refreshStatus().catch(e=>{if(active.current)setError(errorMessage(e));});return()=>{active.current=false;};},[refreshStatus]);
  const [gamesAccountId,setGamesAccountId]=useState<string|null>(null);
  useEffect(()=>{if(!accountId){setGames([]);setGamesAccountId(null);}},[accountId]);
  useEffect(()=>{
    if(!accountId||section!=='settings'||gamesAccountId===accountId)return;
    let alive=true;
    void api.friendsLibraryGames().then(value=>{if(alive){setGames(value);setGamesAccountId(accountId);}}).catch(()=>{});
    return()=>{alive=false;};
  },[accountId,section,gamesAccountId]);
  useEffect(()=>{setNickname(account?.nickname??'');setAvatar(avatarPreset(account?.avatar??0).id);},[accountId,account?.nickname,account?.avatar]);
  useEffect(()=>{
    if(!accountId){setViewState({accountId:'',value:null});clearSnapshotCache();return;}
    let alive=true;
    const next=createSnapshotController({accountId,load:api.friendsSnapshot,onChange:v=>{if(alive){setViewState({accountId,value:v});if(v&&!v.stale){setError(current=>current.includes('FRIENDS_NETWORK')?'':current);void refreshStatus().catch(()=>{});}}},onError:e=>{if(alive){setError(errorMessage(e));void refreshStatus().catch(()=>{});}}});
    controller.current=next;
    const stopPolling=startFriendsPolling(()=>next.refresh());
    return()=>{alive=false;stopPolling();next.dispose();if(controller.current===next)controller.current=null;};
  },[accountId,refreshStatus]);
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
  function switchAuthMode(next: typeof mode){
    setMode(next);
    setResetMethod('email');
    setPassword('');
    setResetCode('');
    setEmailCode('');
    setRegistrationConsent(emptyRegistrationConsent());
    setError('');
  }
  async function sendAuthEmailCode(){
    if(sendingEmailCode||busy||emailCooldown>0)return;
    setSendingEmailCode(true);setError('');
    try{
      if(mode==='register'){
        if(!email.trim()){setError(t('friends.emailRequiredError'));return;}
        await api.sendFriendsEmailCode({purpose:'register',email:email.trim(),username:username.trim()||undefined});
      }else if(mode==='reset'&&resetMethod==='email'){
        if(!username.trim()){setError(t('friends.resetIdentifierRequiredError'));return;}
        await api.sendFriendsEmailCode({purpose:'reset',identifier:username.trim()});
      }else{
        return;
      }
      setEmailCooldown(60);
      toast(mode==='reset'?t('friends.resetCodeSent'):t('friends.emailCodeSent'));
    }catch(cause){
      setError(errorMessage(cause));
    }finally{
      setSendingEmailCode(false);
    }
  }
  const config=status?.config;
  const requiresConsent=mode==='register'||isPolicyService(config?.serverUrl??'');
  useEffect(()=>{setRegistrationConsent(emptyRegistrationConsent());},[config?.serverUrl]);
  const privacy=normalizePrivacy(config);
  // Hidden games are edited optimistically and saved after a short pause, so
  // ticking several checkboxes neither locks the page nor sends one IPC per click.
  const [hiddenDraft,setHiddenDraft]=useState<number[]|null>(null);
  const hiddenSaver=useRef<HiddenGamesSaver|null>(null);
  // The saver effect is keyed on the account id only; keep the translator and
  // toast of the latest render in refs so a language switch never tears it down.
  const tRef=useRef(t); tRef.current=t;
  const toastRef=useRef(toast); toastRef.current=toast;
  useEffect(()=>{
    setHiddenDraft(null);
    const saver=createHiddenGamesSaver({
      delay:HIDDEN_GAMES_SAVE_DELAY_MS,
      save:async ids=>{
        const state=useFriendsStore.getState();
        // A queued save flushed during an account switch must never write the
        // previous account's selection into the newly signed-in account.
        const currentStatus=state.status;
        if(!accountId||currentStatus?.account?.id!==accountId)return;
        const current=normalizePrivacy(currentStatus.config);
        const next=await api.savePrivacy({...current,hiddenGameIds:ids});
        const latest=useFriendsStore.getState();
        if(latest.status?.account?.id===accountId)latest.apply(next,latest.epoch);
      },
      onSaved:ids=>{setHiddenDraft(current=>current&&sameHiddenGames(current,ids)?null:current);},
      onError:(cause,ids)=>{
        if(!active.current)return;
        setHiddenDraft(current=>current&&sameHiddenGames(current,ids)?null:current);
        toastRef.current(tRef.current('friends.hiddenGamesSaveFailed',{message:errorMessage(cause)}),{tone:'error'});
      },
    });
    hiddenSaver.current=saver;
    return()=>{hiddenSaver.current=null;void saver.flush();saver.dispose();};
  },[accountId]);
  const hiddenGameIds=hiddenDraft??privacy.hiddenGameIds;
  const toggleHiddenGameLocal=(id:number,hidden:boolean)=>{
    const next=toggleHiddenGame(hiddenGameIds,id,hidden);
    setHiddenDraft(next);
    hiddenSaver.current?.change(next);
  };
  const togglePrivacy=(patch:Partial<typeof privacy>)=>void perform(()=>api.savePrivacy({...privacy,...patch,hiddenGameIds}),t('friends.privacySaved'));
  async function copyFriendCode(code:string){
    try{
      await writeText(code);
      if(active.current)toast(t('friends.codeCopied'));
    }catch(cause){
      if(active.current)toast(t('friends.codeCopyFailed'),{tone:'error'});
      console.error('[friends] copy friend code',cause);
    }
  }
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
  const matchingGames=useMemo(()=>{
    const needle=query.trim().toLocaleLowerCase();
    return needle?games.filter(g=>`${g.title}\n${g.originalTitle??''}`.toLocaleLowerCase().includes(needle)):games;
  },[games,query]);
  const selected=matchingGames.slice(0,200);
  const friends=useMemo(()=>sortFriends(view?.friends??[]),[view?.friends]);
  const unreadByFriend=useMemo(()=>{
    const map=new Map<string,number>();
    for(const friend of friends){
      const count=unreadForFriend(interact.inbox,friend.id,privacy.receiveInteractions);
      if(count>0)map.set(friend.id,count);
    }
    return map;
  },[friends,interact.inbox,privacy.receiveInteractions]);
  const filter=view?.stale?'all':presence;
  const matching=useMemo(()=>{
    const term=friendQuery.trim().replace(/^@/,'').toLocaleLowerCase();
    return friends.filter(friend=>[friend.nickname,friend.username].some(value=>value.toLocaleLowerCase().includes(term)));
  },[friends,friendQuery]);
  const online=matching.filter(friend=>friend.online);
  const playing=online.filter(friend=>friend.game);
  const filteredFriends=filter==='playing'?playing:filter==='online'?online:matching;
  const tabs=[
    {id:'friends',label:t('friends.tabFriends'),icon:'friends',count:0},
    {id:'interact',label:t('friends.tabInteract'),icon:'heart',count:interact.unread},
    {id:'mail',label:t('friends.tabMail'),icon:'mail',count:mail.mailbox?.unread??0},
    {id:'discover',label:t('friends.tabDiscover'),icon:'search',count:view?.incoming.length??0},
    {id:'settings',label:t('friends.tabSettings'),icon:'settings',count:0},
  ] as const;
  async function refreshDirectory(){
    setRefreshing(true);
    try { await controller.current?.refresh(); }
    finally { setRefreshing(false); }
  }
  function clearFilters(){
    setFriendQuery('');
    setPresence('all');
    friendSearch.current?.focus();
  }
  const librarySynced=formatSyncTime(status?.librarySyncedAt),historySynced=formatSyncTime(status?.historySyncedAt);
  return <div className="friends-page mx-auto flex max-w-7xl flex-col gap-5 p-4 sm:p-6 lg:p-8">
    <header className="page-header -mx-4 -mt-4 -mb-2 flex flex-wrap items-center justify-between gap-3 px-4 pt-4 pb-2 sm:-mx-6 sm:-mt-6 sm:px-6 sm:pt-6 lg:-mx-8 lg:-mt-8 lg:px-8 lg:pt-8"><div><h1 className="text-2xl font-semibold">{t('friends.title')}</h1><p className="mt-1 text-sm text-muted-foreground">{t('friends.description')}</p></div>
      <div className="flex items-center gap-2">{account?<Button variant="outline" disabled={busy||status?.deletionPending} onClick={()=>void perform(api.logoutFriends,t('friends.logoutDone'),true)}>{t('friends.logout')}</Button>:null}</div></header>
    {!account?<div className="text-xs text-muted-foreground"><Suspense fallback={null}><LegalDocuments/></Suspense></div>:null}
    {error?<ToastNotice message={error} />:null}
    {status?.libraryError?<PersistentToast role="alert" message={account ? (privacy.shareLibrary ? t("friends.libraryErrorShared") : t("friends.libraryErrorHidden")) : t("friends.libraryErrorAnonymous")} />:null}
    {!account&&status?.historyError?<PersistentToast role="alert" message={t('friends.historyErrorAnonymous')} />:null}
    {status?.deletionPending?<section role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/40 p-4 text-sm">{t('friends.deletionPending')}<Link to="/settings#settings-account" className={buttonClassName({variant:'outline',size:'sm'})}>{t('friends.deletionPendingAction')}</Link></section>:null}
    {account&&status&&!status.connected&&!status.deletionPending?<section role="status" className="rounded-lg border border-border bg-muted/40 p-4 text-sm">
      <p className="font-medium">{t('friends.connectionLostTitle')}</p>
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t('friends.connectionLostHint')}</p>
      <Button size="sm" variant="outline" className="mt-3" disabled={busy} onClick={()=>void perform(api.friendsStatus)}>{t('friends.refreshConnection')}</Button>
    </section>:null}

    {!status?<p role="status" className="py-8 text-center text-muted-foreground">{t('friends.loading')}</p>:!account?<Card className="friends-auth"><CardHeader><CardTitle>{t('friends.join')}</CardTitle></CardHeader><CardContent>
      <div className="mb-5 flex gap-2">{(['login','register','reset'] as const).map(item=><Button key={item} size="sm" variant={mode===item?'default':'outline'} disabled={busy||sendingEmailCode} onClick={()=>switchAuthMode(item)}>{item==='login'?t('friends.login'):item==='register'?t('friends.register'):t('friends.resetPassword')}</Button>)}</div>
      {mode==='register'?<p className="mb-4 max-w-lg text-xs leading-relaxed text-muted-foreground">{t('friends.registerNote')}</p>:null}
      {mode==='reset'?<div className="mb-4 flex gap-2">
        <Button type="button" size="sm" variant={resetMethod==='email'?'secondary':'ghost'} disabled={busy} onClick={()=>{setResetMethod('email');setResetCode('');setEmailCode('');setError('');}}>{t('friends.resetByEmail')}</Button>
        <Button type="button" size="sm" variant={resetMethod==='admin'?'secondary':'ghost'} disabled={busy} onClick={()=>{setResetMethod('admin');setEmailCode('');setError('');}}>{t('friends.resetByAdmin')}</Button>
      </div>:null}
      <form className="grid max-w-lg gap-4" onSubmit={e=>{e.preventDefault();if(requiresConsent&&(!isRegistrationConsentValid(registrationConsent)||!isPolicyService(config?.serverUrl??''))){setError(t('friends.consentRequired'));return;}const attempt={mode,username,password,nickname,resetCode,email:mode==='register'?email.trim():undefined,emailCode:(mode==='register'||(mode==='reset'&&resetMethod==='email'))?emailCode.trim():undefined,resetMethod:mode==='reset'?resetMethod:undefined,consent:requiresConsent?registrationConsent:undefined};setPassword('');setResetCode('');setEmailCode('');void perform(()=>api.authenticateFriends(attempt),mode==='register'?t('friends.registerSuccess'):t('friends.loginSuccess'),true);}}>
        <Field label={mode==='login'||(mode==='reset'&&resetMethod==='email')?t('friends.loginIdentifier'):t('friends.username')} hint={mode==='login'?t('friends.loginIdentifierHint'):mode==='reset'&&resetMethod==='email'?t('friends.resetIdentifierHint'):t('friends.usernameHint')}>
          <div className="flex gap-2">
            <Input autoComplete="username" required value={username} onChange={e=>setUsername(e.target.value)} disabled={busy} className="min-w-0 flex-1"/>
            {mode==='reset'&&resetMethod==='email'?<Button type="button" size="sm" variant="outline" disabled={busy||sendingEmailCode||emailCooldown>0||!username.trim()} onClick={()=>void sendAuthEmailCode()}>
              {sendingEmailCode?t('friends.sendingCode'):emailCooldown>0?t('friends.resendCooldown',{seconds:emailCooldown}):t('friends.sendCode')}
            </Button>:null}
          </div>
        </Field>
        {mode==='register'?<>
          <Field label={t('friends.nickname')}><Input value={nickname} maxLength={32} onChange={e=>setNickname(e.target.value)} disabled={busy}/></Field>
          <Field label={t('friends.email')} hint={t('friends.registerEmailHint')}>
            <div className="flex gap-2">
              <Input type="email" required autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} disabled={busy||sendingEmailCode} className="min-w-0 flex-1"/>
              <Button type="button" size="sm" variant="outline" disabled={busy||sendingEmailCode||emailCooldown>0||!email.trim()} onClick={()=>void sendAuthEmailCode()}>
                {sendingEmailCode?t('friends.sendingCode'):emailCooldown>0?t('friends.resendCooldown',{seconds:emailCooldown}):t('friends.sendCode')}
              </Button>
            </div>
          </Field>
          <Field label={t('friends.emailCode')}><Input type="text" inputMode="numeric" required minLength={6} maxLength={6} pattern="\d{6}" autoComplete="one-time-code" value={emailCode} onChange={e=>setEmailCode(e.target.value)} disabled={busy}/></Field>
        </>:null}
        {mode==='reset'&&resetMethod==='email'?<Field label={t('friends.emailCode')}><Input type="text" inputMode="numeric" required minLength={6} maxLength={6} pattern="\d{6}" autoComplete="one-time-code" value={emailCode} onChange={e=>setEmailCode(e.target.value)} disabled={busy}/></Field>:null}
        {mode==='reset'&&resetMethod==='admin'?<Field label={t('friends.resetCode')}><Input required autoComplete="off" value={resetCode} onChange={e=>setResetCode(e.target.value)} disabled={busy}/></Field>:null}
        <Field label={mode==='reset'?t('friends.newPassword'):t('friends.password')} hint={t('friends.passwordHint')}><Input type="password" required minLength={12} maxLength={72} pattern="[!-~]{12,72}" title={t('friends.passwordRuleTitle')} autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete={mode==='login'?'current-password':'new-password'} value={password} onChange={e=>setPassword(e.target.value)} disabled={busy}/></Field>
        {mode==='login'?(
          <button type="button" className="-mt-2 justify-self-end text-sm font-medium text-primary hover:underline focus-visible:underline disabled:opacity-50"
            disabled={busy} onClick={()=>switchAuthMode('reset')}>
            {t('friends.forgotPassword')}
          </button>
        ):null}
        {requiresConsent?<RegistrationConsent value={registrationConsent} onChange={setRegistrationConsent} serverUrl={config?.serverUrl??''} disabled={busy}/>:null}
        <Button type="submit" disabled={busy||!config?.serverUrl||(requiresConsent&&(!isRegistrationConsentValid(registrationConsent)||!isPolicyService(config.serverUrl)))}>{busy?t('friends.processing'):mode==='login'?t('friends.submitLogin'):mode==='register'?t('friends.submitRegister'):t('friends.submitReset')}</Button>
      </form></CardContent></Card>:<>
      <div className="friends-hub">
        {!(section==='interact' && params.get('peer')) && <div className="friends-banner bg-card">
          <div className="friends-id">
            <Link to="/friends/me" aria-label={t('friends.myProfile')} className="friends-portrait"><Avatar user={account}/></Link>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <strong className="truncate text-lg">{account.nickname}</strong><TitleBadges titles={previewTitles}/>
              </div>
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="truncate">@{account.username}</span>
                <span className={cn('size-2 shrink-0 rounded-full',status.connected&&!config?.invisible?'bg-emerald-500':'bg-muted-foreground/40')}/>
                <span className="shrink-0">{config?.invisible?t('friends.invisible'):status.connected?t('friends.connected'):t('friends.disconnected')}</span>
              </p>
            </div>
          </div>
          <div className="friends-code">
            <div><p className="text-xs text-muted-foreground">{t('friends.friendCode')}</p><code className="select-all text-sm font-semibold tracking-wider">{account.friendCode}</code></div>
            <Button size="sm" variant="outline" onClick={()=>void copyFriendCode(account.friendCode)}>{t('common.copy')}</Button>
          </div>
          <Link to="/friends/me" className={buttonClassName({variant:'outline'})}>{t('friends.myProfile')} <span aria-hidden="true">↗</span></Link>
        </div>}
        <nav aria-label={t('friends.navAria')} className="friends-tabs bg-card">
          <span aria-hidden="true" className="friends-slider" style={{transform:`translateX(${tabs.findIndex(item=>item.id===section)*100}%)`}}/>
          {tabs.map(item=><button key={item.id} type="button" aria-current={section===item.id?'page':undefined} onClick={()=>go(item.id)}>
            <GeometryIcon name={item.icon}/><span>{item.label}</span>
            {item.count>0?<span className="friends-badge" aria-label={item.id==='mail'?t('friends.unreadMail',{count:item.count}):item.id==='interact'?t('friends.unreadInteractions',{count:item.count}):t('friends.pendingRequestsAria',{count:item.count})}>{item.count>99?'99+':item.count}</span>:null}
          </button>)}
        </nav>
        <div ref={directory} key={section} data-friends-section={section} className="friends-content min-w-0 space-y-5">
          {section==='interact'?<Suspense fallback={null}><InteractPanel key={account.id} interact={interact} friends={friends} peerId={params.get("peer")} onSelect={peer=>setParams(peer?{tab:"interact",peer}:{tab:"interact"})} onOpenShare={opts=>setShareDialog({open:true,kind:opts?.kind??'phrase',lockedFriend:opts?.lockedFriend??null})}/></Suspense>:null}
          {section==='mail'?<Suspense fallback={null}><MailboxPanel key={account.id} mail={mail}/></Suspense>:null}
          {section==='settings'?<div className="friends-settings">
        <div className="friends-account">
        <Card><CardHeader><CardTitle>{t('friends.profileSectionTitle')}</CardTitle></CardHeader><CardContent className="space-y-4">
          <div className="friends-avatar-editor">
            <Avatar user={account}/>
            <div className="min-w-0 flex-1"><div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1"><p className="min-w-0 truncate font-medium">{account.nickname}</p><TitleBadges titles={previewTitles}/></div><p className="mt-0.5 truncate text-xs text-muted-foreground">@{account.username}</p></div>
            <div className="flex shrink-0 flex-col items-end gap-1"><Button size="sm" variant="outline" disabled={busy} onClick={openAvatarPicker}>{t('friends.changeAvatar')}</Button></div>
          </div>
          <form className="space-y-3" onSubmit={e=>{e.preventDefault();void perform(()=>api.friendsAction('profile',null,{nickname,avatar}),t('friends.profileSaved'));}}>
            <Field label={t('friends.nickname')}><Input required value={nickname} maxLength={32} onChange={e=>setNickname(e.target.value)} disabled={busy}/></Field>
            <p className="text-xs leading-relaxed text-muted-foreground">{t('friends.currentAvatar',{name:avatarPreset(avatar).name,work:avatarPreset(avatar).work})}</p>
            <Button type="submit" size="sm" disabled={busy}>{t('friends.saveProfile')}</Button>
          </form>
        <TitleRedemption key={account.id} disabled={titleActions.busy} claiming={titleActions.claiming} onClaim={titleActions.claim}/>
        </CardContent></Card>
        <Card><CardHeader><CardTitle>{t('friends.accountSecurity')}</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <EmailBindingSection key={account.id} account={account} disabled={busy} onBound={next=>{const store=useFriendsStore.getState();store.apply(next,store.epoch);void controller.current?.refresh();}}/>
          <details><summary className="cursor-pointer text-xs text-muted-foreground">{t('friends.changePassword')}</summary><form className="mt-3 flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();const value=newPassword;setNewPassword('');setPasswordCode('');void perform(()=>api.changeFriendsPassword(value,passwordCode),t('friends.passwordUpdated'));}}>{account.emailBound&&<SecurityEmailCode key={account.id} purpose="password" masked={account.emailMasked} value={passwordCode} onChange={setPasswordCode} disabled={busy}/>}<Input type="password" autoComplete="new-password" autoCapitalize="none" autoCorrect="off" spellCheck={false} pattern="[!-~]{12,72}" title={t('friends.passwordRuleTitle')} aria-label={t('friends.newPassword')} minLength={12} maxLength={72} required value={newPassword} onChange={e=>setNewPassword(e.target.value)} className="min-w-0 flex-1" disabled={busy}/><Button type="submit" size="sm" disabled={busy}>{t('friends.updatePassword')}</Button></form></details>
        </CardContent></Card>
        </div>
        <Card><CardHeader><CardTitle>{t('friends.privacyTitle')}</CardTitle></CardHeader><CardContent className="friends-privacy">
          <div className="privacy-row">
            <label className="privacy-option"><input type="checkbox" className="accent-primary" checked={privacy.shareGame} disabled={busy} onChange={e=>togglePrivacy({shareGame:e.target.checked})}/><span>{t('friends.shareGame')}<span className="mt-1 block text-xs text-muted-foreground">{t('friends.shareGameHint')}</span></span></label>
          </div>
          <div className="privacy-row">
            <label className="privacy-option"><input type="checkbox" className="accent-primary" checked={privacy.shareLibrary} disabled={busy} onChange={e=>togglePrivacy({shareLibrary:e.target.checked})}/><span>{t('friends.shareLibrary')}<span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{t('friends.shareLibraryHint')}</span></span></label>
            <p role="status" className={`text-xs leading-relaxed ${status.libraryError?'text-destructive':'text-muted-foreground'}`}>{status.libraryError?t('friends.librarySyncFailed'):status.libraryPending?t('friends.libraryPending'):privacy.shareLibrary?librarySynced?t('friends.librarySyncedAt',{time:librarySynced}):t('friends.libraryAwaitingSync'):status.libraryPending===false?t('friends.libraryOff'):t('friends.libraryOffPending')}</p>
          </div>
          <div className="privacy-row">
            <label className="privacy-option"><input type="checkbox" className="accent-primary" checked={privacy.shareHistory} disabled={busy} onChange={e=>togglePrivacy({shareHistory:e.target.checked})}/><span>{t('friends.shareHistory')}<span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{t('friends.shareHistoryHint')}</span></span></label>
            <p role="status" className={`text-xs leading-relaxed ${status.historyError?'text-destructive':'text-muted-foreground'}`}>{status.historyError?t('friends.historySyncFailed'):status.historyPending?t('friends.historyPending'):privacy.shareHistory?historySynced?t('friends.historySyncedAt',{time:historySynced}):t('friends.historyAwaitingSync'):status.historyPending===false?t('friends.historyOff'):t('friends.historyOffPending')}</p>
          </div>
          <div className="privacy-row">
            <label className="privacy-option"><input type="checkbox" className="accent-primary" checked={privacy.invisible} disabled={busy} onChange={e=>togglePrivacy({invisible:e.target.checked})}/><span>{t('friends.invisible')}<span className="mt-1 block text-xs text-muted-foreground">{t('friends.invisibleHint')}</span></span></label>
          </div>
          <div className="privacy-row">
            <label className="privacy-option"><input type="checkbox" className="accent-primary" checked={privacy.receiveInteractions} disabled={busy} onChange={e=>togglePrivacy({receiveInteractions:e.target.checked})}/><span>{t('friends.receiveInteractions')}<span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{t('friends.receiveInteractionsHint')}</span></span></label>
          </div>
          <details><summary className="cursor-pointer text-sm">{t('friends.hiddenGames',{count:hiddenGameIds.length})}</summary><div className="mt-3 space-y-2"><Input aria-label={t('friends.hiddenGamesSearch')} placeholder={t('friends.hiddenGamesPlaceholder')} value={query} onChange={e=>setQuery(e.target.value)}/><div className="max-h-48 space-y-2 overflow-y-auto">{selected.map(game=><label key={game.id} className="flex items-center gap-2 text-xs"><input type="checkbox" className="accent-primary" checked={hiddenGameIds.includes(game.id)} disabled={busy} onChange={e=>toggleHiddenGameLocal(game.id,e.target.checked)}/><span className="truncate">{game.title}</span></label>)}</div>{matchingGames.length>200?<p role="status" className="text-xs text-muted-foreground">{t('friends.hiddenGamesTruncated')}</p>:null}{!games.length?<p className="text-xs text-muted-foreground">{t('friends.hiddenGamesEmpty')}</p>:null}</div></details>
          <p className="text-xs leading-relaxed text-muted-foreground">{t('friends.hiddenGamesNote')}</p>
            <p className="privacy-sync-note text-xs leading-relaxed text-muted-foreground">{t('friends.syncNote')}</p>
        </CardContent></Card>
          </div>:null}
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
      <div className="friends-tools">
        <h2 className="text-xl font-semibold">{t('friends.myFriendsTitle')} <span className="text-sm font-normal tabular-nums text-muted-foreground">{friends.length}</span></h2>
        {friends.length?<div className="friends-search">
          <GeometryIcon name="search"/>
          <Input ref={friendSearch} aria-label={t('friends.searchFriend')} placeholder={t('friends.friendSearchPlaceholder')}
            value={friendQuery} onChange={e=>setFriendQuery(e.target.value)}
            onKeyDown={e=>{if(e.key==='Escape'&&!e.nativeEvent.isComposing&&friendQuery){e.stopPropagation();setFriendQuery('');}}}/>
          {friendQuery?<button aria-label={t('common.clear')} type="button" onClick={()=>{setFriendQuery('');friendSearch.current?.focus();}}><GeometryIcon name="close"/></button>:null}
        </div>:null}
        <Button size="sm" variant="outline" disabled={busy} loading={refreshing} onClick={()=>void refreshDirectory()}>{t('friends.refresh')}</Button>
        <Button size="sm" onClick={()=>go('discover')}><GeometryIcon name="search" className="size-4"/>{t('friends.tabDiscover')}</Button>
      </div>
      {friends.length?<div className="friends-filters" role="group" aria-label={t('friends.myFriendsTitle')}>
        {([
          ['all',t('common.all'),matching.length],
          ['online',t('friends.online'),online.length],
          ['playing',t('friends.playing'),playing.length],
        ] as const).map(([id,label,count])=><button key={id} type="button" disabled={view?.stale&&id!=='all'}
          aria-pressed={filter===id} onClick={()=>changePresence(id)}>
          {label}<span>{view?.stale&&id!=='all'?'—':count}</span>
        </button>)}
      </div>:null}
      {view?.stale?<p role="status" className="text-sm text-muted-foreground">{t('friends.stale')}</p>:null}
      {!view?<p role="status" className="friends-empty">{error?t('friends.listUnavailable'):t('friends.listLoading')}</p>
        :!friends.length?<div className="friends-empty"><GeometryIcon name="friends"/><p>{t('friends.empty')}</p><Button variant="outline" onClick={()=>go('discover')}>{t('friends.firstFriend')}</Button></div>
        :!filteredFriends.length?<div className="friends-empty"><GeometryIcon name="search"/><p role="status">{t('friends.noMatch')}</p><Button variant="outline" onClick={clearFilters}>{t('common.reset')}</Button></div>
        :<div className="friend-grid">{filteredFriends.map(friend=>{
          const live=!view.stale&&friend.online;
          const game=live?friend.game:null;
          const href=`/friends/${encodeURIComponent(friend.id)}`;
          return <article key={friend.id} data-presence={game?'playing':live?'online':'offline'} className="friend-tile glass-tile bg-card">
            <div className="friends-id">
              <Link to={href} aria-label={t('friends.viewProfileOf',{name:friend.nickname})} className="friends-portrait"><Avatar user={friend}/></Link>
              <div className="min-w-0">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5"><Link to={href} title={friend.nickname} className="truncate font-semibold hover:text-primary">{friend.nickname}</Link><TitleBadges titles={friend.titles}/></div>
                <p className="truncate text-xs text-muted-foreground">@{friend.username}</p>
              </div>
            </div>
            <div className="friend-activity">
              <p><span aria-hidden="true" className="friend-dot"/>{view.stale?t('friends.statusStale'):live?game?t('friends.playing'):t('friends.online'):offlineStatusLabel(friend.lastSeenAt,view)}</p>
              {game?<div className="friend-game">
                <span className="friend-equalizer" aria-hidden="true"><i/><i/><i/><i/></span>
                <div className="min-w-0"><p className="truncate text-sm font-medium" title={game.title}>{game.title}</p>
                <LiveElapsed className="block text-xs text-muted-foreground" game={game} view={view}/></div>
              </div>:null}
            </div>
          <div className="friend-actions">
            <Link to={href}>{t('friends.openLibrary')} <GeometryIcon name="arrow-left" className="size-4 rotate-180"/></Link>
            <div className="flex items-center gap-1">
              {(()=>{const friendUnread=unreadByFriend.get(friend.id)??0;return <Button type="button" size="sm" variant="ghost" className="h-8 gap-1.5 px-2.5 text-xs" onClick={()=>setParams({tab:'interact',peer:friend.id})}><span>{t('friends.recommendToFriend')}</span>{friendUnread>0?<span aria-label={t('friends.unreadInteractions',{count:friendUnread})} className="inline-flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-4 text-primary-foreground tabular-nums">{friendUnread>99?'99+':friendUnread}</span>:null}</Button>;})()}
              <details className="relative"
              onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))event.currentTarget.open=false;}}
              onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();event.currentTarget.open=false;event.currentTarget.querySelector('summary')?.focus();}}}
              ><summary aria-label={t('friends.manage',{name:friend.nickname})} className="flex size-7 cursor-pointer list-none items-center justify-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden"><span aria-hidden="true">•••</span></summary><div className="lg-popover absolute bottom-8 right-0 z-10 flex w-36 flex-col rounded-xl border border-border p-1.5 text-foreground shadow-lg">
              <button type="button" className="rounded-lg px-3 py-2 text-left text-xs hover:bg-muted" disabled={busy} onClick={()=>setReportTarget({id:friend.id,username:friend.username,nickname:friend.nickname,gameKey:null,defaultReason:'cover'})}>{t('friends.report')}</button>
              <button type="button" disabled={busy} className="rounded-lg px-3 py-2 text-left text-xs hover:bg-muted" onClick={()=>setConfirm({action:'block',user:friend})}>{t('friends.block')}</button>
              <button type="button" disabled={busy} className="rounded-lg px-3 py-2 text-left text-xs text-destructive hover:bg-destructive/5" onClick={()=>setConfirm({action:'remove',user:friend})}>{t('friends.remove')}</button>
            </div></details>
            </div>
          </div>
        </article>})}</div>}
      {view?.blocked.length?<details className="rounded-lg border border-border bg-card p-4"><summary className="cursor-pointer text-sm">{t('friends.blockedTitle',{count:view.blocked.length})}</summary><div className="mt-3 space-y-2">{view.blocked.map(user=><div key={user.id} className="flex items-center justify-between gap-3 text-sm"><span>{user.nickname}</span><Button size="sm" variant="ghost" disabled={busy} onClick={()=>action('unblock',user.id)}>{t('friends.unblock')}</Button></div>)}</div></details>:null}

          </>:null}
        </div>
      </div>
    </>}
    <ConfirmDialog open={Boolean(confirm)} title={confirm?.action==='block'?t('friends.confirmBlockTitle'):t('friends.confirmRemoveTitle')} description={confirm?t('friends.confirmBlockBody',{name:confirm.user.nickname}):''} confirmText={confirm?.action==='block'?t('friends.block'):t('friends.remove')} destructive onCancel={()=>setConfirm(null)} onConfirm={()=>{if(confirm){action(confirm.action,confirm.user.id);setConfirm(null);}}}/>
    <ConfirmDialog open={Boolean(addTarget)} title={t('friends.confirmSendTitle')} description={addTarget?t('friends.confirmSendBody',{username:addTarget.username,nickname:addTarget.nickname}):''} confirmText={t('friends.sendRequest')} busy={busy} onCancel={()=>setAddTarget(null)} onConfirm={()=>{if(addTarget)requestUser(addTarget);}}/>
    {account&&avatarOpen?<AvatarPickerDialog key={account.id} current={avatar} saving={busy} onClose={()=>setAvatarOpen(false)} onConfirm={saveAvatar}>
      <TitleSettings state={titleState} disabled={titleActions.busy} onSave={titleActions.save}/>
    </AvatarPickerDialog>:null}
    <ReportDialog open={Boolean(reportTarget)} busy={busy} defaultReason={reportTarget?.defaultReason??'cover'} target={reportTarget?{username:reportTarget.username,nickname:reportTarget.nickname}:null} onClose={()=>setReportTarget(null)} onSubmit={submitReport}/>
    {shareDialog.open?(
      <Suspense fallback={null}>
        <ShareToFriendDialog
          open
          initialKind={shareDialog.kind}
          lockedFriend={shareDialog.lockedFriend}
          friends={friends}
          onClose={()=>setShareDialog({open:false})}
          onSent={()=>{void interact.refresh();}}
        />
      </Suspense>
    ):null}
  </div>;
}
