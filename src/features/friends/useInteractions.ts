import {useEffect,useRef,useState} from 'react';
import {friendsInteract} from './api';
import {
  clearInteractionCache,createInteractionController,emptyInteractionState,effectiveUnread,getCachedInteractions,
} from './interaction-model';
import {startFriendsPolling} from './polling';
import {useFriendsAttention} from './attention';
import {useFriendsStore} from './store';
import type {InteractionState} from './interaction-model';
import type {InteractionFilter} from './types';

/**
 * 互动收件箱 Hook（参考 useMailbox）。
 *
 * - 按账号 ID 缓存，切换/登出时清空上一个账号的缓存，避免串号；
 * - 轮询走 startFriendsPolling（前台、空闲退避），卡片在挂载期间拥有未读角标；
 * - 关闭「接收好友推游与短句提醒」后仍可手动刷新查看历史，
 *   但对外暴露的 unread（顶部角标）恒为 0，实现静默防打扰。
 */
export function useInteractions(accountId:string|undefined){
  const receiveInteractions=useFriendsStore(state=>state.status?.config.receiveInteractions!==false);
  const receiveRef=useRef(receiveInteractions);
  receiveRef.current=receiveInteractions;
  const [owned,setOwned]=useState<{owner:string|undefined;state:InteractionState}>(()=>({
    owner:accountId,
    state:accountId?getCachedInteractions(accountId):emptyInteractionState(),
  }));
  const controller=useRef<ReturnType<typeof createInteractionController>|null>(null);
  const previousAccount=useRef(accountId);
  useEffect(()=>{
    if(previousAccount.current&&previousAccount.current!==accountId)clearInteractionCache(previousAccount.current);
    previousAccount.current=accountId;
    setOwned({owner:accountId,state:accountId?getCachedInteractions(accountId):emptyInteractionState()});
    if(!accountId)return;
    const next=createInteractionController({
      accountId,
      load:input=>friendsInteract(input.action,input.id,input.friend,input.filter,input.offset),
      onChange:state=>setOwned(current=>current.owner===accountId?{owner:accountId,state}:current),
      onInbox:inbox=>{
        const attention=useFriendsAttention.getState();
        attention.ensureAccount(accountId);
        attention.setInteractionUnread(accountId,effectiveUnread(inbox,receiveRef.current));
      },
    });
    controller.current=next;
    void next.refresh();
    const stop=startFriendsPolling(()=>next.refresh().then(()=>{}),60_000);
    return()=>{
      next.destroy();
      stop();
      if(controller.current===next)controller.current=null;
    };
  },[accountId]);
  // While the interactions panel is open it owns the unread count; the shell's
  // lightweight poller skips interactions in the meantime.
  useEffect(()=>{
    if(!accountId)return;
    const attention=useFriendsAttention.getState();
    attention.ensureAccount(accountId);
    attention.setInteractionsActive(accountId,true);
    return()=>{useFriendsAttention.getState().setInteractionsActive(accountId,false);};
  },[accountId]);
  const state=owned.owner===accountId?owned.state:emptyInteractionState();
  const unread=effectiveUnread(state.inbox,receiveInteractions);
  useEffect(()=>{
    if(!accountId)return;
    useFriendsAttention.getState().setInteractionUnread(accountId,unread);
  },[accountId,unread]);
  return{
    ...state,
    accountId,
    unread,
    receiveInteractions,
    refresh:()=>controller.current?.refresh(),
    navigate:(offset:number,filter:InteractionFilter)=>controller.current?.navigate(offset,filter),
    read:(id:string)=>controller.current?.read(id),
    readFriend:(friend:string)=>controller.current?.readFriend(friend),
    readAll:()=>controller.current?.readAll(),
  };
}
