import type { ReactNode } from "react";

import { GeometryIcon } from "./geometry-icon";
import type { GeometryIconName } from "./geometry-icon";
import { cn } from "@/lib/utils";

export interface EmptyStateProps {
  icon: GeometryIconName;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}

/**
 * Shared empty state panel with a soft icon badge, status text and optional
 * primary action, keeping visual weight consistent with `LibraryEmptyState`.
 */
export function EmptyState({
  icon,
  title,
  description,
  action,
  compact = false,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center rounded-2xl border border-dashed border-border/80 bg-gradient-to-b from-primary/5 to-transparent text-center",
        compact ? "px-4 py-6" : "px-5 py-10",
        className,
      )}
    >
      <div
        className={cn(
          "grid place-items-center bg-primary/10 text-primary",
          compact ? "mb-3 size-10 rounded-xl" : "mb-4 size-12 rounded-2xl",
        )}
      >
        <GeometryIcon name={icon} className={compact ? "size-5" : "size-6"} />
      </div>
      <div role="status">
        <p className={cn("font-semibold text-foreground", compact ? "text-sm" : "text-base")}>
          {title}
        </p>
        {description ? (
          <p
            className={cn(
              "mt-1 max-w-md text-balance leading-relaxed text-muted-foreground",
              compact ? "text-xs" : "text-sm",
            )}
          >
            {description}
          </p>
        ) : null}
      </div>
      {action ? <div className={compact ? "mt-3.5" : "mt-5"}>{action}</div> : null}
    </div>
  );
}

export default EmptyState;
