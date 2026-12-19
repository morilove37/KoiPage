import {zhCollator} from '../../lib/collator.ts';
import type {CurrentGame,Friend,HistorySession,Privacy,Snapshot,ViewSnapshot,FriendProfile,FriendProfileView,ProfileFilters,SharedLibraryGame} from './types';

/** A self-only local projection remains useful while public sharing is off. */
export function profilePlaying(view:FriendProfile|null):CurrentGame|null{
  if(!view)return null;
  if(view.self&&Object.prototype.hasOwnProperty.call(view,'selfGame'))return view.selfGame??null;
  return view.profile.online?view.profile.game:null;
}

export function normalizePrivacy(value:unknown):Privacy{
  const v=value&&typeof value==='object'?value as Record<string,unknown>:{};
  return{shareGame:v.shareGame===true,shareLibrary:v.shareLibrary===true,shareHistory:v.shareHistory===true,invisible:v.invisible===true,hiddenGameIds:Array.isArray(v.hiddenGameIds)?[...new Set(v.hiddenGameIds.filter((n):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0))]:[],receiveInteractions:v.receiveInteractions!==false};
}

export interface HistoryGroup {title:string;vndbId:string|null;bangumiId:string|null;sessions:HistorySession[]}
/** Sessions arrive newest-first; consecutive sessions of the same work form one card + timeline. */
export function groupHistory(sessions:readonly HistorySession[]):HistoryGroup[]{
  const groups:HistoryGroup[]=[];
  for(const session of sessions){
    const previous=groups[groups.length-1];
    if(previous&&previous.title===session.title&&previous.vndbId===session.vndbId&&previous.bangumiId===session.bangumiId)previous.sessions.push(session);
    else groups.push({title:session.title,vndbId:session.vndbId,bangumiId:session.bangumiId,sessions:[session]});
  }
  return groups;
}
export function mergeSnapshot(current:ViewSnapshot|null,next:Snapshot,receivedAt:number):ViewSnapshot|null{
  if(next.unchanged)return current?{...current,serverNow:next.serverNow,receivedAt,stale:false}:null;
  return{...next,receivedAt,stale:false};
}
export function elapsedSeconds(game:CurrentGame,view:Pick<ViewSnapshot,'serverNow'|'receivedAt'>,at=Date.now()):number{
  const elapsed=view.serverNow-game.startedAt+Math.max(0,at-view.receivedAt)/1000;
  return Number.isFinite(elapsed)?Math.max(0,Math.floor(elapsed)):0;
}
export function offlineStatusLabel(lastSeenAt:Friend['lastSeenAt'],view:Pick<ViewSnapshot,'serverNow'|'receivedAt'>,at=Date.now()):string{
  if(typeof lastSeenAt!=='number'||lastSeenAt<=0||lastSeenAt>view.serverNow)return '离线';
  const elapsed=view.serverNow-lastSeenAt+Math.max(0,at-view.receivedAt)/1000;
  if(!Number.isFinite(elapsed))return '离线';
  if(elapsed<60)return '离线 · 刚刚在线';
  if(elapsed<3600)return `离线 · ${Math.floor(elapsed/60)} 分钟前在线`;
  if(elapsed<86400)return `离线 · ${Math.floor(elapsed/3600)} 小时前在线`;
  return `离线 · ${Math.floor(elapsed/86400)} 天前在线`;
}
export function sortFriends(friends:readonly Friend[]):Friend[]{
  const rank=(f:Friend)=>f.online?(f.game?2:1):0;
  return [...friends].sort((a,b)=>rank(b)-rank(a)||zhCollator.compare(a.nickname,b.nickname)||a.id.localeCompare(b.id));
}
const snapshotCache=new Map<string,ViewSnapshot>();
const snapshotPreloads=new Map<string,Promise<void>>();

export function readFriendsSnapshot(accountId:string):ViewSnapshot|null{
  return snapshotCache.get(accountId)??null;
}

