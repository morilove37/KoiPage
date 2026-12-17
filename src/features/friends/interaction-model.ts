/**
 * 好友互推与固定短句的纯模型层：解析、可分享判定、收件箱控制器。
 *
 * 不依赖 Tauri / React，方便 `node --test` 直接覆盖（见 tests/friends-interact-model.test.mjs）。
 */
import {validPhraseCode} from './phrases.ts';
import type {Account,InteractionKind,InteractionFilter,FriendInteraction,InteractionInbox,ShareableGame,ShareableBlockReason} from './types';

type Rec=Record<string,unknown>;
const isRecord=(value:unknown):value is Rec=>Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
const text=(value:unknown):string|null=>typeof value==='string'&&value?value:null;
const number=(value:unknown):number|null=>typeof value==='number'&&Number.isFinite(value)?value:null;

export const VNDB_ID_PATTERN=/^v[0-9]{1,12}$/;
export const BANGUMI_ID_PATTERN=/^[0-9]{1,12}$/;

/** 合法公开库 ID：vndb 形如 `v123`，bangumi 为纯数字；其它一律视为无效。 */
export function validVndbId(value:string|null|undefined):boolean{return typeof value==='string'&&VNDB_ID_PATTERN.test(value);}
export function validBangumiId(value:string|null|undefined):boolean{return typeof value==='string'&&BANGUMI_ID_PATTERN.test(value);}

export interface ShareCandidate {
  vndbId?:string|null;
  bangumiId?:string|null;
  twodfanId?:string|null;
  /** `settings` 表 `game_cover:<id>` 的 `customPath`。 */
  customCoverPath?:string|null;
  hidden?:boolean;
}

/**
 * 方案 B：必须至少有一个合法公开库 ID；凡设置了自定义封面（`customPath` 非空）整部禁止分享；
 * 隐私设置中隐藏的作品也不可选。与 `src-tauri/src/friends/library.rs::share_block_reason` 判定顺序一致：
 * 自定义封面优先于自定义游戏优先于已隐藏。
 */
export function shareBlockReason(input:ShareCandidate):ShareableBlockReason|null{
  if(typeof input.customCoverPath==='string'&&input.customCoverPath.trim().length>0)return 'custom_cover';
  if(!validVndbId(input.vndbId)&&!validBangumiId(input.bangumiId))return 'custom_game';
  if(input.hidden===true)return 'hidden';
  return null;
}

/** 把 Rust `friends_shareable_games` 的返回归一化，并做一次本地二次兜底（不信任任何单一层）。 */
export function parseShareable(value:unknown):ShareableGame[]{
  if(!Array.isArray(value))throw Error('无法读取可分享游戏列表。');
  return value.flatMap((row):ShareableGame[]=>{
    if(!isRecord(row)||typeof row.id!=='number'||!Number.isFinite(row.id)||typeof row.title!=='string')return[];
    const reason:ShareableBlockReason|null=row.blockReason==='custom_game'||row.blockReason==='custom_cover'||row.blockReason==='hidden'?row.blockReason:null;
    const vndbId=text(row.vndbId),bangumiId=text(row.bangumiId);
    // Rust 已经给出 reason 时以它为准；没有 reason 但仍不满足公开 ID 的，兜底为 custom_game。
    const local:ShareableBlockReason|null=!validVndbId(vndbId)&&!validBangumiId(bangumiId)?'custom_game':null;
    const blockReason:ShareableBlockReason|null=reason??local;
    const shareable=row.shareable===true&&blockReason===null;
    return[{id:row.id,title:row.title,originalTitle:text(row.originalTitle),developer:text(row.developer),status:(typeof row.status==='string'?row.status:'unplayed') as ShareableGame['status'],rating:number(row.rating),vndbId,bangumiId,coverPath:text(row.coverPath),shareable,blockReason}];
  });
}

function interactionAccount(value:unknown):Account|null{
  if(!isRecord(value)||typeof value.id!=='string'||!value.id||typeof value.username!=='string'||!value.username)return null;
  return{id:value.id,username:value.username,nickname:text(value.nickname)??value.username,avatar:number(value.avatar)??0,friendCode:text(value.friendCode)??'',titles:Array.isArray(value.titles)?value.titles as Account['titles']:[]};
}
type InteractionGameStatus='unplayed'|'wishlist'|'playing'|'completed'|'on_hold'|'dropped';
const GAME_STATUSES:readonly string[]=['unplayed','wishlist','playing','completed','on_hold','dropped'];
function interactionGame(value:unknown){
  if(!isRecord(value))return null;
  const key=text(value.key),title=text(value.title);
  if(!key||!title)return null;
  const status:InteractionGameStatus=GAME_STATUSES.includes(String(value.status))?value.status as InteractionGameStatus:'unplayed';
  return{key,title,originalTitle:text(value.originalTitle),developer:text(value.developer),status,rating:number(value.rating),vndbId:text(value.vndbId),bangumiId:text(value.bangumiId),coverUrl:text(value.coverUrl)};
}

