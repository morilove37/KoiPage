import { GeometryIcon } from "@/components/ui/geometry-icon";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { baseName } from "./types";
import type { useScanImport } from "./useScanImport";

type Props = Pick<ReturnType<typeof useScanImport>,
  "scanning" | "busy" | "pickExecutables" | "pickDirectory" | "defaultPath" | "rootPath" | "setRootPath"
  | "maxDepth" | "setMaxDepth" | "runScan" | "roots" | "runScanAll" | "cancelScan"
>;

export function ScanSourceStep({
  scanning, busy, pickExecutables, pickDirectory, defaultPath, rootPath, setRootPath, maxDepth,
  setMaxDepth, runScan, roots, runScanAll, cancelScan,
}: Props) {
  return (
    <div className="flex grow flex-col gap-5 p-5">
      <div className="grid flex-1 gap-3 sm:grid-cols-2">
        {(["play", "folder"] as const).map(icon => (
          <button type="button" key={icon} disabled={busy}
            onClick={icon === "play" ? pickExecutables : pickDirectory}
            className="group flex items-center justify-center gap-4 sm:flex-col sm:text-center rounded-xl border border-border bg-muted/20 p-5 text-left transition-colors hover:border-primary hover:bg-primary/5 focus-visible:ring-2 focus-visible:ring-primary">
            <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary group-hover:bg-primary group-hover:text-primary-foreground"><GeometryIcon name={icon} className="size-6" /></span>
            <span><strong className="block text-base">{icon === "play" ? "选择启动文件" : "扫描文件夹"}</strong>
            <span className="mt-1 block text-xs text-muted-foreground">{icon === "play" ? "可多选 .exe、.bat 或 .cmd" : "自动查找子目录中的游戏"}</span></span>
          </button>
        ))}
      </div>
      <details data-disclosure open={!!defaultPath}>
        <summary className="mb-2 cursor-pointer text-xs text-muted-foreground">手动输入路径与扫描深度</summary>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-1 flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">根目录</span>
          <Input
            value={rootPath}
            placeholder="尚未选择目录"
            spellCheck={false}
            onChange={(event) => setRootPath(event.target.value)}
            disabled={busy}
          />
        </label>
        <label className="flex w-24 flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">深度</span>
          <Input
            type="number"
            min={1}
            max={64}
            value={maxDepth}
            onChange={(event) => {
              const parsed = Number.parseInt(event.target.value, 10);
              setMaxDepth(Number.isFinite(parsed) ? Math.min(64, Math.max(1, parsed)) : 1);
            }}
            disabled={busy}
          />
        </label>
        <Button
          onClick={() => void runScan(rootPath, maxDepth)}
          loading={scanning}
          disabled={busy || rootPath.trim().length === 0}
        >
          开始扫描
        </Button>
      </div>

      </details>
      {roots.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">已启用的扫描根目录</span>
          {roots.map((root) => (
            <button
              key={root.path}
              type="button"
              className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground disabled:opacity-50"
              title={`${root.path}（深度 ${root.maxDepth}）`}
              disabled={busy}
              onClick={() => {
                setRootPath(root.path);
                setMaxDepth(root.maxDepth);
                void runScan(root.path, root.maxDepth);
              }}
            >
              {baseName(root.path)}
            </button>
          ))}
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void runScanAll()}>
            一键扫描全部已启用根目录（{roots.length}）
          </Button>
        </div>
      ) : null}
      {scanning ? (
        <div className="flex items-center gap-3 text-xs text-muted-foreground" role="status" aria-live="polite">
          <span>正在扫描…</span>
          <Button size="sm" variant="outline" onClick={cancelScan}>取消扫描</Button>
        </div>
      ) : null}
    </div>
  );
}
