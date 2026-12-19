import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { GeometryIcon } from '@/components/ui/geometry-icon';
import { chat, executor, getConfig } from './api';
import { runAgent, type Message, type AgentEvent, type ConfirmationPreview } from './agent';
import { DiffPreview } from './DiffPreview';
import { EMPTY_USAGE, addUsage, estimateCost, formatCost, formatTokens, loadPricing, type UsageTotals } from './pricing';
import { parseBrowsingGameId, withBrowsingContext } from './context';
import { renderMarkdown } from './markdown';
import './ai-markdown.css';

type Entry = AgentEvent | { kind: 'user' | 'error'; text: string };
const button = 'rounded-md border border-border px-3 py-1.5 text-xs transition-colors hover:bg-accent disabled:opacity-50';
const labels: Record<string, string> = {
  list_games: '查询游戏库', get_game: '读取游戏资料', get_stats: '统计游戏库', update_game: '修改游戏',
  open_game: '打开游戏详情', launch_game: '启动游戏', bulk_update: '批量修改游戏', search_metadata: '搜索资料',
  apply_metadata: '写入游戏资料', manage_folder: '管理文件夹', create_tag: '创建标签',
  get_play_history: '读取游玩记录', bulk_search_metadata: '批量搜索资料',
  manage_route_progress: '管理路线进度', manage_save_backup: '管理存档备份',
};
const toolNamePattern = new RegExp(Object.keys(labels).join('|'), 'g');
/** 操作记录里的具体游戏名：新事件直接带 detail；旧记录从结果 JSON 里补出标题。 */
function entryDetail(entry: AgentEvent): string | undefined {
  if (entry.detail) return entry.detail;
  const separator = entry.text.indexOf('：');
  if (separator < 0) return undefined;
  try {
    const result = JSON.parse(entry.text.slice(separator + 1)) as Record<string, unknown>;
    if (typeof result.title === 'string' && result.title.trim()) return result.title.trim().slice(0, 40);
    if (typeof result.total === 'number') return `${result.total} 部游戏`;
  } catch { /* 错误信息等非 JSON 结果不显示附注 */ }
  return undefined;
}
const MIN_PANEL_WIDTH = 320;
const DEFAULT_PANEL_WIDTH = 440;
const PANEL_VIEWPORT_GAP = 48;
const PANEL_WIDTH_KEY = 'koipage.ai.assistant.width';
function clampPanelWidth(value: number) {
  const max = Math.max(MIN_PANEL_WIDTH, window.innerWidth - PANEL_VIEWPORT_GAP);
  return Math.min(Math.max(value, Math.min(MIN_PANEL_WIDTH, max)), max);
}
function loadPanelWidth() {
  const saved = Number(window.localStorage.getItem(PANEL_WIDTH_KEY));
  return clampPanelWidth(Number.isFinite(saved) && saved > 0 ? saved : DEFAULT_PANEL_WIDTH);
}
function savePanelWidth(value: number) {
  try { window.localStorage.setItem(PANEL_WIDTH_KEY, String(Math.round(value))); } catch { /* 无痕模式下忽略 */ }
}
export function AiAssistant({ collapsed, defaultOpen = false }: { collapsed: boolean; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen); const [draft, setDraft] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]); const [busy, setBusy] = useState(false);
  const [width, setWidth] = useState(loadPanelWidth);
  const [usage, setUsage] = useState<UsageTotals>(EMPTY_USAGE);
  const resizing = useRef(false);
  const [status, setStatus] = useState('');
  const [pending, setPending] = useState<{ preview: ConfirmationPreview; resolve: (value: boolean) => void } | null>(null);
  const history = useRef<Message[]>([]); const control = useRef<AbortController | null>(null);
  const log = useRef<HTMLDivElement>(null); const input = useRef<HTMLTextAreaElement>(null);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const browsingGameId = useMemo(() => parseBrowsingGameId(pathname), [pathname]);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight, behavior: 'smooth' }); }, [entries, status, pending, open]);
  useEffect(() => { if (open) input.current?.focus(); }, [open]);
  // 抽屉打开时 Escape 只收起面板，不打断正在后台执行的请求。
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);
  useEffect(() => {
    const clampOnWindowResize = () => setWidth(current => clampPanelWidth(current));
    window.addEventListener('resize', clampOnWindowResize);
    return () => window.removeEventListener('resize', clampOnWindowResize);
  }, []);
  useEffect(() => () => {
    control.current?.abort();
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
  }, []);
  const add = (entry: Entry) => setEntries(old => [...old, entry]);
  /**
   * 流式增量接到上一条 AI 文本后面，避免每来一个字就多一个气泡。
   *
   * deltaOpen 决定「能不能继续往后接」：弹确认框或执行工具之后要断流，
   * 否则下一轮的第一个字会被拼进确认前那个气泡里，看上去像是确认前就写好了。
   */
  const deltaOpen = useRef(false);
  const appendDelta = (text: string) => setEntries(old => {
    const last = old[old.length - 1];
    if (last?.kind === 'delta' && deltaOpen.current) return [...old.slice(0, -1), { kind: 'delta', text: last.text + text }];
    deltaOpen.current = true;
    return [...old, { kind: 'delta', text }];
  });
  /** 断流：把当前气泡固定下来，后续增量另起一个。 */
  const flushDelta = () => { deltaOpen.current = false; };
  function stop() { control.current?.abort(); setStatus('正在停止后续操作…'); }
  // 关抽屉与中止请求解耦：请求留在后台继续跑完，只有显式点「停止后续操作」才 abort。
  function close() { setOpen(false); }
  async function send(text: string) {
    text = text.trim(); if (!text || control.current) return;
    const current = new AbortController(); control.current = current;
    setBusy(true); setDraft(''); add({ kind: 'user', text }); setStatus('正在连接…');
    try {
      const config = await getConfig(); current.signal.throwIfAborted();
      if (!config.baseUrl || !config.model) throw new Error('请先在「设置 → AI 助手」填写 API 地址和模型并保存。');
      // 后端不接受客户端 system 消息，当前浏览的游戏以界面上下文前缀附在本轮输入里。
      history.current.push({ role: 'user', content: withBrowsingContext(text, browsingGameId) });
      const confirm = (preview: ConfirmationPreview) => new Promise<boolean>(resolve => {
        // 工具执行前先断流：确认框要独占视觉焦点，之前缓冲的文字必须先落地，
        // 否则确认期间到达的增量会排到确认框后面，读起来像顺序错乱。
        flushDelta();
        const finish = (accepted: boolean) => { current.signal.removeEventListener('abort', aborted); setPending(null); resolve(accepted); };
        const aborted = () => finish(false);
        current.signal.addEventListener('abort', aborted, { once: true });
        if (current.signal.aborted) finish(false); else { setStatus('等待确认…'); setPending({ preview, resolve: finish }); }
      });
      await runAgent({ history: history.current, signal: current.signal,
        request: (messages, onDelta) => chat(messages, current.signal, onDelta), execute: executor(navigate, confirm, current.signal),
        onEvent: event => {
          if (event.kind === 'thinking') { flushDelta(); setStatus(event.text.replace(toolNamePattern, name => labels[name] ?? name)); }
          else if (event.kind === 'usage') { if (event.usage) setUsage(old => addUsage(old, event.usage!)); }
          else if (event.kind === 'delta') appendDelta(event.text);
          else { flushDelta(); add(event); }
        },
      });
    } catch (cause) {
      add({ kind: 'error', text: current.signal.aborted ? '已停止。已经完成的操作会保留，后续操作已取消。' : String(cause instanceof Error ? cause.message : cause) });
    } finally { setBusy(false); setStatus(''); setPending(null); control.current = null; input.current?.focus(); }
  }
  function startResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    resizing.current = true;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* 捕获失败时仍可拖动 */ }
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    setWidth(clampPanelWidth(window.innerWidth - event.clientX));
  }
  function moveResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (!resizing.current) return;
    setWidth(clampPanelWidth(window.innerWidth - event.clientX));
  }
  function finishResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (!resizing.current) return;
    resizing.current = false;
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    const next = clampPanelWidth(window.innerWidth - event.clientX);
    setWidth(next);
    savePanelWidth(next);
  }
  function cancelResize() {
    if (!resizing.current) return;
    resizing.current = false;
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
  }
  function nudgeWidth(delta: number) {
    setWidth(current => {
      const next = clampPanelWidth(current + delta);
      savePanelWidth(next);
      return next;
    });
  }
  function resetWidth() {
    const next = clampPanelWidth(DEFAULT_PANEL_WIDTH);
    setWidth(next);
    savePanelWidth(next);
  }
  const price = loadPricing();
  const cost = estimateCost(usage, price);
  return <>
    <button type="button" aria-label="打开 AI 助手" aria-expanded={open}
      title={collapsed ? (busy ? 'AI 助手 · 处理中' : 'AI 助手') : undefined}
      onClick={() => { if (open) close(); else setOpen(true); }}
      className={`mx-2 mb-2 flex h-10 shrink-0 items-center rounded-md border border-primary/25 bg-primary/5 text-sm text-primary hover:bg-primary/10 ${collapsed ? 'justify-center px-0' : 'gap-2.5 px-3'}`}>
      <GeometryIcon name="assistant" />
      {!collapsed && <span>AI 助手</span>}
      {busy && !collapsed && <span className="ml-auto text-xs">处理中</span>}
    </button>
    {open && createPortal(<aside role="dialog" aria-label="AI 助手" style={{ width }} className="fixed inset-y-0 right-0 z-40 flex max-w-[calc(100vw-48px)] flex-col border-l border-border bg-card text-foreground shadow-2xl">
      <div role="separator" aria-orientation="vertical" aria-label="拖动调整 AI 助手宽度，双击恢复默认" title="拖动调整宽度，双击恢复默认" tabIndex={0}
        aria-valuemin={MIN_PANEL_WIDTH} aria-valuemax={Math.max(MIN_PANEL_WIDTH, Math.round(window.innerWidth - PANEL_VIEWPORT_GAP))} aria-valuenow={Math.round(width)}
        className="group absolute inset-y-0 left-0 z-10 w-3 -translate-x-1/2 cursor-col-resize touch-none outline-none"
        onPointerDown={startResize} onPointerMove={moveResize} onPointerUp={finishResize} onPointerCancel={cancelResize}
        onDoubleClick={resetWidth}
        onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
          if (event.key === 'ArrowLeft') { event.preventDefault(); nudgeWidth(24); }
          else if (event.key === 'ArrowRight') { event.preventDefault(); nudgeWidth(-24); }
          else if (event.key === 'Home') { event.preventDefault(); resetWidth(); }
        }}>
        <span className="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border transition-colors group-hover:bg-primary/70 group-focus-visible:bg-primary" />
        <span className="pointer-events-none absolute left-1/2 top-1/2 h-10 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-muted-foreground/30 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
      </div>
      <header className="flex shrink-0 items-center justify-between border-b border-border px-5 py-4">
        <div className="flex items-center gap-2"><GeometryIcon name="assistant" /><h2 className="font-semibold">AI 助手</h2></div>
        <div className="flex items-center gap-1">
          <button className={button} disabled={busy} onClick={() => { history.current = []; setEntries([]); setUsage(EMPTY_USAGE); }}>清空对话</button>
          <button className={button} onClick={() => { close(); navigate('/settings#settings-ai'); }}>配置</button>
          <button aria-label="关闭 AI 助手" className="rounded p-2 hover:bg-accent" onClick={close}><GeometryIcon name="close" /></button>
        </div>
      </header>
      <div ref={log} role="log" aria-label="AI 对话记录" aria-live="polite" className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-5">
        {!entries.length && <div className="py-6">
          <p className="text-base font-medium">用一句话管理你的游戏库</p>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">先在配置中接入你的模型，再告诉我你想做什么。每一步操作的实际结果都会显示在这里。</p>
          <div className="mt-5 flex flex-col items-start gap-2">{['统计一下我的游戏库', '找出未游玩的游戏，按评分排序', '把未游玩里评分低于 7 的全部设为搁置', '用 VNDB 的资料补全一款游戏的开发商和简介', '我想翻译并替换一款游戏的简介'].map(text => <button key={text} className={`${button} text-left`} onClick={() => void send(text)}>{text}</button>)}</div>
        </div>}
        {entries.map((entry, index) => {
          if (entry.kind === 'tool') {
            const detail = entryDetail(entry);
            return <details key={index} className="rounded-md border border-border bg-background/50 p-3 text-xs"><summary className="cursor-pointer font-medium">{entry.ok ? '已执行' : '操作失败'} · {labels[entry.name ?? entry.text.split('：')[0]] ?? '工具调用'}{detail ? ` · ${detail}` : ''}</summary><p className="mt-2 whitespace-pre-wrap break-all leading-relaxed text-muted-foreground">{entry.text}</p></details>;
          }
          const streaming = entry.kind === 'delta' && busy && index === entries.length - 1;
          const markdown = entry.kind === 'delta' || entry.kind === 'text';
          return <div key={index} className={`whitespace-pre-wrap break-words rounded-lg px-4 py-3 text-sm leading-relaxed ${entry.kind === 'user' ? 'ml-6 bg-primary/10' : entry.kind === 'error' ? 'border border-destructive/30 text-destructive' : 'mr-3 bg-muted/50'}`}>
            <p className="mb-1 text-[11px] font-medium text-muted-foreground">{entry.kind === 'user' ? '你' : entry.kind === 'error' ? '提示' : 'AI'}</p>{markdown
              ? <div className="ai-markdown" dangerouslySetInnerHTML={{ __html: renderMarkdown(entry.text) }} />
              : entry.text}{streaming ? <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-current align-middle" aria-hidden="true" /> : null}
          </div>;
        })}
        {pending && <DiffPreview title={pending.preview.title} detail={pending.preview.detail} items={pending.preview.items}
          diffs={pending.preview.diffs}
          onConfirm={() => pending.resolve(true)} onCancel={() => pending.resolve(false)} />}
        {status && <p role="status" className="animate-pulse text-xs text-muted-foreground">{status}</p>}
      </div>
      {usage.requests > 0 && <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
        <span>本次对话：输入 {formatTokens(usage.promptTokens)} · 输出 {formatTokens(usage.completionTokens)} · 合计 {formatTokens(usage.totalTokens)} tokens</span>
        {usage.cacheHitTokens > 0 && <span>· 缓存命中 {formatTokens(usage.cacheHitTokens)}</span>}
        {cost && <span>· 估算 {formatCost(cost.cny)}</span>}
      </div>}
      <form className="shrink-0 border-t border-border p-4" onSubmit={e => { e.preventDefault(); void send(draft); }}>
        <label className="sr-only" htmlFor="ai-message">发送给 AI 的指令</label>
        <textarea ref={input} id="ai-message" className="h-24 w-full resize-none rounded-lg border border-input bg-background p-3 text-sm outline-none focus:ring-2 focus:ring-ring" maxLength={4000} value={draft} onChange={e => setDraft(e.target.value)} placeholder="例如：把《游戏名》的简介翻译成中文并替换" disabled={busy} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(draft); } }} />
        <div className="mt-2 flex items-center justify-between gap-2"><p className="text-[11px] text-muted-foreground">Enter 发送 · Shift+Enter 换行</p>{busy ? <button type="button" className={button} onClick={stop}>停止后续操作</button> : <button type="submit" disabled={!draft.trim()} className={`${button} bg-primary text-primary-foreground hover:bg-primary/90`}>发送</button>}</div>
        <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">使用你配置的 API 服务。AI 可能出错，请以操作记录为准。</p>
      </form>
    </aside>, document.body)}
  </>;
}
