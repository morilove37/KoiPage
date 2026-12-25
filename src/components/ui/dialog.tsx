import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/utils";
import { useTranslate } from "@/lib/i18n";
import { Button } from "./button";
import { GeometryIcon } from "./geometry-icon";
import { mountDialogFocus } from "./dialog-focus";

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  description?: ReactNode;
  /** Rendered at the bottom right; typically action buttons. */
  footer?: ReactNode;
  /** Reserve room across mode, loading and result changes. Capped by the viewport. */
  workspaceSize?: "medium" | "large";
  className?: string;
  children?: ReactNode;
}

/**
 * Minimal modal: dark scrim + centred panel.
 *
 * `Escape` and scrim clicks close it. Body scroll is left alone because the
 * shell already owns its own scroll containers.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  footer,
  workspaceSize,
  className,
  children,
}: DialogProps) {
  const panel = useRef<HTMLDivElement>(null);
  const [rendered, setRendered] = useState(open);
  if (open && !rendered) setRendered(true);
  // 关闭按钮的 aria-label / title 是组件自带的，属于展示层默认文案，
  // 所以在这里取 t()；标题、描述、footer 都由调用方传入，不受影响。
  const t = useTranslate();
  const close = useRef(onClose);
  close.current = onClose;
  // Snapshot before the commit removes a menu or lets an input autoFocus.
  const returnFocus = useMemo(() => open ? document.activeElement : null, [open]);
  useLayoutEffect(() => {
    if (!open || !panel.current) return;
    return mountDialogFocus(panel.current, () => close.current(), returnFocus);
  }, [open, returnFocus]);
  useEffect(() => {
    if (open || !rendered) return;
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => setRendered(false), reduced ? 90 : 140);
    return () => window.clearTimeout(timer);
  }, [open, rendered]);

  if (!rendered) return null;

  const closing = !open;

  // Filters/transforms on glass cards establish a containing block for fixed
  // descendants. Portal outside scrolling cards so the modal uses the viewport.
  return createPortal(
    <div
      role="presentation"
      data-closing={closing ? "true" : undefined}
      aria-hidden={closing || undefined}
      onMouseDown={(event) => {
        if (!closing && event.target === event.currentTarget) onClose();
      }}
      className={cn(
        "fixed inset-0 z-50 flex items-center justify-center bg-slate-950/35 backdrop-blur-[3px] p-4",
        closing ? "animate-fade-out pointer-events-none" : "animate-fade-in",
        // Scrim under the glass theme: the rule in index.css picks this up and
        // swaps in the translucent, blurred variant.
        "[.glass_&]:bg-black/40",
      )}
    >
      <div
        ref={panel}
        tabIndex={-1}
        role={closing ? undefined : "dialog"}
        aria-label={typeof title === "string" ? title : undefined}
        aria-modal={closing ? undefined : true}
        className={cn(
          "flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl",
          "border border-border bg-card text-card-foreground shadow-2xl",
          closing ? "animate-dialog-out" : "animate-dialog-in",
          workspaceSize === "medium" && "h-[34rem]",
          workspaceSize === "large" && "h-[43rem]",
          // On glass the panel needs a *heavier* frost than a page card: it
          // has to separate from whatever content it covers.
          "[.glass_&]:border-[hsl(var(--glass-border))] [.glass_&]:bg-[hsl(var(--glass-strong))]",
          "[.glass_&]:backdrop-blur-2xl [.glass_&]:backdrop-saturate-150",
          "[.glass_&]:shadow-glass-lg",
          "[.glass_&]:[box-shadow:inset_0_1px_0_0_hsl(var(--glass-highlight)),0_24px_60px_-20px_var(--glass-shadow)]",
          className,
        )}
      >
        {title ? (
          <div className="relative flex flex-col gap-1 pt-5 pb-3 pl-5 pr-14">
            <h2 className="text-base font-semibold leading-snug break-words">{title}</h2>
            {description ? (
              <div className="text-sm text-muted-foreground break-words">{description}</div>
            ) : null}
            <Button type="button" variant="ghost" size="icon" onClick={onClose}
              aria-label={t("ui.closeDialog")} title={t("common.close")} className="absolute right-3 top-3 size-8 rounded-full bg-muted/60 hover:bg-muted text-muted-foreground hover:text-foreground">
              <GeometryIcon name="close" className="size-4" />
            </Button>
          </div>
        ) : null}

        <div className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-3 text-sm",
          workspaceSize && "[scrollbar-gutter:stable] [overflow-anchor:none]")}>{children}</div>

        {footer ? (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 bg-muted/35 px-5 py-3.5">
            {footer}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description?: ReactNode;
  /** 不传时用字典里的「确定」/「取消」，页面仍然可以覆盖成更具体的动作名。 */
  confirmText?: string;
  cancelText?: string;
  /** Styles the confirm button as destructive. */
  destructive?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Small wrapper around {@link Dialog} for yes/no questions. */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmText,
  cancelText,
  destructive,
  busy,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const t = useTranslate();
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      title={title}
      description={description}
      className="max-w-sm"
      footer={
        <>
          <Button
            type="button"
            onClick={onCancel}
            variant="outline"
          >
            {cancelText ?? t("common.cancel")}
          </Button>
          <Button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            variant={destructive ? "destructive" : "default"}
            loading={busy}
          >
            {confirmText ?? t("common.confirm")}
          </Button>
        </>
      }
    />
  );
}

export default Dialog;
