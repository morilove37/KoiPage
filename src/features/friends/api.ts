import {requestEmailProof} from './email-verification';
import {invoke} from '@/lib/logging';
import {initDatabase} from '@/lib/db';
import type {FriendsStatus,Privacy,Snapshot,HideableGame,FriendProfile,ProfileFilters,UserSearchResult,FriendRelation,FriendHistory,HistorySession,CoverStatus,SharedLibraryGame,TitleState,TitleBadgeState,TitleClaimResult,FriendTitle,InteractionKind,InteractionFilter,InteractionInbox,ShareableGame} from './types';
import {validPhraseCode} from './phrases';
import {parseInteractionInbox,parseShareable,interactionError} from './interaction-model';
import type {RegistrationConsentValue} from '@/features/legal/consent';
import type {MailFilter,Mailbox} from './types';
import {parseMailbox} from './mailbox-model';
async function call<T>(command:string,args?:Record<string,unknown>):Promise<T>{await initDatabase();return invoke<T>(command,args);}
function isRecord(value:unknown):value is Record<string,unknown>{return Boolean(value)&&typeof value==='object'&&!Array.isArray(value);}
function text(value:unknown):string|null{return typeof value==='string'&&value?value:null;}
function number(value:unknown):number|null{return typeof value==='number'&&Number.isFinite(value)?value:null;}
/** SQL may hand Rust an ISO string or an epoch number; never render an unparseable instant. */
function instant(value:unknown):string{return typeof value==='number'&&Number.isFinite(value)?new Date(value>1e12?value:value*1000).toISOString():typeof value==='string'&&value?value:'';}
function relation(value:unknown):FriendRelation{return value==='friend'||value==='incoming'||value==='outgoing'?value:'none';}
function userResult(value:unknown):UserSearchResult|null{
  if(!isRecord(value)||typeof value.id!=='string'||typeof value.username!=='string')return null;
  return{id:value.id,username:value.username,nickname:text(value.nickname)??value.username,avatar:number(value.avatar)??0,friendCode:text(value.friendCode)??'',relation:relation(value.relation)};
}
function historySession(value:unknown):HistorySession|null{
  if(!isRecord(value))return null;
  const key=text(value.key),title=text(value.title);
  if(!key||!title)return null;
  return{key,title,vndbId:text(value.vndbId),bangumiId:text(value.bangumiId),startedAt:instant(value.startedAt),endedAt:instant(value.endedAt)||null,durationSeconds:Math.max(0,Math.floor(number(value.durationSeconds)??0))};
}
function coverStatus(value:unknown):CoverStatus|null{
  if(!isRecord(value)||typeof value.gameId!=='number'||!Number.isFinite(value.gameId))return null;
  const raw=value.reviewStatus;
  const reviewStatus:CoverStatus['reviewStatus']=raw==='disabled'||raw==='pending'||raw==='approved'||raw==='rejected'||raw==='notSubmitted'||raw==='unavailable'?raw:'offline';
  return{gameId:value.gameId,title:text(value.title)??`作品 ${value.gameId}`,nsfw:value.nsfw===true,customCover:value.customCover===true,verified:reviewStatus==='approved'&&value.verified===true,reviewStatus};
}
export function titleState(value:unknown):TitleState|null{
  if(!isRecord(value))return null;
  const worn=value.worn==='contributor'?'contributor':'none';
  const badges=Array.isArray(value.badges)?value.badges.flatMap((row):TitleBadgeState[]=>{
    if(!isRecord(row))return[];
    const id: FriendTitle|null=row.id==='admin'?'admin':row.id==='contributor'?'contributor':null;
    if(!id)return[];
    return[{id,kind:id==='admin'?'admin':'badge',unlocked:row.unlocked===true,visible:row.visible===true}];
  }):[];
  // 旧版服务端没有头衔接口；只要结构不对就当作「不支持」，界面据此提示。
  if(badges.length===0)return null;
  return{supported:true,worn,badges};
}
export function titleClaim(value:unknown):TitleClaimResult{
  const record=isRecord(value)?value:{};
  return{state:titleState(record.state),duplicate:record.duplicate===true,alreadyOwned:record.alreadyOwned===true};
}
export async function friendsTitleState():Promise<TitleState|null>{
  const value=await call<unknown>('friends_title_state');
  return titleState(value);
}
export async function friendsTitleClaim(code:string):Promise<TitleClaimResult>{
  return titleClaim(await call<unknown>('friends_title_claim',{code}));
}
export async function friendsTitleSave(input:{showAdmin?:boolean;worn?:'none'|'contributor'}):Promise<TitleState|null>{
  return titleState(await call<unknown>('friends_title_save',{input}));
}
export const friendsStatus=()=>call<FriendsStatus>('friends_status');
export async function friendsMailbox(action:'list'|'read'|'read_all'='list',id:string|null=null,offset=0,filter:MailFilter='all'):Promise<Mailbox>{
  return parseMailbox(await call<unknown>('friends_mailbox',{action,id,offset,filter}));
}
export const friendsLibraryGames=()=>call<HideableGame[]>('friends_library_games');
export const friendsProfile=({target,query,status,offset}:ProfileFilters)=>call<FriendProfile>('friends_profile',{target,query,status,offset});
export const friendsHistoryCovers=(target:string)=>call<SharedLibraryGame[]>('friends_history_covers',{target});
export const friendsSyncLibrary=()=>call<FriendsStatus>('friends_sync_library');
export const authenticateFriends=(input:{mode:'login'|'register'|'reset';username:string;password:string;nickname?:string;resetCode?:string;email?:string;emailCode?:string;resetMethod?:'admin'|'email';consent?:RegistrationConsentValue})=>call<FriendsStatus>('friends_authenticate',{input});
export async function sendFriendsEmailCode(input:{purpose:'register'|'bind'|'change'|'reset'|'password'|'delete';email?:string;identifier?:string;username?:string}){
  const send=(turnstileToken?:string)=>call<{verificationRequired?:boolean;ok?:boolean}>('friends_send_email_code',{...input,turnstileToken});
  let result=await send();
  if(result.verificationRequired)result=await send(await requestEmailProof(input.purpose));
  if(!result.ok)throw new Error('FRIENDS_PROTOCOL');
}
export const bindFriendsEmail=(input:{email:string;code:string;currentPassword?:string})=>call<FriendsStatus>('friends_bind_email',input);
export const logoutFriends=()=>call<FriendsStatus>('friends_logout');
export const friendsSnapshot=(revision:string|null)=>call<Snapshot>('friends_snapshot',{revision});
export const friendsAction=(action:string,target:string|null=null,value:Record<string,unknown>={})=>call<FriendsStatus>('friends_action',{action,target,value});
export const savePrivacy=(input:Privacy)=>call<FriendsStatus>('friends_preferences',{input});
export const changeFriendsPassword=(password:string,emailCode?:string)=>call<void>('friends_change_password',{password,emailCode});

