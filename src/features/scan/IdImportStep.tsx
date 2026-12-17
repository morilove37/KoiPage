import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Field, Input } from "@/components/ui/input";
import { LabeledSelect } from "@/components/ui/select";
import {
  parseTwodfanId,
  parseVndbId,
  type ExistingIdMatch,
  type MetadataIdLookup,
} from "@/features/metadata/id-lookup";
import { cn } from "@/lib/utils";
import { GAME_STATUSES, GAME_STATUS_LABELS, type GameStatus } from "@/types/game";

import { baseName, formatSize } from "./types";
import type { useScanImport } from "./useScanImport";

type Props = Pick<
  ReturnType<typeof useScanImport>,
  | "busy"
  | "error"
  | "setError"
  | "idVndbText"
  | "setIdVndbText"
  | "idTwodfanText"
  | "setIdTwodfanText"
  | "idTargetKind"
  | "setIdTargetKind"
  | "idStatus"
  | "setIdStatus"
  | "idCandidate"
  | "idExePath"
  | "setIdExePath"
  | "idInspecting"
  | "pickIdExecutable"
  | "clearIdExecutable"
  | "onClose"
  | "submitById"
> & {
  parsedIdLookup: MetadataIdLookup | null;
  existingIdMatches: ExistingIdMatch[];
};

