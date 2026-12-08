/**
 * 应用结果条：搜索错误、逐源失败、应用失败、写入结果。
 *
 * 这四条消息是用户判断「到底发生了什么」的唯一依据——尤其逐源失败，
 * VNDB 限流时它决定了「没搜到」还是「被限流」。所以单独成文件，
 * 便于日后加日志或改成可复制文本，而不必动搜索/勾选逻辑。
 */

import type { MetadataProvider } from '@/lib/db';

import { providerLabel } from '../fields';

/** Result panel shown once a write has happened. */
export interface ApplyOutcome {
  /** Fields the command actually wrote (may be 0 even when fields were ticked). */
  fieldsApplied: number;
  /** Fields the user had ticked, for the "upstream had no values" message. */
  fieldsRequested: number;
  tagsAdded: number;
  coverPath: string | null;
  coverError: string | null;
}

export interface MetadataApplyBarProps {
  searchError: string | null;
  errors: ReadonlyArray<{ provider: MetadataProvider; message: string }>;
  applyError: string | null;
  outcome: ApplyOutcome | null;
  /** Remote cover URL, used to offer the fallback when caching failed. */
  detailCoverUrl: string | null;
  onUseRemoteCover: () => void;
}

export function MetadataApplyBar({
  searchError,
  errors,
  applyError,
  outcome,
  detailCoverUrl,
  onUseRemoteCover,
}: MetadataApplyBarProps) {
  return (
    <>
      {/* Whole-command failure (empty query, bad source list, …) ------- */}
      {searchError ? (
        <div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          搜索失败：{searchError}
        </div>
      ) : null}

      {/* Per-provider failures — never hide these ---------------------- */}
      {errors.length > 0 ? (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
          <p className="font-medium">
            有 {errors.length} 个数据源请求失败，候选列表可能不完整：
          </p>
          <ul className="mt-1 space-y-0.5">
            {errors.map((item) => (
              <li key={`${item.provider}-${item.message}`} className="break-words">
                <span className="font-medium">{providerLabel(item.provider)}</span>
                <span className="text-muted-foreground">：{item.message}</span>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-muted-foreground">
            可以继续选择已有候选；遇到限流、访问验证或服务异常时，请使用其他数据源或稍后重试。
          </p>
        </div>
      ) : null}

      {applyError ? (
        <div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          应用失败：{applyError}
        </div>
      ) : null}

      {/* Outcome ------------------------------------------------------ */}
      {outcome ? (
        <div className="rounded-md border border-border bg-accent px-3 py-2 text-xs">
          <p className="font-medium">
            已写入 {outcome.fieldsApplied} 个字段
            {outcome.tagsAdded > 0 ? `，新增 ${outcome.tagsAdded} 个标签关联` : ""}。
          </p>
          {outcome.fieldsApplied === 0 && outcome.fieldsRequested > 0 ? (
            <p className="mt-1 text-amber-600 dark:text-amber-500">
              所选字段在这个数据源里都没有值，实际上没有写入任何内容。
            </p>
          ) : null}
          {outcome.coverPath ? (
            <p className="mt-1 break-all text-muted-foreground">
              封面已缓存：{outcome.coverPath}
            </p>
          ) : null}
          {outcome.coverError ? (
            <p className="mt-1 break-words text-destructive">
              封面未缓存：{outcome.coverError}
              {detailCoverUrl ? (
                <button
                  type="button"
                  className="ml-1 underline underline-offset-2"
                  onClick={onUseRemoteCover}
                >
                  改用远程封面地址
                </button>
              ) : null}
            </p>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