export function preloadFriendsSnapshot(accountId:string,load:()=>Promise<Snapshot>,isCurrent:()=>boolean):Promise<void>{
  if(snapshotCache.has(accountId)||!isCurrent())return Promise.resolve();
  const pending=snapshotPreloads.get(accountId);
  if(pending)return pending;
  const request=Promise.resolve().then(load).then(snapshot=>{
    if(snapshotPreloads.get(accountId)!==request||!isCurrent()||snapshotCache.has(accountId))return;
    if(!snapshot.unchanged&&snapshot.me.id===accountId){
      snapshotCache.set(accountId,{...snapshot,receivedAt:Date.now(),stale:false});
    }
  }).catch(()=>{}).finally(()=>{
    if(snapshotPreloads.get(accountId)===request)snapshotPreloads.delete(accountId);
  });
  snapshotPreloads.set(accountId,request);
  return request;
}

export function createSnapshotController(deps:{accountId:string;load:(revision:string|null)=>Promise<Snapshot>;onChange:(value:ViewSnapshot|null)=>void;onError:(error:unknown)=>void;now?:()=>number}){
  let view=readFriendsSnapshot(deps.accountId),epoch=0,pending:Promise<void>|undefined;
  const now=deps.now??Date.now;
  if(view)deps.onChange(view);
  function publish(){if(view)snapshotCache.set(deps.accountId,view);else snapshotCache.delete(deps.accountId);deps.onChange(view);}
  function reset(){epoch++;view=null;pending=undefined;clearSnapshotCache(deps.accountId);deps.onChange(null);}
  function dispose(){epoch++;pending=undefined;}
  function refresh():Promise<void>{
    if(pending)return pending;
    const generation=epoch;
    const request=(async()=>{
      try{
        const preload=snapshotPreloads.get(deps.accountId);
        if(!view&&preload){
          await preload;
          if(generation!==epoch)return;
          view=readFriendsSnapshot(deps.accountId);
          if(view){deps.onChange(view);return;}
        }
        const next=await deps.load(view?.revision??null);if(generation!==epoch)return;view=mergeSnapshot(view,next,now());publish();
      }
      catch(error){if(generation!==epoch)return;if(String(error).includes('FRIENDS_SESSION')){view=null;}else if(view){view={...view,stale:true};}publish();deps.onError(error);}
    })().finally(()=>{if(pending===request)pending=undefined;});
    pending=request;return request;
  }
  return{refresh,reset,dispose};
}

export function clearSnapshotCache(accountId?:string){
  if(accountId){snapshotCache.delete(accountId);snapshotPreloads.delete(accountId);}
  else{snapshotCache.clear();snapshotPreloads.clear();}
}

/**
 * Authentication failures, revoked/unavailable access and dropped network
 * reads must drop the cached library instead of presenting it as current.
 */
function dropsView(error:unknown):boolean{
  const message=String(error);
  return message.includes('FRIENDS_SESSION')||message.includes('FRIENDS_UNAVAILABLE')||message.includes('FRIENDS_NETWORK');
}

/**
 * Each page/filter request owns its result; stale requests cannot restore a
 * revoked library. Changing target/filter/page clears the previous page
 * synchronously before loading. A same-filter background poll or manual retry
 * that fails transiently keeps the last successful view marked `stale` (the
 * caller renders a stale banner with retry); identity/session/access/network
 * failures and `reset()` drop it.
 */
