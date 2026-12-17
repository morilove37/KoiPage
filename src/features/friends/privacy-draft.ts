/** Delay before an optimistic hidden-game selection is sent to the backend. */
export const HIDDEN_GAMES_SAVE_DELAY_MS = 500;

/** Pure optimistic checkbox update: never mutates the previous list. */
export function toggleHiddenGame(current:readonly number[],id:number,hidden:boolean):number[]{
  if(hidden)return current.includes(id)?[...current]:[...current,id];
  return current.filter(value=>value!==id);
}

/** Whether two hidden-game selections are the same set (order-insensitive). */
export function sameHiddenGames(a:readonly number[],b:readonly number[]):boolean{
  if(a.length!==b.length)return false;
  const ids=new Set(a);
  return b.every(id=>ids.has(id));
}

export interface DebounceTimers {
  setTimeout(task:()=>void,ms:number):unknown;
  clearTimeout(handle:unknown):void;
}

const defaultTimers:DebounceTimers={
  setTimeout:(task,ms)=>globalThis.setTimeout(task,ms),
  clearTimeout:handle=>globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface HiddenGamesSaver {
  /** Queue the latest optimistic selection; only the last one within `delay` is saved. */
  change(ids:number[]):void;
  /** Save any pending selection immediately (waiting for an in-flight save first). */
  flush():Promise<void>;
  /** Suppress callbacks and drop a still-pending (not yet flushed) selection. */
  dispose():void;
}

/**
 * Debounced, serialized persistence for the hidden-game list. Only the newest
 * selection is written, saves never overlap (so a slower earlier response
 * cannot overwrite a newer choice), and an error is reported only for the
 * selection that failed while a newer one may still be waiting.
 */
export function createHiddenGamesSaver(deps:{
  save:(ids:number[])=>Promise<void>;
  onSaved?:(ids:number[])=>void;
  onError?:(error:unknown,ids:number[])=>void;
  delay?:number;
  timers?:DebounceTimers;
}):HiddenGamesSaver{
  const delay=deps.delay??HIDDEN_GAMES_SAVE_DELAY_MS;
  const timers=deps.timers??defaultTimers;
  let timer:unknown=null,draft:number[]|null=null,running:Promise<void>|null=null,disposed=false;
  function clear(){if(timer!==null){timers.clearTimeout(timer);timer=null;}}
  function start(ids:number[]):Promise<void>{
    const task=Promise.resolve().then(()=>deps.save(ids)).then(
      ()=>{if(!disposed)deps.onSaved?.(ids);},
      error=>{if(!disposed)deps.onError?.(error,ids);},
    ).finally(()=>{if(running===task)running=null;});
    running=task;
    return task;
  }
  // One save at a time; after it settles pick up the newest queued selection.
  function pump():Promise<void>{
    if(running)return running.then(()=>pump());
    if(draft===null)return Promise.resolve();
    const ids=draft;draft=null;
    return start(ids);
  }
  function flush():Promise<void>{
    clear();
    const ids=draft;draft=null;
    if(ids===null)return running??Promise.resolve();
    if(running)return running.then(()=>start(ids));
    return start(ids);
  }
  return{
    change(ids){
      if(disposed)return;
      draft=ids;clear();
      timer=timers.setTimeout(()=>{timer=null;void pump();},delay);
    },
    flush,
    dispose(){disposed=true;draft=null;clear();},
  };
}
