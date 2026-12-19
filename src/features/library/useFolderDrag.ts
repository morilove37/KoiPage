import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HTMLAttributes, PointerEvent as ReactPointerEvent } from 'react';
import type { BacklogDropTarget } from '@/features/backlog/useBacklogDrop';
import { assignFolder, getFolderMode } from './folders';
import type { LibraryFolder } from './folders';
import { moveFolder } from './folder-operations';

type DragItem = {kind:'folder';id:string} | {kind:'games';ids:number[]};
export interface FolderDropProps extends HTMLAttributes<HTMLElement> { 'data-folder-drop'?: string; 'data-drop-position'?: string }

/** D2：把逐卡片的指针监听收拢为容器级委托。 */
export interface FolderGameAreaProps {
  onDragStart: HTMLAttributes<HTMLElement>['onDragStart'];
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void;
  onClickCapture: HTMLAttributes<HTMLElement>['onClickCapture'];
}

/** Pointer capture keeps internal dragging independent of native archive/file drops. */
export function useFolderDrag({folders,available,busy,scopeKey,commit,onError,backlogDrop,onGameDragStart,resolveGameIds}: {
  folders:LibraryFolder[];available:ReadonlySet<number>;busy:boolean;
  scopeKey:string;backlogDrop:BacklogDropTarget;
  onGameDragStart: () => void;
  commit:(next:LibraryFolder[],message:string)=>Promise<boolean>;onError:(message:string)=>void;
  /** 卡片被按下时，把卡片 id 解析为本次要拖动的全部游戏 id（多选时是整组）。 */
  resolveGameIds?: (gameId: number) => number[];
}) {
  const [dragged,setDragged] = useState<DragItem|null>(null);
  const [hint,setHint] = useState<{id:string;position:string;valid:boolean;text:string}|null>(null);
  const pointer=useRef<{item:DragItem;id:number;x:number;y:number;started:boolean;capture:Element;selection:string;cursor:string}|null>(null);
  const suppressClick=useRef(false);
  // 回调与文件夹数据每次渲染都会变，放进 ref，容器级监听才能保持稳定引用，
  // 不必在每张卡片上重新创建六个闭包。
  const latest=useRef({folders,available,busy,commit,onError,backlogDrop,onGameDragStart,resolveGameIds});
  latest.current={folders,available,busy,commit,onError,backlogDrop,onGameDragStart,resolveGameIds};
  const releasePointer=useCallback(()=>{
    const value=pointer.current;
    if(!value)return;
    pointer.current=null;
    if(value.item.kind==='games')latest.current.backlogDrop.cancel();
    try{
      if(value.capture.hasPointerCapture(value.id))value.capture.releasePointerCapture(value.id);
    }catch{/* 元素已卸载 */}
    document.body.style.userSelect=value.selection;document.body.style.cursor=value.cursor;
  },[]);
  useEffect(()=>{
    const cancel=()=>{releasePointer();setDragged(null);setHint(null);suppressClick.current=false;};
    const onKeyDown=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||!pointer.current?.started)return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener('blur',cancel);
    window.addEventListener('keydown',onKeyDown,true);
    return()=>{window.removeEventListener('blur',cancel);window.removeEventListener('keydown',onKeyDown,true);releasePointer();};
  },[releasePointer]);
  useEffect(()=>{releasePointer();setDragged(null);setHint(null);suppressClick.current=false;},[releasePointer,scopeKey]);
  // Runs on every render on purpose: the pointer capture node can be detached by
  // a folder re-render, and a dependency list would only check it after the
  // specific values in the list changed. The guards inside make it a no-op.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(()=>{
    if(pointer.current&&!pointer.current.capture.isConnected){releasePointer();setDragged(null);setHint(null);suppressClick.current=false;}
  });
  const clear=()=>{releasePointer();setDragged(null);setHint(null);};
  const proposal=(item:DragItem,targetId:string,position:string)=>{
    const {folders,available}=latest.current;
    const target=folders.find(folder=>folder.id===targetId);
    if(!target)throw Error('目标文件夹已不存在。');
    if(item.kind==='games'){
      if(getFolderMode(folders,targetId)==='folders'||getFolderMode(folders,targetId)==='mixed')throw Error('此目录用于收纳子文件夹，不能直接放入游戏。');
      const ids=[...new Set(item.ids)].filter(id=>available.has(id)&&!target.gameIds.includes(id));
      if(!ids.length)throw Error('这些游戏已在此文件夹中，或已不存在。');
      return {next:assignFolder(folders,targetId,ids,true),message:`已将 ${ids.length} 部游戏加入「${target.name}」。`,hint:`松开以加入「${target.name}」`};
    }
    if(item.id===targetId)throw Error('请拖到其他文件夹中间，或它的左右排序边缘。');
    const parent=position==='inside'?targetId:target.parentId;
    const siblings=folders.filter(folder=>folder.parentId===parent&&folder.id!==item.id);
    const before=position==='before'?targetId:position==='after'?siblings[siblings.findIndex(folder=>folder.id===targetId)+1]?.id:undefined;
    return {next:moveFolder(folders,item.id,parent,before),message:`已${position==='inside'?'移动':'排序'}文件夹「${folders.find(folder=>folder.id===item.id)?.name??''}」。`,hint:position==='inside'?`松开以移入「${target.name}」`:`松开放在「${target.name}」${position==='before'?'之前':'之后'}`};
  };
  const pointerTarget=(x:number,y:number,item:DragItem)=>{
    const element=document.elementFromPoint(x,y)?.closest<HTMLElement>('[data-folder-drop]');
    if(!element)return null;
    const rect=element.getBoundingClientRect(),ratio=(x-rect.left)/Math.max(1,rect.width);
    return {id:element.dataset.folderDrop!,position:item.kind==='games'?'inside':ratio<0.28?'before':ratio>0.72?'after':'inside'};
  };
  /** 由具体条目 id 还原这次拖动要携带的游戏集合；条目已不在可拖集合里时返回 null。 */
  const gamesItem=(ids:number[]):DragItem|null=>{
    const available=latest.current.available;
    const unique=[...new Set(ids)].filter(id=>available.has(id));
    return unique.length?{kind:'games',ids:unique}:null;
  };
  const pointerDown=(event:ReactPointerEvent<HTMLElement>,item:DragItem|null,resolveItem?:()=>DragItem|null)=>{
    const state=latest.current;
    if(!item||state.busy||event.button!==0||event.pointerType==='touch')return;
    if(item.kind==='games'&&(event.target as Element).closest('button,input,select,textarea'))return;
    const capture=event.target as Element;
    pointer.current={item,id:event.pointerId,x:event.clientX,y:event.clientY,started:false,capture,selection:document.body.style.userSelect,cursor:document.body.style.cursor};
    // 这里不能立刻 setPointerCapture：捕获会把随后的 click 重定向到捕获元素，
    // 卡片里的 `<Link>` 就再也收不到点击，表现为「点卡片打不开详情」。改到
    // 越过 6px 阈值、确认是拖动之后再捕获。
    void resolveItem;
  };
  const pointerMove=(event:ReactPointerEvent<HTMLElement>)=>{
    const value=pointer.current;
    if(!value||value.id!==event.pointerId)return;
    if(!value.started&&Math.hypot(event.clientX-value.x,event.clientY-value.y)<6)return;
    event.preventDefault();
    const state=latest.current;
    if(!value.started){
      value.started=true;
      suppressClick.current=true;
      try{value.capture.setPointerCapture(value.id);}catch{/* 指针已抬起 */}
      document.body.style.userSelect='none';document.body.style.cursor='grabbing';setDragged(value.item);
      if(value.item.kind==='games'){
        state.onGameDragStart();
        state.backlogDrop.begin(value.item.ids);
      }
    }
    if(value.item.kind==='games'&&state.backlogDrop.move(event.clientX,event.clientY)){setHint(null);return;}
    const target=pointerTarget(event.clientX,event.clientY,value.item);
    if(!target){setHint(null);return;}
    try{const next=proposal(value.item,target.id,target.position);setHint({...target,valid:true,text:next.hint});}
    catch(cause){setHint({...target,valid:false,text:cause instanceof Error?cause.message:String(cause)});}
  };
  const pointerUp=(event:ReactPointerEvent<HTMLElement>)=>{
    const value=pointer.current;
    if(!value||value.id!==event.pointerId)return;
    const state=latest.current;
    const dropped=value.started&&!state.busy&&value.item.kind==='games'&&state.backlogDrop.drop(event.clientX,event.clientY);
    const target=value.started&&!dropped?pointerTarget(event.clientX,event.clientY,value.item):null;
    clear();
    if(value.started){event.preventDefault();window.setTimeout(()=>{suppressClick.current=false;},0);}
    if(!target||state.busy)return;
    try{const next=proposal(value.item,target.id,target.position);void state.commit(next.next,next.message);}
    catch(cause){state.onError(cause instanceof Error?cause.message:String(cause));}
  };
  const pointerCancel=()=>{clear();suppressClick.current=false;};
  const lostCapture=(event:ReactPointerEvent<HTMLElement>)=>{if(pointer.current?.id===event.pointerId){clear();suppressClick.current=false;}};
  const clickCapture=(event:Parameters<NonNullable<HTMLAttributes<HTMLElement>['onClickCapture']>>[0])=>{if(suppressClick.current){event.preventDefault();event.stopPropagation();suppressClick.current=false;}};

  /** 兼容旧调用：给单张卡片/文件夹块挂上指针监听。新代码用容器级 `areaProps`。 */
  const sourceProps=(item:DragItem):HTMLAttributes<HTMLElement>&FolderDropProps=>({
    draggable:false,
    onDragStart:event=>event.preventDefault(),
    onPointerDown:event=>pointerDown(event,item),
    onPointerMove:pointerMove,
    onPointerUp:pointerUp,
    onPointerCancel:pointerCancel,
    onLostPointerCapture:lostCapture,
    onClickCapture:clickCapture,
  });
  const targetProps=(id:string):FolderDropProps=>({...sourceProps({kind:'folder',id}),
    'data-folder-drop':id,'data-drop-position':hint?.id===id?`${hint.valid?'valid':'invalid'}-${hint.position}`:undefined});

  const handlersRef = useRef({ pointerDown, pointerMove, pointerUp, pointerCancel, lostCapture, clickCapture, gamesItem });
  handlersRef.current = { pointerDown, pointerMove, pointerUp, pointerCancel, lostCapture, clickCapture, gamesItem };

  /**
   * D2：挂在结果列表容器（网格或列表区域）上的委托监听。
   * 通过 `event.target.closest('[data-game-entry]')` 找到被按下的卡片，卡片本身
   * 不再接收任何拖动回调 props，React.memo 才能真正跳过未变化卡片的渲染。
   */
  const areaProps = useMemo<FolderGameAreaProps>(() => ({
    onDragStart: event => event.preventDefault(),
    onPointerDown: event => {
      const hit = event.target as Element;
      if (!hit.closest) return;
      const entry = hit.closest<HTMLElement>('[data-game-entry]');
      if (!entry) return;
      const id = Number(entry.dataset.gameEntry);
      if (!Number.isFinite(id)) return;
      const state = latest.current;
      const ids = state.resolveGameIds ? state.resolveGameIds(id) : [id];
      handlersRef.current.pointerDown(event, handlersRef.current.gamesItem(ids));
    },
    onPointerMove: event => handlersRef.current.pointerMove(event),
    onPointerUp: event => handlersRef.current.pointerUp(event),
    onPointerCancel: () => handlersRef.current.pointerCancel(),
    onLostPointerCapture: event => handlersRef.current.lostCapture(event),
    onClickCapture: event => handlersRef.current.clickCapture(event),
  }), []);

  return {targetProps,gameProps:(ids:number[])=>sourceProps({kind:'games',ids}),areaProps,
    hint:dragged?(hint?.text??(dragged.kind==='folder'?'拖到文件夹中间移入，拖到左右边缘排序。':'拖到游戏类型的文件夹以加入分类。')):null};
}