/**
 * 严格解析服务端返回的互动收件箱：任何一条记录不合规（例如伪造的 `phraseCode`、
 * `game_share` 缺少作品）都整体拒绝，避免把脏数据渲染成可信内容。
 */
export function parseInteractionInbox(value:unknown):InteractionInbox{
  if(!isRecord(value)||!Array.isArray(value.items))throw Error('互动服务返回了无效数据，请稍后刷新。');
  const count=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
  const unread=value.unread,total=value.total;
  if(typeof unread!=='number'||!count(unread)||typeof total!=='number'||!count(total)||typeof value.hasMore!=='boolean')throw Error('互动服务返回了无效数据，请稍后刷新。');
  const items:FriendInteraction[]=[];
  for(const raw of value.items){
    if(!isRecord(raw)||typeof raw.id!=='string'||!raw.id)throw Error('互动内容暂时无法读取，请稍后刷新。');
    const direction=raw.direction==='sent'?'sent':raw.direction==='received'?'received':null;
    const sender=interactionAccount(raw.sender),recipient=interactionAccount(raw.recipient);
    const kind:InteractionKind|null=raw.kind==='phrase'?'phrase':raw.kind==='game_share'?'game_share':null;
    if(!direction||!sender||!recipient||!kind)throw Error('互动内容暂时无法读取，请稍后刷新。');
    const phraseCode=typeof raw.phraseCode==='string'?raw.phraseCode:null;
    if(!validPhraseCode(kind,phraseCode))throw Error('互动内容暂时无法读取，请稍后刷新。');
    const game=kind==='game_share'?interactionGame(raw.game):null;
    if(kind==='game_share'&&!game)throw Error('互动内容暂时无法读取，请稍后刷新。');
    const createdAt=typeof raw.createdAt==='string'&&Number.isFinite(Date.parse(raw.createdAt))?raw.createdAt:null;
    if(!createdAt)throw Error('互动内容暂时无法读取，请稍后刷新。');
    const readAt=raw.readAt===null||raw.readAt===undefined?null:typeof raw.readAt==='string'&&Number.isFinite(Date.parse(raw.readAt))?raw.readAt:undefined;
    if(readAt===undefined)throw Error('互动内容暂时无法读取，请稍后刷新。');
    items.push({id:raw.id,direction,sender,recipient,kind,phraseCode,game,createdAt,readAt});
  }
  const unreadByFriend:Record<string,number>={};
  if(isRecord(value.unreadByFriend))for(const [key,amount] of Object.entries(value.unreadByFriend))if(typeof amount==='number'&&Number.isSafeInteger(amount)&&amount>0)unreadByFriend[key]=amount;
  return{items,unread,total,hasMore:value.hasMore,unreadByFriend};
}

/** 旧版服务端未部署新 RPC 时给出可读提示；其余错误原样返回。 */
export function interactionError(cause:unknown):Error{
  const message=cause instanceof Error?cause.message:String(cause);
  if(/FRIENDS_UNAVAILABLE/.test(message)&&/interact|RPC|not found|404|does not exist/i.test(message)&&!/好友|账号|不可用/.test(message))return Error('当前好友服务版本尚不支持互推与短句互动，请更新服务端后再试。');
  return cause instanceof Error?cause:Error(message);
}

/**
 * 静默防打扰：关闭「接收好友推游与短句提醒」后，顶部未读角标一律显示 0，
 * 但仍允许手动刷新查看既有历史（列表照常返回）。
 */
export function effectiveUnread(inbox:Pick<InteractionInbox,'unread'>|null|undefined,receiveInteractions:boolean|undefined):number{
  if(receiveInteractions===false)return 0;
  const value=inbox?.unread??0;
  return Number.isSafeInteger(value)&&value>0?value:0;
}

/** 单好友未读数：静默时同样归零。 */
export function unreadForFriend(inbox:Pick<InteractionInbox,'unreadByFriend'>|null|undefined,friendId:string|null|undefined,receiveInteractions:boolean|undefined):number{
  if(receiveInteractions===false||!inbox||!friendId)return 0;
  const value=inbox.unreadByFriend[friendId]??0;
  return Number.isSafeInteger(value)&&value>0?value:0;
}

