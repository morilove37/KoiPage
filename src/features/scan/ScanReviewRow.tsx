import { GeometryIcon } from "@/components/ui/geometry-icon";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";

import { baseName, formatSize, type ScanCandidate } from "./types";
import type { useScanImport } from "./useScanImport";
import type { initialRow } from "./useScanImport";

type Props = Pick<ReturnType<typeof useScanImport>,
  "automatic" | "toggleOne" | "busy" | "setRowTitle" | "setRowExe" | "updateIgnored"
  | "duplicates" | "setRows"
> & { candidate: ScanCandidate; row: ReturnType<typeof initialRow>; rowId: string };

export function ScanReviewRow({
  candidate, row, rowId: key, automatic, toggleOne, busy, setRowTitle, setRowExe, updateIgnored,
  duplicates, setRows,
}: Props) {
  return (
    <li
      className={cn(
        "flex gap-3 px-5 py-4",
        automatic && row.checked && "bg-primary/5",
        candidate.alreadyImported && "bg-muted/40",
      )}
    >
      {!automatic && <input
        type="checkbox"
        className="mt-1 size-4 shrink-0 accent-[hsl(var(--primary))]"
        checked={row.selected}
        onChange={() => toggleOne(key)}
        disabled={busy || candidate.alreadyImported}
        aria-label={`导入 ${row.title}`}
      />}
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">游戏名</span>
          <Input
            className="h-9 min-w-0 flex-1 text-sm font-semibold"
            placeholder="请输入游戏名"
            aria-invalid={row.selected && !row.title.trim()}
            value={row.title}
            onChange={(event) => setRowTitle(key, event.target.value)}
            disabled={busy}
            aria-label="游戏名"
          />
          {candidate.alreadyImported ? (
            <Badge variant="secondary" className="shrink-0">
              已导入
            </Badge>
          ) : null}
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {formatSize(candidate.sizeBytes)}
          </span>
        </div>

        <p
          className="break-all text-xs text-muted-foreground"
          title={candidate.folderPath}
        >
          {candidate.folderPath}
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">启动程序</span>
          {candidate.exePaths.length > 0 ? (
            <Select
              size="sm"
              aria-label="启动程序"
              className="w-56 max-w-xs"
              value={row.exePath ?? ""}
              onValueChange={(next) => setRowExe(key, next)}
              disabled={busy}
              options={candidate.exePaths.map((exePath) => ({
                value: exePath,
                label: baseName(exePath),
              }))}
            />
          ) : (
            <span className="text-xs text-destructive">未找到启动文件</span>
          )}
          {!automatic && row.exePath ? (
            <Button variant="ghost" size="sm" disabled={busy}
              title={`以后扫描时略过 ${baseName(row.exePath)}`}
              onClick={() => { if (row.exePath) void updateIgnored(row.exePath, candidate); }}>
              标记为非游戏
            </Button>
          ) : null}
          {candidate.coverPath && <span className="truncate text-xs text-muted-foreground" title={candidate.coverPath}>封面：{baseName(candidate.coverPath)}</span>}
        </div>
        {row.selected && duplicates.has(row.title.trim().toLowerCase()) && (
          <p className="text-xs text-amber-700 dark:text-amber-400">所选游戏中有同名项，请检查是否选中了补丁或重复目录。</p>
        )}
        {row.selected && !row.title.trim() && <p className="text-xs text-destructive">请填写游戏名</p>}
        {row.exePath && /\.(bat|cmd)$/i.test(row.exePath) && <p className="text-xs text-muted-foreground">脚本启动后立即退出时，可能无法统计游玩时长。</p>}
      </div>
      {automatic && <Button size="sm" className="self-center" variant={row.checked ? "ghost" : "outline"}
        disabled={busy || !row.title.trim() || !row.exePath} aria-pressed={row.checked}
        onClick={() => setRows(previous => ({ ...previous, [key]: { ...previous[key], checked: !previous[key].checked } }))}>
        {row.checked && <GeometryIcon name="check" />}{row.checked ? "已核对" : "确认无误"}
      </Button>}
    </li>
  );
}
