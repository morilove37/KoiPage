import { Button } from "@/components/ui/button";
import { Field, Textarea } from "@/components/ui/input";
import { LabeledSelect } from "@/components/ui/select";
import { GAME_STATUSES, GAME_STATUS_LABELS, type GameStatus } from "@/types/game";

import type { useScanImport } from "./useScanImport";

type Props = Pick<ReturnType<typeof useScanImport>,
  "error" | "archivedStatus" | "setArchivedStatus" | "archivedText" | "setError"
  | "setArchivedText" | "parsedArchived" | "existingMatches" | "onClose"
  | "submitArchived"
>;

export function ArchivedImportStep({
  error, archivedStatus, setArchivedStatus, archivedText, setError, setArchivedText,
  parsedArchived, existingMatches, onClose, submitArchived,
}: Props) {
  return (
    <>
      {error ? (
        <div className="border-b border-border bg-destructive/10 px-5 py-2 text-xs text-destructive">
          {error}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
        <p className="rounded-xl border border-border bg-muted/30 px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground">
          游戏将作为已归档记录加入游戏库，保留封面、评分、标签、游玩历史与笔记，不会触发路径缺失提醒。之后重新安装时，可在详情页「路径与启动」补填路径并恢复为已安装。
        </p>

        <div className="flex flex-wrap items-end gap-3">
          <LabeledSelect<GameStatus>
            label="默认游玩状态"
            className="w-40"
            value={archivedStatus}
            onValueChange={setArchivedStatus}
            options={GAME_STATUSES.map((status) => ({
              value: status,
              label: GAME_STATUS_LABELS[status],
            }))}
          />
          <span className="pb-2 text-xs text-muted-foreground">
            逐款确认或手动填写时可为每部游戏单独调整。
          </span>
        </div>

        <Field label="游戏名称或 ID" hint="每行输入一部游戏名，或粘贴 VNDB / 2DFan 链接与前缀 ID（如 v4、2dfan:21）">
          <Textarea
            value={archivedText}
            onChange={(event) => {
              setError(null);
              setArchivedText(event.target.value);
            }}
            className="min-h-40"
            placeholder={"CLANNAD\nhttps://vndb.org/v4\n2dfan:21"}
            autoFocus
          />
        </Field>

        <div className="space-y-1.5 text-xs">
          <p className="text-muted-foreground" aria-live="polite">
            {parsedArchived.titles.length > 0
              ? `已识别 ${parsedArchived.titles.length} 部待添加${
                  parsedArchived.duplicateInputCount > 0
                    ? `（已合并 ${parsedArchived.duplicateInputCount} 条重复行）`
                    : ""
                }`
              : "输入至少一部游戏名以联网匹配，或直接点击下方「直接手动填写」。"}
          </p>
          {existingMatches.length > 0 ? (
            <p role="status" className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-amber-700 dark:text-amber-300">
              游戏库中已有同名记录：{existingMatches.slice(0, 5).join("、")}
              {existingMatches.length > 5 ? ` 等 ${existingMatches.length} 部` : ""}
              （若为不同版本仍可继续添加）。
            </p>
          ) : null}
        </div>
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-muted/20 px-5 py-4">
        <span className="mr-auto text-xs text-muted-foreground">
          联网匹配会自动抓取封面、开发商、发售日、简介与标签；离线或小众作品可直接手动填写。
        </span>
        <Button variant="outline" onClick={onClose}>
          取消
        </Button>
        <Button
          variant="outline"
          onClick={() => submitArchived("manual", { initialManual: true })}
        >
          直接手动填写
        </Button>
        <Button
          variant={parsedArchived.titles.length > 1 ? "outline" : "default"}
          disabled={parsedArchived.titles.length === 0}
          onClick={() => submitArchived("manual")}
        >
          {parsedArchived.titles.length > 1
            ? `逐款确认（${parsedArchived.titles.length}）`
            : "联网匹配并添加"}
        </Button>
        {parsedArchived.titles.length > 1 ? (
          <Button onClick={() => submitArchived("automatic")}>
            一键导入（{parsedArchived.titles.length}）
          </Button>
        ) : null}
      </footer>
    </>
  );
}