/** Username / friend-code lookup. Never add a friend straight from a returned row. */
export async function friendsSearchUsers(query:string):Promise<UserSearchResult[]>{
  const value=await call<unknown>('friends_search_users',{query});
  const list=Array.isArray(value)?value:isRecord(value)&&Array.isArray(value.results)?value.results:[];
  return list.map(userResult).filter((user):user is UserSearchResult=>user!==null);
}
export async function friendsRequestUser(target:string):Promise<{status:string}>{
  const value=await call<unknown>('friends_request_user',{target});
  return{status:isRecord(value)&&typeof value.status==='string'?value.status:'pending'};
}
export type ReportReason='cover'|'content'|'other';
export async function friendsReport(input:{target:string;gameKey?:string|null;reason:ReportReason;detail?:string|null;interactionId?:string|null}):Promise<{duplicate:boolean}>{
  const value=await call<unknown>('friends_report',{target:input.target,gameKey:input.gameKey??null,reason:input.reason,detail:input.detail??null,interactionId:input.interactionId??null});
  return{duplicate:isRecord(value)&&value.duplicate===true};
}
export async function friendsHistory({target,days=7}:{target:string;days?:number}):Promise<FriendHistory>{
  const value=await call<unknown>('friends_history',{target,days});
  const record=isRecord(value)?value:{};
  const sessions=Array.isArray(record.sessions)?record.sessions:[];
  return{enabled:record.enabled===true,sessions:sessions.map(historySession).filter((session):session is HistorySession=>session!==null)};
}
export async function friendsDeleteAccount(expectedAccount?:string,emailCode?:string):Promise<void>{
  const value=await call<unknown>('friends_delete_account',{expectedAccount:expectedAccount??null,emailCode});
  if(!isRecord(value)||value.ok!==true||value.authDeleted!==true)throw Error('账号注销尚未确认完成，请保留登录状态并重试。');
}
export async function friendsResumeDeletion(password:string,expectedAccount:string):Promise<void>{
  const value=await call<unknown>('friends_resume_deletion',{password,expectedAccount});
  if(!isRecord(value)||value.ok!==true||value.authDeleted!==true)throw Error('账号注销尚未确认完成，请保留登录状态并重试。');
}
export type FeedbackCategory='bug'|'idea'|'other';
export interface FeedbackInput{category:FeedbackCategory;detail:string;includeLogs:boolean;locale?:string|null}
export interface FeedbackResult{duplicate:boolean;id:string|null}
/**
 * 提交「设置 → 反馈」。服务端按会话身份记录提交者，客户端不上报账号信息。
 * 重复提交时服务端返回 `{ok:true,duplicate:true}`，不当作失败。
 */
