export interface Account { id:string; username:string; nickname:string; avatar:number; friendCode:string; titles?:FriendTitle[]; emailBound?:boolean; emailMasked?:string|null }
/** 昵称旁可佩戴的头衔；顺序固定为管理员在前、普通徽章在后。 */
export type FriendTitle='admin'|'contributor';
/** 头衔资格与显示状态；`worn` 是普通徽章位当前佩戴项，`none` 表示留空。 */
export interface TitleBadgeState {id:FriendTitle;kind:'admin'|'badge';unlocked:boolean;visible:boolean}
export interface TitleState {supported:true;worn:'none'|'contributor';badges:TitleBadgeState[]}
/** 兑换结果：`duplicate` 表示重复提交同一枚码，`alreadyOwned` 表示已有头衔未消耗新码。 */
export interface TitleClaimResult {state:TitleState|null;duplicate:boolean;alreadyOwned:boolean}
export type MailKind='announcement'|'library'|'report';
export type MailFilter='all'|'unread'|MailKind;
export interface MailMessage {id:string;kind:MailKind;title:string;body:string;createdAt:string;readAt:string|null}
export interface Mailbox {items:MailMessage[];unread:number;total:number;hasMore:boolean}
import type {GameStatus} from '@/types/game';
export interface FriendsConfig {serverUrl:string;publicKey:string;enabled:boolean;shareGame:boolean;shareLibrary:boolean;shareHistory:boolean;invisible:boolean;hiddenGameIds:number[];receiveInteractions:boolean}
export interface FriendsStatus {config:FriendsConfig;account:Account|null;connected:boolean;lastError:string|null;generation:number;librarySyncedAt?:number|null;libraryError?:string|null;historySyncedAt?:string|null;historyError?:string|null;libraryPending?:boolean;historyPending?:boolean;deletionPending?:boolean}
export interface HideableGame{id:number;title:string;originalTitle:string|null}
export interface CurrentGame {title:string;vndbId:string|null;bangumiId:string|null;startedAt:number}
export interface Friend extends Account {online:boolean;game:CurrentGame|null;lastSeenAt?:number}
export interface FriendRequest {id:string;user:Account}
export interface FullSnapshot {unchanged:false;revision:string;serverNow:number;me:Account;friends:Friend[];incoming:FriendRequest[];outgoing:FriendRequest[];blocked:Account[]}
export type Snapshot=FullSnapshot|{unchanged:true;revision:string;serverNow:number};
export interface ViewSnapshot extends FullSnapshot {receivedAt:number;stale:boolean}
export interface Privacy {shareGame:boolean;shareLibrary:boolean;shareHistory:boolean;invisible:boolean;hiddenGameIds:number[];receiveInteractions:boolean}
export type InteractionKind='phrase'|'game_share';
export type InteractionFilter='all'|'unread'|'received'|'sent';
export type ShareableBlockReason='custom_game'|'custom_cover'|'hidden';
export interface ShareableGame {id:number;title:string;originalTitle:string|null;developer:string|null;status:GameStatus;rating:number|null;vndbId:string|null;bangumiId:string|null;coverPath:string|null;shareable:boolean;blockReason:ShareableBlockReason|null}
export interface InteractionGame {key:string;title:string;originalTitle:string|null;developer:string|null;status:GameStatus;rating:number|null;vndbId:string|null;bangumiId:string|null;coverUrl:string|null}
export interface FriendInteraction {id:string;direction:'received'|'sent';sender:Account;recipient:Account;kind:InteractionKind;phraseCode:string|null;game:InteractionGame|null;createdAt:string;readAt:string|null}
export interface InteractionInbox {items:FriendInteraction[];unread:number;unreadByFriend:Record<string,number>;total:number;hasMore:boolean}
export interface SharedLibraryGame {key:string;title:string;originalTitle:string|null;developer:string|null;status:GameStatus;rating:number|null;playTimeSeconds:number;vndbId:string|null;bangumiId:string|null;coverUrl:string|null}
export interface FriendProfile {profile:Friend;selfGame?:CurrentGame|null;serverNow:number;libraryShared:boolean;viewerLibraryShared:boolean;self:boolean;syncedAt:number|null;total:number;games:SharedLibraryGame[];pageSize:number;stats:{total:number;completed:number;playTimeSeconds:number}|null}
export interface FriendProfileView extends FriendProfile {receivedAt:number;/** True while showing the last successful response after a failed reload. */stale:boolean}
export interface ProfileFilters {target:string;query:string;status:GameStatus|null;offset:number}
export type FriendRelation='friend'|'incoming'|'outgoing'|'none'
export interface UserSearchResult {id:string;username:string;nickname:string;avatar:number;friendCode:string;relation:FriendRelation}
export interface HistorySession {key:string;title:string;vndbId:string|null;bangumiId:string|null;startedAt:string;endedAt:string|null;durationSeconds:number}
export interface FriendHistory {enabled:boolean;sessions:HistorySession[]}
export interface CoverStatus {gameId:number;title:string;nsfw:boolean;customCover:boolean;verified:boolean;reviewStatus:'disabled'|'offline'|'unavailable'|'notSubmitted'|'pending'|'approved'|'rejected'}
