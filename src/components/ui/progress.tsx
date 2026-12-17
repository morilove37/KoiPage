import { forwardRef } from "react";
import type { HTMLAttributes, ProgressHTMLAttributes } from "react";

import { cn } from "@/lib/utils";

/**
 * 统一进度条（A4）：替代散落在各页的原生 `<progress>` 与手写 div 进度条。
 *
 * 用法：
 * ```tsx
 * <Progress value={done} max={total} tone="primary" />
 * <Progress value={0.4} max={1} indeterminate label="正在扫描" />
 * ```
 * - `value` 自动夹在 `0..max`，`max` 非法或 ≤0 时按 100 处理。
 * - `indeterminate` 时忽略 value，显示滑动条（仍受 reduced-motion 约束）。
 * - 原生 `<progress>` 属性 `aria-label` / `aria-labelledby` 原样透传。
 */
export interface ProgressProps extends Omit<ProgressHTMLAttributes<HTMLProgressElement>, "value" | "max"> {
  /** 当前值；省略时与 indeterminate 等效。 */
  value?: number;
  max?: number;
  /** 不确定进度动画。 */
  indeterminate?: boolean;
  tone?: "primary" | "success" | "warning" | "destructive";
}

const TONES: Record<NonNullable<ProgressProps["tone"]>, string> = {
  primary: "bg-primary",
  success: "bg-emerald-500",
  warning: "bg-amber-500",
  destructive: "bg-destructive",
};

export function clampProgress(value: number | undefined, max: number | undefined): { ratio: number; indeterminate: boolean } {
  const safeMax = typeof max === "number" && Number.isFinite(max) && max > 0 ? max : 100;
  if (typeof value !== "number" || !Number.isFinite(value)) return { ratio: 0, indeterminate: true };
  return { ratio: Math.min(1, Math.max(0, value / safeMax)), indeterminate: false };
}

export const Progress = forwardRef<HTMLDivElement, ProgressProps & HTMLAttributes<HTMLDivElement>>(
  function Progress({ value, max = 100, indeterminate, tone = "primary", className, role = "progressbar", ...props }, ref) {
    const computed = clampProgress(value, max);
    const isIndeterminate = indeterminate === true || computed.indeterminate;
    const percent = Math.round(computed.ratio * 100);
    return (
      <div
        ref={ref}
        role={role}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={isIndeterminate ? undefined : percent}
        data-state={isIndeterminate ? "indeterminate" : "determinate"}
        className={cn(
          "relative h-1.5 w-full overflow-hidden rounded-full bg-foreground/10",
          className,
        )}
        {...props}
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-300 ease-out",
            TONES[tone],
            isIndeterminate && "w-1/3 animate-progress-slide",
          )}
          style={isIndeterminate ? undefined : { width: `${percent}%` }}
        />
      </div>
    );
  },
);

export default Progress;