export async function friendsSubmitFeedback(input:FeedbackInput):Promise<FeedbackResult>{
  const value=await call<unknown>('friends_submit_feedback',{category:input.category,detail:input.detail,includeLogs:input.includeLogs,locale:input.locale??null});
  const record=isRecord(value)?value:{};
  return{duplicate:record.duplicate===true,id:text(record.id)};
}
export async function friendsCoverStatus():Promise<CoverStatus[]>{
  const value=await call<unknown>('friends_cover_status');
  const list=Array.isArray(value)?value:isRecord(value)&&Array.isArray(value.games)?value.games:[];
  return list.map(coverStatus).filter((status):status is CoverStatus=>status!==null);
}
export async function friendsVerifyCover(input:{gameId:number;verified:boolean}):Promise<void>{
  await call<unknown>('friends_verify_cover',{gameId:input.gameId,verified:input.verified});
}

// ── 好友互推与固定短句（零自由文本）────────────────────────────────────────────
export async function friendsShareableGames():Promise<ShareableGame[]>{
  try{return parseShareable(await call<unknown>('friends_shareable_games'));}catch(cause){throw interactionError(cause);}
}
export async function friendsInteractSend(input:{target:string;kind:InteractionKind;phraseCode?:string|null;gameId?:number|null}):Promise<{id:string|null;createdAt:string|null}>{
  if(input.kind==='phrase'&&!validPhraseCode('phrase',input.phraseCode))throw Error('不支持的互动内容');
  if(input.kind==='game_share'&&!validPhraseCode('game_share',input.phraseCode??null))throw Error('不支持的互动内容');
  if(input.kind==='game_share'&&!(typeof input.gameId==='number'&&Number.isSafeInteger(input.gameId)&&input.gameId>0))throw Error('请选择要分享的游戏');
  try{
    const value=await call<unknown>('friends_interact_send',{target:input.target,kind:input.kind,phraseCode:input.kind==='phrase'?input.phraseCode??null:input.phraseCode??null,gameId:input.kind==='game_share'?input.gameId:null});
    const record=isRecord(value)?value:{};
    return{id:text(record.id),createdAt:text(record.createdAt)};
  }catch(cause){throw interactionError(cause);}
}
export async function friendsInteract(action:'list'|'read'|'read_friend'|'read_all'='list',id:string|null=null,friend:string|null=null,filter:InteractionFilter='all',offset=0):Promise<InteractionInbox>{
  try{
    const value=await call<unknown>('friends_interact',{action,id:action==='read'?id:null,friend:action==='read'||action==='read_friend'?friend:null,filter,offset});
    return parseInteractionInbox(value);
  }catch(cause){throw interactionError(cause);}
}