export function createProfileController(deps:{load:(input:ProfileFilters)=>Promise<FriendProfile>;onChange:(value:FriendProfileView|null)=>void;onError:(error:unknown)=>void;onLoading?:(loading:boolean)=>void;now?:()=>number}){
  let sequence=0,current:ViewForProfile|null=null;
  function reset(){sequence++;current=null;deps.onChange(null);deps.onLoading?.(false);}
  async function refresh(input:ProfileFilters):Promise<void>{
    const request=++sequence,identity=input.target,key=JSON.stringify(input);
    // A different target or filter/page is a different result: never leave the
    // previous page on screen while its replacement is loading.
    if(current&&(current.identity!==identity||current.key!==key)){current=null;deps.onChange(null);}
    deps.onLoading?.(true);
    try{
      const next=await deps.load(input);if(request!==sequence)return;
      const publicView=next.libraryShared?next:{...next,games:[],total:0,stats:null,syncedAt:null};
      current={identity,key,view:{...publicView,receivedAt:deps.now?.()??Date.now(),stale:false}};
      deps.onChange(current.view);
    }catch(error){
      if(request!==sequence)return;
      if(dropsView(error)){current=null;deps.onChange(null);deps.onError(error);return;}
      const previous=current&&current.identity===identity&&current.key===key?current.view:null;
      if(previous){current={identity,key,view:{...previous,stale:true}};deps.onChange(current.view);}
      else deps.onChange(null);
      deps.onError(error);
    }finally{if(request===sequence)deps.onLoading?.(false);}
  }
  return{refresh,reset};
}
interface ViewForProfile {identity:string;key:string;view:FriendProfileView}

/** A friend's cover must not make requests to arbitrary servers or open local paths. */
export function libraryCoverSource(value:unknown):string|null{
  return typeof value==='string'&&value.length<=12288&&/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)?value:null;
}

type LoadProfile=(input:ProfileFilters)=>Promise<FriendProfile>;

export function canCompareProfile(profile:FriendProfile):boolean{
  return !profile.self&&profile.libraryShared&&profile.viewerLibraryShared;
}

/** Independent of the visible library's search, filters and current page. */
async function collectSharedLibrary<Game>(target:string,load:LoadProfile,active:()=>boolean,purpose:'history'|'overlap',select:(game:SharedLibraryGame)=>Game):Promise<Game[]|null>{
  const games=new Map<string,Game>();
  let offset=0;
  let overlapSnapshot:Pick<FriendProfile,'syncedAt'|'total'|'pageSize'>|null=null;
  while(active()){
    const page=await load({target,query:'',status:null,offset});
    if(!active()||!page.libraryShared)return null;
    if(purpose==='overlap'){
      if(!canCompareProfile(page))return null;
      overlapSnapshot??={syncedAt:page.syncedAt,total:page.total,pageSize:page.pageSize};
      const expectedRows=Math.min(page.pageSize,page.total-offset);
      if(overlapSnapshot.syncedAt!==page.syncedAt||overlapSnapshot.total!==page.total||
        overlapSnapshot.pageSize!==page.pageSize||page.games.length!==expectedRows){
        throw new Error('Shared library changed during overlap calculation');
      }
    }else if(!page.self&&!page.viewerLibraryShared)return null;
    for(const game of page.games)games.set(game.key,select(game));
    if(!page.games.length||page.pageSize<=0||offset+page.pageSize>=page.total)break;
    offset+=page.pageSize;
  }
  if(!active())return null;
  if(overlapSnapshot&&games.size!==overlapSnapshot.total)throw new Error('Shared library changed during overlap calculation');
  return [...games.values()];
}

export async function loadHistoryLibrary(target:string,load:LoadProfile,active:()=>boolean=()=>true):Promise<SharedLibraryGame[]>{
  return await collectSharedLibrary(target,load,active,'history',game=>game)??[];
}

/** Collect only the fields needed for local matching, without keeping thumbnails. */
export function loadOverlapLibrary(target:string,load:LoadProfile,active:()=>boolean=()=>true){
  return collectSharedLibrary(target,load,active,'overlap',({title,vndbId,bangumiId})=>({title,vndbId,bangumiId}));
}

/** Prefer stable provider IDs over titles, which may collide or be renamed. */
export function historyCoverSource(group:HistoryGroup,games:readonly SharedLibraryGame[]):string|null{
  const match=games.find(game=>(group.vndbId!==null&&game.vndbId===group.vndbId)||(group.bangumiId!==null&&game.bangumiId===group.bangumiId))
    ??games.find(game=>game.title===group.title&&!(group.vndbId&&game.vndbId&&group.vndbId!==game.vndbId)&&!(group.bangumiId&&game.bangumiId&&group.bangumiId!==game.bangumiId));
  return libraryCoverSource(match?.coverUrl);
}
