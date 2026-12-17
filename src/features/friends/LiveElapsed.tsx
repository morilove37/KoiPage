import {useEffect,useState} from 'react';
import {useTranslate} from '@/lib/i18n';
import {startVisibilityInterval} from '@/lib/visibility-interval';
import {formatPlayTime} from '@/types/game';
import {elapsedSeconds} from './model';
import {LIVE_ELAPSED_INTERVAL_MS} from './timing';
import type {CurrentGame,ViewSnapshot} from './types';

/**
 * Leaf component for the live session duration. Only this node re-renders on
 * each timer tick; the friends list/profile page stays idle until the next
 * snapshot arrives. Mount it only while someone is actually playing.
 */
export function LiveElapsed({game,view,className}:{game:CurrentGame;view:Pick<ViewSnapshot,'serverNow'|'receivedAt'>;className?:string}){
  const t=useTranslate();
  const [now,setNow]=useState(()=>Date.now());
  useEffect(()=>startVisibilityInterval(LIVE_ELAPSED_INTERVAL_MS,()=>setNow(Date.now()),{immediate:false}),[]);
  // A fresh snapshot gives a newer observation time; never let an older tick
  // state count backwards until the next tick catches up.
  const at=Math.max(now,view.receivedAt);
  return <span className={className}>{t('friends.playedThisSession',{time:formatPlayTime(elapsedSeconds(game,view,at))})}</span>;
}
