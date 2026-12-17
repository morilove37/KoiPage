import { createPortal } from "react-dom";
import { useTranslate } from "@/lib/i18n";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { cn } from "../lib/utils";
import {
  createToastScheduler,
  normalizeToastTone,
  resolveToastDuration,
  TOAST_LEAVE_DURATION_MS,
  type ToastOptions,
  type ToastScheduler,
  type ToastTone,
} from "./ui/toast-lifecycle";

type ToastItem = { id: number; text: string; leaving: boolean; tone: ToastTone };
/** 第二参数可选：旧的 `toast("已保存")` 调用完全不受影响。 */
export type ShowToast = (text: string, options?: ToastOptions) => void;

const ToastContext = createContext<ShowToast>(() => {});

let nextId = 1;

/**
 * App-wide floating notification. Toasts never take part in page layout: the
 * viewport is fixed above the content, entries animate in, auto-dismiss after
 * a few seconds and can be closed immediately with the button.
 *
 * 计时全部交给 `createToastScheduler`（纯状态机）：悬停 / 焦点进入暂停，
 * 离开恢复剩余时间，手动关闭或卸载时清理 timer。
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const [items, setItems] = useState<ToastItem[]>([]);
  const leaveTimers = useRef(new Map<number, number>());
  const schedulerRef = useRef<ToastScheduler | null>(null);

  const remove = useCallback((id: number) => {
    const leaveTimer = leaveTimers.current.get(id);
    if (leaveTimer !== undefined) {
      window.clearTimeout(leaveTimer);
      leaveTimers.current.delete(id);
    }
    setItems((list) => list.filter((item) => item.id !== id));
  }, []);

  const dismiss = useCallback(
    (id: number, animate = true) => {
      // 手动关闭：立刻清掉自动消失计时，之后不会再有迟到的回调。
      schedulerRef.current?.clear(id);
      setItems((list) => list.map((item) => (item.id === id ? { ...item, leaving: true } : item)));
      const existing = leaveTimers.current.get(id);
      if (existing !== undefined) window.clearTimeout(existing);
      if (!animate) {
        leaveTimers.current.delete(id);
        remove(id);
        return;
      }
      leaveTimers.current.set(
        id,
        window.setTimeout(() => remove(id), TOAST_LEAVE_DURATION_MS),
      );
    },
    [remove],
  );

  // onExpire 需要拿到最新的 dismiss，用 ref 转发避免调度器重建。
  const dismissRef = useRef(dismiss);
  dismissRef.current = dismiss;

  if (!schedulerRef.current) {
    schedulerRef.current = createToastScheduler({
      timers: {
        setTimeout: (handler, ms) => window.setTimeout(handler, ms),
        clearTimeout: (id) => window.clearTimeout(id),
      },
      now: () => performance.now(),
      onExpire: (id) => dismissRef.current(id, true),
    });
  }

  useEffect(
    () => () => {
      schedulerRef.current?.clearAll();
      leaveTimers.current.forEach((timer) => window.clearTimeout(timer));
      leaveTimers.current.clear();
    },
    [],
  );

  const show = useCallback<ShowToast>((text, options) => {
    if (!text) return;
    const id = nextId++;
    const tone = normalizeToastTone(options?.tone);
    const durationMs = resolveToastDuration(options);
    setItems((list) => [...list.slice(-2), { id, text, leaving: false, tone }]);
    schedulerRef.current?.schedule(id, durationMs);
  }, []);

  const pause = useCallback((id: number) => schedulerRef.current?.pause(id), []);
  const resume = useCallback((id: number) => schedulerRef.current?.resume(id), []);

  const contextValue = useMemo(() => show, [show]);

  return (
    <ToastContext.Provider value={contextValue}>
      <ViewportContext.Provider value={viewport}>{children}</ViewportContext.Provider>
      <div ref={setViewport} className="toast-viewport" aria-live="polite" aria-atomic="false">
        {items.map((item) => (
          <div
            key={item.id}
            role={item.tone === "error" ? "alert" : "status"}
            data-tone={item.tone}
            className={cn("toast", `toast--${item.tone}`, item.leaving && "is-leaving")}
            onMouseEnter={() => pause(item.id)}
            onMouseLeave={() => resume(item.id)}
            onFocusCapture={() => pause(item.id)}
            onBlurCapture={(event) => {
              // 焦点只是在关闭按钮内部移动时不恢复，真正离开这张 toast 才继续计时。
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) resume(item.id);
            }}
          >
            <ToastIcon tone={item.tone} />
            <span className="toast-text">{item.text}</span>
            <ToastClose onClose={() => dismiss(item.id)} />
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ShowToast {
  return useContext(ToastContext);
}

const ViewportContext = createContext<HTMLDivElement | null>(null);

function ToastIcon({ tone }: { tone: ToastTone }) {
  if (tone === "info") return null;
  return (
    <span className="toast-icon" aria-hidden="true">
      {tone === "success" ? (
        <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7.5v5.5M12 16.5h.01" />
        </svg>
      )}
    </span>
  );
}

function ToastClose({ onClose }: { onClose: () => void }) {
  const t = useTranslate();
  return (
    <button
      type="button"
      aria-label={t("toast.dismissNotification")}
      className="toast-close"
      onClick={onClose}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className="size-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      >
        <path d="M6 6l12 12M18 6L6 18" />
      </svg>
    </button>
  );
}

// A page can keep its error state for retry logic after the notification closes.
export function ToastNotice({ message }: { message: string }) {
  const toast = useToast();
  useEffect(() => {
    // Cancel stale renders, including the first StrictMode effect.
    const timer = window.setTimeout(() => toast(message), 0);
    return () => window.clearTimeout(timer);
  }, [message, toast]);
  return null;
}

// The owning page controls the lifetime and enabled state of the action.
export function PersistentToast({ message, children, role = "status" }: { message: string; children?: ReactNode; role?: "alert" | "status" }) {
  const viewport = useContext(ViewportContext);
  const [closed, setClosed] = useState(false);
  if (closed) return null;
  const card = (
    <div role={role} className="toast items-center">
      <span className="toast-text">{message}</span>
      {children}
      <ToastClose onClose={() => setClosed(true)} />
    </div>
  );
  return viewport ? createPortal(card, viewport) : <div className="toast-viewport">{card}</div>;
}
