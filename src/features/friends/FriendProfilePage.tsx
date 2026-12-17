import { ToastNotice } from "@/components/Toast";
import { formatDateTime } from "../../lib/date-format.ts";
/**
 * i18n 状态：返回链接、刷新按钮、登录/不可用空态、主页徽标、在线状态、统计三卡、
 * 公开游戏库区块标题与筛选、分页、作品卡片的固定文案、区块导航与错误分类文案都已接入 `t()`。
 * 仍保留中文的部分：`formatPlayTime()` 的时长单位（`src/types/game.ts`，不在本次
 * 可改范围）、`syncTime()` 的 `zh-CN` 日期格式、作品标题/开发商/原名等用户数据、
 * 以及后端返回的原始错误消息（`errorMessage()`）。
 */
import { useToast } from '@/components/Toast';
import {useEffect,useMemo,useRef,useState} from 'react';
import {Link,useParams} from 'react-router-dom';
import {BackLink} from '@/components/ui/back-button';
import {Button,buttonClassName} from '@/components/ui/button';
import {Card,EmptyState} from '@/components/ui/card';
import {Input} from '@/components/ui/input';
import {Badge} from '@/components/ui/badge';
import {GAME_STATUSES,formatPlayTime} from '@/types/game';
import {useStatusLabel} from '@/features/i18n/status-label';
import {useTranslate,currentTranslate} from '@/lib/i18n';
import {formatRating} from '@/lib/rating';
import type {GameStatus} from '@/types/game';
import {errorMessage} from '@/features/io/io';
import {FriendAvatar} from './FriendAvatar';
import {TitleBadges} from './TitleBadge';
import {canCompareProfile,createProfileController,libraryCoverSource,loadHistoryLibrary,offlineStatusLabel,profilePlaying,readFriendsSnapshot} from './model';
import {LiveElapsed} from './LiveElapsed';
import {useAppStore} from '@/store/app';
import {ProfilePlayHistory} from './ProfilePlayHistory';
import {SharedTastePanel} from './SharedTastePanel';
import {ProfileSectionNav} from './ProfileSectionNav';
import type {ProfileSectionId,ProfileSectionItem} from './ProfileSectionNav';
import {friendsHistory,friendsHistoryCovers,friendsProfile,friendsReport,friendsStatus} from './api';
import type {ReportReason} from './api';
import {ReportDialog} from './ReportDialog';
import {startFriendsPolling} from './polling';
import {useFriendsStore} from './store';
import type {Friend,FriendHistory,FriendProfile,FriendProfileView,SharedLibraryGame} from './types';

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** 时间格式属于本地化数据，不是界面文案，所以只把「尚未同步」这句交给字典。 */
function syncTime(value:number|null,t:Translate){
  if(value===null||!Number.isFinite(value))return t('friends.notSynced');
  return formatDateTime(new Date(value*1000),{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
}

/** 按错误码分四类文案；`t` 从调用点传入，避免在模块级写死语言。 */
function profileError(error:unknown,t:Translate){
  const message=String(error);
  if(message.includes('FRIENDS_SESSION'))return t('friends.errorSession');
  if(message.includes('FRIENDS_UNAVAILABLE'))return t('friends.errorUnavailable');
  if(message.includes('FRIENDS_NETWORK'))return t('friends.errorNetwork');
  return t('friends.errorGeneric');
}

function LibraryCard({game,onReport}:{game:SharedLibraryGame;onReport?:(game:SharedLibraryGame)=>void}){
  const [failed,setFailed]=useState(false);
  const t=useTranslate();
  const statusLabel=useStatusLabel();
  const cover=libraryCoverSource(game.coverUrl);
  useEffect(()=>setFailed(false),[cover]);
  return <Card className="flex min-w-0 overflow-hidden">
    <div className="relative flex w-24 shrink-0 items-center justify-center bg-muted sm:w-28">
      {cover&&!failed?<img src={cover} alt="" loading="lazy" decoding="async" onError={()=>setFailed(true)} className="absolute inset-0 size-full object-cover"/>:<span aria-hidden="true" className="px-3 text-center text-xs leading-relaxed text-muted-foreground">{t('friends.coverMissing')}</span>}
    </div>
    <div className="flex min-w-0 flex-1 flex-col gap-2 p-4">
      <h3 className="break-words text-sm font-semibold leading-relaxed">{game.title}</h3>
      {game.originalTitle&&game.originalTitle!==game.title?<p className="truncate text-xs text-muted-foreground" title={game.originalTitle}>{game.originalTitle}</p>:null}
      {game.developer?<p className="truncate text-xs text-muted-foreground" title={game.developer}>{game.developer}</p>:null}
      <div><Badge variant="secondary">{statusLabel(game.status)}</Badge></div>
      <div className="mt-auto space-y-1 pt-1 text-xs text-muted-foreground">
        <p>{t('friends.personalRating')} <span className={game.rating===null?'':'font-medium tabular-nums text-foreground'}>{game.rating===null?t('friends.unrated'):`${formatRating(game.rating)} / 10`}</span></p>
        <p>{t('friends.totalPlay')} <span className="tabular-nums text-foreground">{formatPlayTime(game.playTimeSeconds)}</span></p>
        {onReport?<p className="pt-1"><button type="button" className={buttonClassName({variant:'ghost',size:'sm',className:'h-8 px-2 text-xs text-muted-foreground hover:text-destructive'})} onClick={()=>onReport(game)}>{t('friends.reportCover')}</button></p>:null}
      </div>
    </div>
  </Card>;
}

interface ReportTarget {id:string;username:string;nickname:string;gameKey:string|null;defaultReason:ReportReason}
interface OverlapAccess {syncedAt:number|null;initialPage:FriendProfile|null}

export default function FriendProfilePage(){
  const {id}=useParams<{id?:string}>();
  const t=useTranslate();
  const statusLabel=useStatusLabel();
  const status=useFriendsStore(state=>state.status),epoch=useFriendsStore(state=>state.epoch);
  const account=status?.account;
  // Same reason as the friends list: the polling controllers below only need to
  // know *which* account is signed in, not its current nickname or avatar.
  const accountId=account?.id;
  const runningKey=useAppStore(state=>Object.entries(state.gameProcesses).filter(([,process])=>process.status==='running').map(([gameId,process])=>`${gameId}:${process.sessionId}`).sort().join(','));
  const previousRunningKey=useRef(runningKey);
  // `/friends/me` has no route parameter. A link can also use the account ID.
  const mine=id===undefined||id==='me'||id.toLowerCase()===accountId?.toLowerCase();
  const target=mine?accountId??'':id;
  const [search,setSearch]=useState('');
  const [filter,setFilter]=useState<{query:string;status:GameStatus|null;offset:number}>({query:'',status:null,offset:0});
  const identity=`${status?.config.serverUrl??''}:${account?.id??''}:${epoch}:${target}`;
  const requestKey=`${identity}:${JSON.stringify(filter)}`;
  const [result,setResult]=useState<{key:string;value:FriendProfileView|null;heading:{identity:string;profile:Friend}|null}>({key:'',value:null,heading:null});
  const [failure,setFailure]=useState<{key:string;message:string}>({key:'',message:''});
  const [pending,setPending]=useState<{key:string;loading:boolean}>({key:'',loading:false});
  const [history,setHistory]=useState<{key:string;value:FriendHistory|null;error:string}>({key:'',value:null,error:''});
  const [historyAttempt,setHistoryAttempt]=useState(0);
  const [historyLibrary,setHistoryLibrary]=useState<{key:string;games:SharedLibraryGame[]}>({key:'',games:[]});
  const [profileAccess,setProfileAccess]=useState<{key:string;historyCovers:boolean;self:boolean;overlap:OverlapAccess|null}>({key:'',historyCovers:false,self:false,overlap:null});
  const [reportTarget,setReportTarget]=useState<ReportTarget|null>(null);
  const [reporting,setReporting]=useState(false);
  const toast=useToast();
  const [reportError,setReportError]=useState('');
  const [activeSection,setActiveSection]=useState<ProfileSectionId>('friend-library');
  const controller=useRef<ReturnType<typeof createProfileController>|null>(null);
  // The controller lives for one identity (account + target). Filters and
  // polling read the latest values through refs so changing a page never
  // tears down the controller or throws away its last successful view.
  const filterRef=useRef(filter);filterRef.current=filter;
  const requestKeyRef=useRef(requestKey);requestKeyRef.current=requestKey;
  const identityRef=useRef(identity);identityRef.current=identity;
  // Manual-refresh feedback: the controller swallows load errors into `onError`,
  // so the button has to learn about the failure through this flag.
  const refreshing=useRef(false);
  const failed=useRef(false);
  const fallbackCovers=useRef<{key:string;games:SharedLibraryGame[]}|null>(null);
  const libraryVersion=useRef<number|null>(null);
  const view=result.key===identity?result.value:null;
  const snapshot=account?readFriendsSnapshot(account.id):null;
  const cachedProfile=mine
    ? account&&{...account,titles:snapshot?.me.titles??account.titles}
    : snapshot?.friends.find(friend=>friend.id===target);
  const profile=result.heading?.identity===identity?result.heading.profile:cachedProfile;
  const error=failure.key===requestKey?failure.message:'';
  // A stale view stays on screen with a banner; only an error without any
  // previous data (or a session expiry, which clears `view`) is blocking.
  const blocked=Boolean(error)&&!view;
  const loading=Boolean(account)&&(pending.key!==requestKey||pending.loading);
  const historyValue=history.key===identity?history.value:null;
  const historyError=history.key===identity?history.error:'';
  const isSelf=mine||view?.self===true;
  const gated=view?.viewerLibraryShared===false&&!isSelf;
  const overlapAccess=profileAccess.key===identity?profileAccess.overlap:null;
  // The history block only exists once the profile request has answered, so an
  // entry must never be offered before its target section is in the DOM.
  const historyReady=profileAccess.key===identity;
  // Overlap needs both sides to share: `canCompareProfile` already gates the
  // stored access, and a self profile must never get an overlap entry at all.
  const overlapReady=Boolean(account)&&!blocked&&!isSelf&&overlapAccess!==null;

  useEffect(()=>{
    const timer=window.setTimeout(()=>setFilter(current=>current.query===search.trim()?current:{...current,query:search.trim(),offset:0}),300);
    return()=>window.clearTimeout(timer);
  },[search]);

  useEffect(()=>{
    if(!accountId||!target)return;
    let alive=true;
    const next=createProfileController({
      load:friendsProfile,
      onChange:value=>{if(alive){
        const key=requestKeyRef.current,id=identityRef.current;
        setResult(current=>({key:id,value,heading:value?{identity:id,profile:value.profile}:current.heading}));
        if(value&&!value.stale){
          libraryVersion.current=value.syncedAt;
          setFailure({key,message:''});
          const input=filterRef.current,initialPage=!input.query&&!input.status&&input.offset===0;
          setProfileAccess(current=>{
            const previous=current.key===id?current.overlap:null;
            let overlap:OverlapAccess|null=null;
            if(canCompareProfile(value)){
              // Changing the visible library filters must not restart the full comparison.
              overlap=previous?.syncedAt===value.syncedAt?previous:{
                syncedAt:value.syncedAt,
                initialPage:initialPage?value:null,
              };
            }
            return {key:id,historyCovers:value.libraryShared&&(value.self||value.viewerLibraryShared),self:value.self,overlap};
          });
        }
      }},
      onLoading:value=>{if(alive)setPending({key:requestKeyRef.current,loading:value});},
      onError:cause=>{if(alive){
        failed.current=true;
        const id=identityRef.current;
        setFailure({key:requestKeyRef.current,message:profileError(cause,currentTranslate)});
        // Transient failures keep the old library and comparison; only a lost
        // session invalidates the (now hidden) access grants.
        if(String(cause).includes('FRIENDS_SESSION'))setProfileAccess(current=>current.key===id&&current.overlap?{...current,overlap:null}:current);
        const state=useFriendsStore.getState(),currentEpoch=state.epoch;void friendsStatus().then(value=>{if(alive)state.apply(value,currentEpoch);}).catch(()=>{});
      }},
    });
    controller.current=next;
    const stopPolling=startFriendsPolling(()=>next.refresh({target,...filterRef.current}),60_000);
    return()=>{alive=false;stopPolling();next.reset();if(controller.current===next)controller.current=null;};
  },[identity,accountId,target]);

  // Every filter/page change (and the initial mount) asks the current
  // controller for new data; the previous view stays until it answers.
  useEffect(()=>{
    if(!accountId||!target)return;
    void controller.current?.refresh({target,query:filter.query,status:filter.status,offset:filter.offset});
  },[identity,accountId,target,filter.query,filter.status,filter.offset]);

  useEffect(()=>{
    if(!accountId||!target)return;
    let alive=true,pending=false;
    const load=()=>{
      if(pending)return;
      pending=true;
      void (async()=>{
        try{
          const value=await friendsHistory({target,days:7});
          if(!alive)return;
          setHistory({key:identity,value,error:''});
          if(!value.enabled||!value.sessions.length){setHistoryLibrary({key:identity,games:[]});return;}
          let games:SharedLibraryGame[];
          try{games=await friendsHistoryCovers(target);}
          catch{
            // Older servers have no batch endpoint. Cache the compatible scan
            // until the visible history or the library sync version changes.
            const key=JSON.stringify([identity,libraryVersion.current,value.sessions]);
            games=fallbackCovers.current?.key===key?fallbackCovers.current.games:await loadHistoryLibrary(target,friendsProfile,()=>alive);
            if(alive)fallbackCovers.current={key,games};
          }
          if(alive)setHistoryLibrary({key:identity,games});
        }catch(cause){if(alive){setHistory({key:identity,value:null,error:profileError(cause,currentTranslate)});setHistoryLibrary({key:identity,games:[]});}}
        finally{pending=false;}
      })();
    };
    const stopPolling=startFriendsPolling(load,60_000);
    return()=>{alive=false;stopPolling();};
  },[identity,accountId,target,historyAttempt]);

  // Read the two fields the clamp needs as primitives so the effect can depend
  // on them directly instead of on the whole `view` snapshot object.
  const viewTotal=view?.total??0;
  const viewShared=view?.libraryShared===true;
  useEffect(()=>{if(viewShared&&filter.offset>0&&filter.offset>=viewTotal)setFilter(current=>({...current,offset:0}));},[viewTotal,viewShared,filter.offset]);

  // A manual refresh must say what happened: the button only proves it was
  // clicked, and a failed reload keeps the previous numbers on screen.
  const refresh=()=>{
    const active=controller.current;
    if(!active||refreshing.current)return;
    refreshing.current=true;
    failed.current=false;
    void active.refresh({target,...filter})
      .then(()=>{toast(failed.current?t('friends.refreshFailed'):t('friends.refreshDone'));})
      .finally(()=>{refreshing.current=false;});
    setHistoryAttempt(value=>value+1);
  };
  const playing=profilePlaying(view);
  useEffect(()=>{
    if(previousRunningKey.current===runningKey)return;
    previousRunningKey.current=runningKey;
    if(isSelf&&accountId)void controller.current?.refresh({target,...filter});
  },[runningKey,isSelf,accountId,target,filter]);
  const pageSize=view?.pageSize??24;

  // Entries mirror the blocks that actually render: the library always exists,
  // history waits for its access answer, and overlap needs both sides sharing.
  const sections=useMemo<ProfileSectionItem[]>(()=>{
    const items:ProfileSectionItem[]=[{id:'friend-library',label:t('friends.libraryTitle')}];
    if(account&&!blocked&&historyReady)items.push({id:'friend-history',label:t('friends.historyNavLabel')});
    if(overlapReady)items.push({id:'friend-overlap',label:t('friends.overlapTitle')});
    return items;
  },[account,blocked,historyReady,overlapReady,t]);
  const activeId=sections.some(item=>item.id===activeSection)?activeSection:sections[0].id;

  const submitReport=(input:{reason:ReportReason;detail:string})=>{
    if(!reportTarget||reporting)return;
    const source=reportTarget;setReporting(true);setReportError('');
    void friendsReport({target:source.id,gameKey:source.gameKey,reason:input.reason,detail:input.detail||null}).then(result=>{
      toast(result.duplicate?t('friends.reportDuplicate'):t('friends.reportSubmitted'));
      setReportTarget(null);
    }).catch(cause=>setReportError(errorMessage(cause))).finally(()=>setReporting(false));
  };
    const isBlockedFriend=Boolean(snapshot?.blocked.some(user=>user.id===target));
    const filtered=Boolean(filter.query||filter.status);
  return <div className="mx-auto flex max-w-6xl flex-col gap-5 p-6">
    {view?.stale?<div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/50 px-4 py-3 text-sm">
      <span>{t('friends.refreshFailed')}</span>
      <Button size="sm" variant="outline" disabled={loading} loading={loading} onClick={refresh}>{t('friends.unavailableRetry')}</Button>
    </div>:null}
    {/*
      Sticky toolbar: the way back must not scroll away. `main` (src/App.tsx:358)
      is the only scroll container, so `sticky top-0` pins this bar to the top of
      the viewport while the profile scrolls underneath it. The negative margins
      cancel the page padding so the bar starts flush and spans the full column.
      The section links stay with the back and refresh controls so users can jump
      between the library and activity blocks while reading any of them.
    */}
    <header data-profile-sticky-header className="page-header -mx-6 -mt-6 flex min-w-0 flex-col gap-2 border-b border-border px-6 py-3 shadow-sm [.glass_&]:border-[hsl(var(--glass-border))] [.glass_&]:bg-[hsl(var(--glass))] [.glass_&]:backdrop-blur-glass [.glass_&]:backdrop-saturate-150 [.glass_&]:shadow-[inset_0_1px_0_0_hsl(var(--glass-highlight)),0_12px_36px_-14px_var(--glass-shadow)]">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
          <BackLink to="/friends" className="h-10 gap-2.5 pl-2 pr-4 text-sm">{t('friends.backToList')}</BackLink>
          <span aria-hidden="true" className="text-xs text-muted-foreground">/</span>
          <span className="text-sm font-medium">{isSelf?t('friends.badgeSelf'):t('friends.badgeFriend')}</span>
          {profile?<span className="min-w-0 truncate text-xs text-muted-foreground">@{profile.username}</span>:null}
        </div>
        <Button size="md" variant="outline" className="h-10" disabled={!account||loading} onClick={refresh}>{loading?t('friends.updating'):t('friends.refreshProfile')}</Button>
      </div>
      {account&&!blocked&&profile&&sections.length>1?<ProfileSectionNav
        items={sections} activeId={activeId} label={t('friends.sectionNavAria')}
        onActiveChange={setActiveSection}/>:null}
    </header>
    {reportError?<ToastNotice message={reportError} />:null}
    {!status?<p role="status" className="py-12 text-center text-sm text-muted-foreground">{t('friends.loadingSession')}</p>:!account?<EmptyState title={t('friends.loginRequired')} description={t('friends.loginRequiredBody')} action={<Link to="/friends" className={buttonClassName({variant:'default',size:'sm'})}>{t('friends.loginRequiredAction')}</Link>}/>:blocked?<div role="alert"><EmptyState title={t('friends.profileUnavailable')} description={error} action={<Button size="sm" variant="outline" disabled={loading} onClick={refresh}>{t('friends.unavailableRetry')}</Button>}/></div>:null}
    {account&&!blocked&&profile?(
      <Card className="overflow-hidden">
        <div className="h-12 border-b border-primary/10 bg-primary/5 sm:h-16" aria-hidden="true"/>
        <div className="flex flex-wrap items-start gap-4 p-5 sm:p-6">
          <div className="-mt-12 rounded-2xl border-4 border-card bg-card"><FriendAvatar user={profile} large/></div>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <h1 className="min-w-0 break-words text-xl font-semibold">{profile.nickname}</h1>
              <TitleBadges titles={profile.titles}/>
              <Badge variant="secondary">{isSelf?t('friends.badgeSelf'):t('friends.badgeFriend')}</Badge>
              {!isSelf&&!isBlockedFriend?<Link to={`/friends?tab=interact&peer=${encodeURIComponent(profile.id)}`} className={buttonClassName({variant:'outline',size:'sm',className:'ml-auto'})}>{t('friends.recommendToFriend')}</Link>:null}
            </div>
            <p className="mt-1 truncate text-xs text-muted-foreground">@{profile.username}</p>
            {view?<>
            <div className="mt-3 flex items-center gap-2 text-sm"><span aria-hidden="true" className={`size-2 shrink-0 rounded-full ring-2 ring-background ${playing||view.profile.online?'bg-emerald-500':'bg-muted-foreground/50'}`}/><span>{playing?t('friends.playing'):view.profile.online?t('friends.online'):offlineStatusLabel(isSelf?undefined:view.profile.lastSeenAt,view)}</span>{isSelf&&status.config.invisible?<Badge variant="secondary">{t('friends.invisible')}</Badge>:null}</div>
            {playing?<div className="mt-3 rounded-xl border border-primary/15 bg-primary/5 p-4"><p className="break-words text-sm font-medium text-primary">{playing.title}</p><p className="mt-2 text-xs text-muted-foreground"><LiveElapsed game={playing} view={view}/></p>{isSelf?<p className="mt-2 text-xs text-muted-foreground">{!status.config.shareGame||status.config.invisible||!view.profile.game?t('friends.currentGamePrivate'):t('friends.currentGameShared')}</p>:null}</div>:isSelf?<p className="mt-2 text-xs text-muted-foreground">{t('friends.noCurrentGame')}</p>:null}
            </>:null}
          </div>
        </div>
      </Card>
    ):null}
    {account&&!blocked?<section key="library" id="friend-library" aria-labelledby="friend-library-heading" className="space-y-4">
        <div className="space-y-3 rounded-lg border border-border bg-card p-4 text-card-foreground sm:p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h2 id="friend-library-heading" className="text-lg font-semibold">{t('friends.libraryTitle')}</h2>
            {view&&view.libraryShared&&!gated?<p className="text-xs text-muted-foreground">{t('friends.lastSync',{time:syncTime(view.syncedAt,t)})}</p>:null}
          </div>
          {view&&view.libraryShared&&!gated&&view.stats?<div className="grid grid-cols-3 gap-3" aria-label={t('friends.statsAria')}>
            <div className="rounded-lg border border-border/70 bg-background/40 p-3 [.glass_&]:bg-[hsl(var(--glass-soft))]"><p className="text-xs text-muted-foreground">{t('friends.statsPublic')}</p><p className="mt-1 text-lg font-semibold tabular-nums">{view.stats.total}<span className="ml-1 text-xs font-normal text-muted-foreground">{t('friends.gamesUnit')}</span></p></div>
            <div className="rounded-lg border border-border/70 bg-background/40 p-3 [.glass_&]:bg-[hsl(var(--glass-soft))]"><p className="text-xs text-muted-foreground">{t('friends.statsCompleted')}</p><p className="mt-1 text-lg font-semibold tabular-nums">{view.stats.completed}<span className="ml-1 text-xs font-normal text-muted-foreground">{t('friends.gamesUnit')}</span></p></div>
            <div className="rounded-lg border border-border/70 bg-background/40 p-3 [.glass_&]:bg-[hsl(var(--glass-soft))]"><p className="text-xs text-muted-foreground">{t('friends.statsPlayTime')}</p><p className="mt-1 break-words text-xs font-semibold tabular-nums sm:text-sm">{formatPlayTime(view.stats.playTimeSeconds)}</p></div>
          </div>:null}
          <div className={view&&(!view.libraryShared||gated)?'hidden':'space-y-3'}>
            <Input aria-label={t('friends.librarySearch')} placeholder={t('friends.librarySearch')} maxLength={100} value={search} onChange={event=>setSearch(event.target.value)}/>
            <div className="flex flex-wrap gap-2" role="group" aria-label={t('friends.statusFilterAria')}>{[null,...GAME_STATUSES].map(item=><Button key={item??'all'} size="sm" variant={filter.status===item?'default':'outline'} aria-pressed={filter.status===item} onClick={()=>setFilter(current=>({...current,status:item,offset:0}))}>{item===null?t('friends.filterAll'):statusLabel(item)}</Button>)}</div>
          </div>
          {view&&view.libraryShared&&!gated?<p className="text-xs text-muted-foreground" role="status" aria-live="polite">{t('friends.worksCount',{label:filtered?t('friends.libraryFiltered'):t('friends.statsPublic'),count:view.total})}{loading?t('friends.libraryUpdatingSuffix'):''}</p>:null}
        </div>
        {!view?<p role="status" className="rounded-lg border border-dashed border-border p-12 text-center text-sm text-muted-foreground">{t('friends.loadingProfile')}</p>:gated?<EmptyState title={t('friends.libraryGated')} description={t('friends.libraryGatedBody')} action={<Link to="/friends?tab=settings" className={buttonClassName({variant:'default',size:'sm'})}>{t('friends.libraryGatedAction')}</Link>}/>:!view.libraryShared?<EmptyState title={isSelf?t('friends.libraryNotSharedSelf'):t('friends.libraryNotShared')} description={isSelf?t('friends.libraryNotSharedSelfBody'):t('friends.libraryNotSharedBody')}/>:<>
          {view.games.length?<div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-busy={loading}>{view.games.map(game=><LibraryCard key={game.key} game={game} onReport={isSelf?undefined:()=>setReportTarget({id:view.profile.id,username:view.profile.username,nickname:view.profile.nickname,gameKey:game.key,defaultReason:'cover'})}/>)}</div>:<EmptyState title={filtered?t('friends.filterEmptyTitle'):t('friends.libraryEmptyTitle')} description={filtered?t('friends.filterEmptyBody'):t('friends.libraryEmpty')}/>}
          {view.total>pageSize?<nav aria-label={t('friends.paginationAria')} className="flex flex-wrap items-center justify-center gap-4"><Button size="sm" variant="outline" disabled={loading||filter.offset===0} onClick={()=>setFilter(current=>({...current,offset:Math.max(0,current.offset-pageSize)}))}>{t('friends.previousPage')}</Button><span className="text-xs tabular-nums text-muted-foreground" role="status">{t('friends.pageOf',{page:Math.floor(filter.offset/pageSize)+1,total:Math.ceil(view.total/pageSize)})}</span><Button size="sm" variant="outline" disabled={loading||filter.offset+pageSize>=view.total} onClick={()=>setFilter(current=>({...current,offset:current.offset+pageSize}))}>{t('friends.nextPage')}</Button></nav>:null}
        </>}
      </section>:null}
    {account&&!blocked&&historyReady?<div id="friend-history" className="min-w-0">
      <ProfilePlayHistory key={identity} history={historyValue} error={historyError} isSelf={mine||profileAccess.self}
        games={historyLibrary.key===identity&&profileAccess.historyCovers?historyLibrary.games:[]}
        onRetry={()=>setHistoryAttempt(value=>value+1)}/>
    </div>:null}
    {overlapReady&&overlapAccess?<div id="friend-overlap" className="min-w-0">
      <SharedTastePanel key={`${identity}:${overlapAccess.syncedAt}`} target={target} initialPage={overlapAccess.initialPage}/>
    </div>:null}
    <ReportDialog open={Boolean(reportTarget)} busy={reporting} defaultReason={reportTarget?.defaultReason??'cover'} target={reportTarget?{username:reportTarget.username,nickname:reportTarget.nickname}:null} onClose={()=>setReportTarget(null)} onSubmit={submitReport}/>
  </div>;
}