export function IdImportStep({
  busy,
  error,
  setError,
  idVndbText,
  setIdVndbText,
  idTwodfanText,
  setIdTwodfanText,
  idTargetKind,
  setIdTargetKind,
  idStatus,
  setIdStatus,
  idCandidate,
  idExePath,
  setIdExePath,
  idInspecting,
  pickIdExecutable,
  clearIdExecutable,
  onClose,
  submitById,
  parsedIdLookup,
  existingIdMatches,
}: Props) {
  const parsedVndb = parseVndbId(idVndbText);
  const parsedTwodfan = parseTwodfanId(idTwodfanText);
  const hasFormatError = Boolean(parsedVndb.error || parsedTwodfan.error);
  const exeOptions = idCandidate
    ? idExePath && !idCandidate.exePaths.includes(idExePath)
      ? [idExePath, ...idCandidate.exePaths]
      : idCandidate.exePaths
    : [];
  const localInvalid =
    idTargetKind === "local" && (!idCandidate || !idExePath || idCandidate.alreadyImported);
  const canSubmit = !busy && !hasFormatError && parsedIdLookup !== null && !localInvalid;

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        submitById();
      }}
    >
      {error ? (
        <div className="border-b border-border bg-destructive/10 px-5 py-2 text-xs text-destructive">
          {error}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
        <p className="rounded-xl border border-border bg-muted/30 px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground">
          某些作品中文译名搜索不易命中时，可直接填写 VNDB ID 或 2DFan ID（支持粘贴作品链接）精准抓取资料。同时填写两个 ID 会自动合并两站资料并双向绑定。
        </p>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <Field
              label="VNDB ID / 链接"
              hint={
                parsedVndb.error
                  ? undefined
                  : parsedVndb.id
                    ? `已识别为 ${parsedVndb.id}`
                    : "支持 v17、17 或 https://vndb.org/v17"
              }
            >
              <Input
                value={idVndbText}
                onChange={(event) => {
                  setError(null);
                  setIdVndbText(event.target.value);
                }}
                placeholder="例如：v17 或 https://vndb.org/v17"
                spellCheck={false}
                disabled={busy}
                autoFocus
              />
            </Field>
            {parsedVndb.error ? (
              <p className="text-xs text-destructive">{parsedVndb.error}</p>
            ) : null}
          </div>

          <div className="flex flex-col gap-1">
            <Field
              label="2DFan ID / 链接"
              hint={
                parsedTwodfan.error
                  ? undefined
                  : parsedTwodfan.id
                    ? `已识别为 ${parsedTwodfan.id}`
                    : "支持 21 或 https://2dfan.com/subjects/21"
              }
            >
              <Input
                value={idTwodfanText}
                onChange={(event) => {
                  setError(null);
                  setIdTwodfanText(event.target.value);
                }}
                placeholder="例如：21 或 https://2dfan.com/subjects/21"
                spellCheck={false}
                disabled={busy}
              />
            </Field>
            {parsedTwodfan.error ? (
              <p className="text-xs text-destructive">{parsedTwodfan.error}</p>
            ) : null}
          </div>
        </div>

        {existingIdMatches.length > 0 ? (
          <p
            role="status"
            className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-700 dark:text-amber-300"
          >
            游戏库中已有相同 ID 记录：
            {existingIdMatches
              .slice(0, 5)
              .map((match) => `${match.title}（${match.reasons.join("、")}）`)
              .join("；")}
            {existingIdMatches.length > 5 ? ` 等 ${existingIdMatches.length} 部` : ""}
            （如确认需要仍可继续添加）。
          </p>
        ) : null}

        <div className="space-y-2.5">
          <span className="block text-xs font-medium text-muted-foreground">入库方式</span>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {(
              [
                {
                  kind: "archived" as const,
                  title: "已归档（无游戏文件）",
                  desc: "无需本地文件，自动标记为已卸载 / 已归档。",
                },
                {
                  kind: "local" as const,
                  title: "本地游戏（关联启动文件）",
                  desc: "选择本地游戏目录中的 .exe / .bat / .cmd。",
                },
              ] as const
            ).map((option) => {
              const active = idTargetKind === option.kind;
              return (
                <button
                  key={option.kind}
                  type="button"
                  disabled={busy}
                  aria-pressed={active}
                  onClick={() => {
                    setError(null);
                    setIdTargetKind(option.kind);
                  }}
                  className={cn(
                    "rounded-xl border px-3.5 py-2.5 text-left transition-colors",
                    active
                      ? "border-primary bg-primary/5"
                      : "border-border bg-muted/20 hover:border-primary/50 hover:bg-accent/50",
                  )}
                >
                  <strong className="block text-sm font-medium">{option.title}</strong>
                  <span className="mt-0.5 block text-xs text-muted-foreground">{option.desc}</span>
                </button>
              );
            })}
          </div>
        </div>

        {idTargetKind === "archived" ? (
          <div className="flex flex-wrap items-end gap-3">
            <LabeledSelect<GameStatus>
              label="游玩状态"
              className="w-40"
              value={idStatus}
              onValueChange={setIdStatus}
              disabled={busy}
              options={GAME_STATUSES.map((status) => ({
                value: status,
                label: GAME_STATUS_LABELS[status],
              }))}
            />
            <span className="pb-2 text-xs text-muted-foreground">
              确认获取资料时也可再次调整游玩状态。
            </span>
          </div>
        ) : (
          <div className="space-y-3 rounded-xl border border-border bg-muted/20 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-muted-foreground">启动程序</p>
                <p className="mt-0.5 truncate text-xs text-muted-foreground">
                  {idCandidate
                    ? idCandidate.folderPath
                    : "尚未选择本地启动文件（.exe / .bat / .cmd）"}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                {idCandidate ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={clearIdExecutable}
                  >
                    清除
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  loading={idInspecting}
                  disabled={busy}
                  onClick={() => void pickIdExecutable()}
                >
                  {idCandidate ? "重新选择…" : "选择启动程序…"}
                </Button>
              </div>
            </div>

            {idCandidate ? (
              <div className="space-y-2 border-t border-border pt-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-muted-foreground">目录大小：{formatSize(idCandidate.sizeBytes)}</span>
                  {idCandidate.coverPath ? (
                    <span className="truncate text-muted-foreground" title={idCandidate.coverPath}>
                      本地封面：{baseName(idCandidate.coverPath)}
                    </span>
                  ) : null}
                  {idCandidate.alreadyImported ? (
                    <Badge variant="secondary">该目录已在游戏库中</Badge>
                  ) : null}
                </div>

                {exeOptions.length > 0 ? (
                  <LabeledSelect<string>
                    label="确认启动程序"
                    size="sm"
                    className="max-w-xs"
                    value={idExePath ?? ""}
                    onValueChange={setIdExePath}
                    disabled={busy}
                    options={exeOptions.map((option) => ({
                      value: option,
                      label: baseName(option),
                    }))}
                  />
                ) : (
                  <p className="text-destructive">该目录中没有可用的启动程序。</p>
                )}

                {idCandidate.alreadyImported ? (
                  <p className="text-destructive">
                    该目录已导入游戏库，请更换目录，或在对应游戏详情页点击「联网获取资料」按 ID 匹配。
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-muted/20 px-5 py-4">
        <span className="mr-auto text-xs text-muted-foreground">
          批量按 ID 导入已归档游戏，也可在「已归档」页每行粘贴链接或 ID。
        </span>
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
          取消
        </Button>
        <Button type="submit" disabled={!canSubmit}>
          获取资料并添加
        </Button>
      </footer>
    </form>
  );
}
