import type { CSSProperties, ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * 统一二级页页头（A4）。
 *
 * 全站页头此前各自复制 `page-header sticky ...` 的类名与标题/副标题排版，
 * 宽度、间距与响应式各不相同。PageHeader 提供两套形态：
 * - `page`（默认）：路由页一级标题，吸顶、玻璃主题下带 backdrop-filter。
 * - `section`：页内分区标题（section-page-header），带横向滚动时的 mask 淡出。
 *
 * 用法：
 * ```tsx
 * <PageHeader
 *   icon={<GeometryIcon name="folder" />}
 *   title={t("nav.library")}
 *   description={subtitle}
 *   actions={<Button onClick={onAdd}>添加游戏</Button>}
 * />
 * ```
 */
export interface PageHeaderProps {
  title: ReactNode;
  /** 标题下方的一行说明 / 结果数。 */
  description?: ReactNode;
  /** 标题左侧图标（建议 size-5 或 size-4，自动与标题首行对齐）。 */
  icon?: ReactNode;
  /** 右侧操作区，自动换行、右对齐。 */
  actions?: ReactNode;
  /** `page`：吸顶一级页头；`section`：页内分区标题。 */
  variant?: "page" | "section";
  /** 是否使用吸顶（仅 `page` 有效，默认 true）。 */
  sticky?: boolean;
  /** 标题下方附加内容（如筛选条、标签页）。 */
  children?: ReactNode;
  className?: string;
  titleClassName?: string;
  descriptionClassName?: string;
  actionsClassName?: string;
  /** 透传给 header 的 data 属性 / 事件（onClick 等）。 */
  id?: string;
  "data-testid"?: string;
}

export function PageHeader({
  title,
  description,
  icon,
  actions,
  variant = "page",
  sticky = true,
  children,
  className,
  titleClassName,
  descriptionClassName,
  actionsClassName,
  id,
  "data-testid": dataTestId,
}: PageHeaderProps) {
  const isSection = variant === "section";
  const style: CSSProperties | undefined = isSection || sticky ? undefined : { position: "static", top: "auto" };
  return (
    <header
      id={id}
      data-testid={dataTestId}
      data-page-header={variant}
      style={style}
      className={cn(
        "relative flex flex-wrap items-center justify-between gap-x-3 gap-y-2",
        isSection
          ? "section-page-header z-20 -mt-1 mb-2 border-b border-border/60 py-1.5"
          : "page-header -mx-6 -mt-4 -mb-1 border-b border-border/60 px-6 pt-4 pb-3",
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        <h1
          className={cn(
            "flex min-w-0 items-start gap-2 font-bold tracking-tight",
            isSection ? "text-base" : "text-xl",
            titleClassName,
          )}
          title={typeof title === "string" ? title : undefined}
        >
          {icon ? (
            <span aria-hidden="true" className="mt-0.5 flex size-5 shrink-0 items-center justify-center text-primary">
              {icon}
            </span>
          ) : null}
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">{title}</span>
        </h1>
        {description !== undefined && description !== null && description !== "" ? (
          <p className={cn("mt-0.5 text-xs text-muted-foreground", descriptionClassName)}>{description}</p>
        ) : null}
      </div>
      {actions ? (
        <div className={cn("flex shrink-0 flex-wrap items-center justify-end gap-2", actionsClassName)}>
          {actions}
        </div>
      ) : null}
      {children ? <div className="basis-full">{children}</div> : null}
    </header>
  );
}

export default PageHeader;
