import {invoke} from '@tauri-apps/api/core';
import {observeFriendsActivity} from './polling';
import {useEffect} from 'react';
import {listen} from '@tauri-apps/api/event';
import {friendsSnapshot,friendsStatus} from './api';
import {preloadFriendsSnapshot} from './model';
import {useFriendsStore} from './store';
import {useFriendsAttentionPolling} from './useFriendsAttention';
import type {FriendsStatus} from './types';
/** Native background runtime owns publication, even while the WebView is hidden. */
export function FriendsRuntime(){
  // Sidebar unread summary for mail and friend interactions; lives with the
  // resident friends runtime so the shell's entry chunk stays lightweight.
  useFriendsAttentionPolling();
  useEffect(()=>{
  const stopActivity=observeFriendsActivity(idle=>{void invoke('friends_activity',{idle}).catch(()=>{});});
  let alive=true;let remove:(()=>void)|undefined;let warmTimer:number|undefined;
  void listen<FriendsStatus>('friends-status-changed',({payload})=>{if(alive){const state=useFriendsStore.getState();state.apply(payload,state.epoch,true);}}).then(unlisten=>{if(alive)remove=unlisten;else unlisten();}).catch(()=>{});
  const state=useFriendsStore.getState(),epoch=state.epoch;
  void friendsStatus().then(value=>{
    if(!alive)return;
    state.apply(value,epoch);
    const accountId=value.account?.id;
    if(!accountId||!value.config.enabled)return;
    const isCurrent=()=>{
      const current=useFriendsStore.getState();
      return alive&&current.epoch===epoch&&current.status?.account?.id===accountId&&current.status.config.enabled;
    };
    warmTimer=window.setTimeout(()=>{
      if(!document.hidden)void preloadFriendsSnapshot(accountId,()=>friendsSnapshot(null),isCurrent);
    },850);
  }).catch(()=>{});
  return()=>{alive=false;window.clearTimeout(warmTimer);stopActivity();remove?.();};
},[]);return null;}