/** 按 vndbId / bangumiId 在本地游戏库中匹配作品；公开 ID 优先于标题。 */
export function matchLocalGame(game:Pick<NonNullable<FriendInteraction['game']>,'vndbId'|'bangumiId'>,games:readonly {id:number;vndbId?:string|null;bangumiId?:string|null}[]):{id:number}|null{
  const vndb=validVndbId(game.vndbId)?game.vndbId:null;
  const bangumi=validBangumiId(game.bangumiId)?game.bangumiId:null;
  if(vndb){const hit=games.find(row=>row.vndbId===vndb);if(hit)return hit;}
  if(bangumi){const hit=games.find(row=>row.bangumiId===bangumi);if(hit)return hit;}
  return null;
}

/** 判断一条互动是否为收到的求推荐（`ask_*`）。 */
export function isAskForRecommendation(item:Pick<FriendInteraction,'direction'|'kind'|'phraseCode'>):boolean{
  return item.direction==='received'&&item.kind==='phrase'&&typeof item.phraseCode==='string'&&item.phraseCode.startsWith('ask_');
}

export const INTERACT_PAGE_SIZE=30;

export interface InteractionState {inbox:InteractionInbox|null;loading:boolean;error:string;offset:number;filter:InteractionFilter}
export const emptyInteractionState=():InteractionState=>({inbox:null,loading:false,error:'',offset:0,filter:'all'});

const interactionCache=new Map<string,InteractionState>();
export function clearInteractionCache(accountId?:string){if(accountId)interactionCache.delete(accountId);else interactionCache.clear();}
export function getCachedInteractions(accountId:string):InteractionState{return interactionCache.get(accountId)??emptyInteractionState();}
export function setCachedInteractions(accountId:string,state:InteractionState){interactionCache.set(accountId,{...state,loading:false});}

export interface InteractionLoadInput {action:'list'|'read'|'read_friend'|'read_all';id:string|null;friend:string|null;offset:number;filter:InteractionFilter}
export interface InteractionControllerOptions {
  accountId:string;
  load:(input:InteractionLoadInput)=>Promise<InteractionInbox>;
  onChange:(state:InteractionState)=>void;
  /** 每次服务端确认后回调，供未读角标同步。 */
  onInbox?:(inbox:InteractionInbox)=>void;
}

/**
 * 收件箱控制器：
 * - 同一时刻只允许一个请求在飞，轮询不会把刚发出的已读回执覆盖回未读；
 * - 每次请求带递增序号，晚到的旧响应（乱序）直接丢弃，不会覆盖新筛选/新分页；
 * - 读取失败保留旧列表并给出错误文案，不误判为空态；
 * - `FRIENDS_SESSION` 过期时清空该账号缓存。
 */
export function createInteractionController({accountId,load,onChange,onInbox}:InteractionControllerOptions){
  let state=getCachedInteractions(accountId),alive=true,sequence=0;
  if(interactionCache.has(accountId))onChange(state);
  const publish=(patch:Partial<InteractionState>)=>{state={...state,...patch};interactionCache.set(accountId,{...state,loading:false});if(alive)onChange(state);};
  async function run(action:InteractionLoadInput['action'],id:string|null=null,friend:string|null=null,offset=state.offset,filter=state.filter):Promise<boolean>{
    if(!alive||state.loading)return false;
    const ticket=++sequence;
    publish({loading:true,error:'',offset,filter,...(offset!==state.offset||filter!==state.filter?{inbox:null}:{})});
    try{
      const inbox=await load({action,id,friend,offset,filter});
      if(!alive||ticket!==sequence)return false;
      if(offset>0&&inbox.items.length===0&&inbox.total<=offset){
        publish({loading:false});return run('list',null,null,Math.max(0,Math.floor((inbox.total-1)/INTERACT_PAGE_SIZE)*INTERACT_PAGE_SIZE),filter);
      }
      publish({inbox,loading:false});onInbox?.(inbox);return true;
    }catch(error){
      if(!alive||ticket!==sequence)return false;
      if(String(error).includes('FRIENDS_SESSION')){clearInteractionCache(accountId);state=emptyInteractionState();onChange(state);}
      else publish({loading:false,error:error instanceof Error?error.message:String(error)});
      return false;
    }
  }
  return {
    refresh:()=>run('list'),
    navigate:(offset:number,filter:InteractionFilter)=>run('list',null,null,offset,filter),
    read:(id:string)=>run('read',id),
    readFriend:(friend:string)=>run('read_friend',null,friend),
    readAll:()=>run('read_all'),
    destroy:()=>{alive=false;},
  };
}
