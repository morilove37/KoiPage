import { GeometryIcon } from "@/components/ui/geometry-icon";

import { Button } from "@/components/ui/button";
import { Tabs } from "@/components/ui/tabs";
import { useNavigate } from "react-router-dom";

import { rowKey, initialRow, type ScanDialogProps } from "./useScanImport";
import { ArchivedImportStep } from "./ArchivedImportStep";
import { IdImportStep } from "./IdImportStep";
import { ScanSourceStep } from "./ScanSourceStep";
import { ScanReviewRow } from "./ScanReviewRow";
import { useScanImport } from "./useScanImport";

/**
 * Scan-and-import dialog.
 *
 * Flow: choose one or more executables, or scan a root directory -> group by
 * the executable's parent directory -> confirm one executable and one title per
 * game -> prepare drafts. A game is only saved after the metadata/manual step.
 *
 * The dialog renders as an overlay rather than a portal so it works without an
 * extra dependency; `onClose` is called for both cancel and success, while
 * `onConfirmed` only prepares the next step, without writing to the database.
 */

export type { ScanDialogProps } from "./useScanImport";

export default function ScanDialog(props: ScanDialogProps) {
  const navigate = useNavigate();
  const {
    isOpen, selectableKeys, rows, busy, onClose, tab, reviewing, automatic, restart, setError,
    setTab, error, archivedStatus, setArchivedStatus, archivedText, setArchivedText,
    parsedArchived, existingMatches, submitArchived, idVndbText, setIdVndbText,
    idTwodfanText, setIdTwodfanText, idTargetKind, setIdTargetKind, idStatus, setIdStatus,
    idCandidate, idExePath, setIdExePath, idInspecting, pickIdExecutable, clearIdExecutable,
    parsedIdLookup, existingIdMatches, submitById, scanning, pickExecutables, pickDirectory,
    defaultPath, rootPath, setRootPath, maxDepth, setMaxDepth, runScan, roots, notice,
    runScanAll, cancelScan, confirmAllSafe, safePending,
    selectedKeys, candidates, ignoredPaths, toggleIgnoredList, setAll, updateIgnored, toggleOne,
    setRowTitle, setRowExe, duplicates, setRows, pending, invalid, setBatch, batch, runImport,
    scanFolderTipDialog,
  } = useScanImport(props);

  if (!isOpen) return null;

  const allSelectableSelected =
    selectableKeys.length > 0 && selectableKeys.every((key) => rows[key]?.selected);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/35 backdrop-blur-[3px] p-4"
      role="dialog"
      aria-modal="true"
      aria-label="添加游戏"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div className="flex h-[min(42.75rem,90vh)] max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-2xl">
        <header className="flex shrink-0 items-center gap-3 px-5 pt-5 pb-2">
          {tab === "local" && reviewing && !automatic && <Button variant="ghost" size="sm" disabled={busy} onClick={restart} title="清空本次选择，重新选取文件" aria-label="重新选择文件"><GeometryIcon name="arrow-left" /></Button>}
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold">
              {tab === "archived"
                ? "添加已归档游戏"
                : tab === "by-id"
                  ? "按 ID 添加游戏"
                  : automatic
                    ? "批量核对"
                    : reviewing
                      ? "核对游戏信息"
                      : "添加游戏"}
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              {tab === "archived"
                ? "无需本地文件，添加后自动标记为已归档。"
                : tab === "by-id"
                  ? "输入 VNDB 或 2DFan 的条目 ID 或链接。"
                  : automatic
                    ? "对照文件夹逐行确认游戏名和启动程序。匹配不确定的游戏会留待手动处理。"
                    : reviewing
                      ? "将按游戏名搜索资料。名称有误可直接修改，启动程序请选平时打开游戏的文件。"
                      : "选择游戏的启动文件，或扫描存放多款游戏的文件夹。"}
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={busy} aria-label="关闭"><GeometryIcon name="close" /></Button>
        </header>

        <div className="shrink-0 overflow-x-auto border-b border-border px-5 py-2.5">
          <Tabs
            className="min-w-[24rem]"
            label="添加游戏方式"
            value={tab}
            onValueChange={(next) => {
              if (busy) return;
              setError(null);
              setTab(next === "archived" ? "archived" : next === "by-id" ? "by-id" : "local");
            }}
            items={[
              { value: "local", label: "本地游戏" },
              { value: "archived", label: "已归档（无游戏文件）" },
              { value: "by-id", label: "按 ID 添加" },
            ]}
          />
        </div>

        <div key={tab} className="flex min-h-0 flex-1 flex-col motion-safe:animate-fade-in">
        {tab === "archived" ? (
          <ArchivedImportStep error={error} archivedStatus={archivedStatus} setArchivedStatus={setArchivedStatus}
            archivedText={archivedText} setError={setError} setArchivedText={setArchivedText}
            parsedArchived={parsedArchived} existingMatches={existingMatches} onClose={onClose}
            submitArchived={submitArchived} />
        ) : tab === "by-id" ? (
          <IdImportStep
            busy={busy}
            error={error}
            setError={setError}
            idVndbText={idVndbText}
            setIdVndbText={setIdVndbText}
            idTwodfanText={idTwodfanText}
            setIdTwodfanText={setIdTwodfanText}
            idTargetKind={idTargetKind}
            setIdTargetKind={setIdTargetKind}
            idStatus={idStatus}
            setIdStatus={setIdStatus}
            idCandidate={idCandidate}
            idExePath={idExePath}
            setIdExePath={setIdExePath}
            idInspecting={idInspecting}
            pickIdExecutable={pickIdExecutable}
            clearIdExecutable={clearIdExecutable}
            onClose={onClose}
            submitById={submitById}
            parsedIdLookup={parsedIdLookup}
            existingIdMatches={existingIdMatches}
          />
        ) : (
          <>
        <div key={automatic ? "batch" : reviewing ? "results" : "source"} className={reviewing || scanning
          ? "min-h-0 flex-1 overflow-y-auto"
          : "flex min-h-0 flex-1 flex-col overflow-y-auto [&>*]:shrink-0"}>
          {!reviewing && !scanning && <ScanSourceStep scanning={scanning} busy={busy} pickExecutables={pickExecutables} pickDirectory={pickDirectory}
            defaultPath={defaultPath} rootPath={rootPath} setRootPath={setRootPath}
            maxDepth={maxDepth} setMaxDepth={setMaxDepth} runScan={runScan} roots={roots}
            runScanAll={runScanAll} cancelScan={cancelScan} />}
          {!reviewing && !scanning ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-5 py-2.5 text-xs text-muted-foreground">
              <span>手里是压缩包？可以先在「实用工具 → 游戏解压」批量解压，解压出的文件夹会自动进入扫描导入。</span>
              <Button size="sm" variant="ghost" onClick={() => { onClose(); navigate("/tools"); }}>
                去解压压缩包
              </Button>
            </div>
          ) : null}
          {/* status */}
          {error ? (
            <div className="border-b border-border bg-destructive/10 px-4 py-2 text-xs text-destructive">
              {error}
            </div>
          ) : null}
          {notice ? (
            <div className="border-b border-border px-4 py-2 text-xs text-muted-foreground">
              {notice}
            </div>
          ) : null}

          {!scanning && !automatic && <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-2 text-xs text-muted-foreground">
            <span>{reviewing ? `已选 ${selectedKeys.length} / ${candidates.length} 款` : "同一文件夹只保留一个启动程序"}</span>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                aria-expanded={ignoredPaths !== null}
                onClick={() => void toggleIgnoredList()}
              >
                {ignoredPaths === null ? "已忽略程序" : "收起已忽略程序"}
              </Button>
              {reviewing && <Button variant="ghost" size="sm" disabled={busy || !selectableKeys.length} onClick={() => setAll(!allSelectableSelected)}>
                {allSelectableSelected ? "清除选择" : "全选"}
              </Button>}
            </div>
          </div>}

          {!automatic && ignoredPaths !== null ? (
            <div className="max-h-36 shrink-0 overflow-y-auto border-b border-border px-4 py-2">
              {ignoredPaths.length === 0 ? (
                <p className="text-xs text-muted-foreground">尚未标记非游戏程序。</p>
              ) : (
                <ul aria-label="已忽略程序" className="divide-y divide-border">
                  {ignoredPaths.map(path => (
                    <li key={path} className="flex items-center justify-between gap-2 py-1">
                      <span className="min-w-0 break-all text-xs" title={path}>{path}</span>
                      <Button variant="ghost" size="sm" className="shrink-0" disabled={busy}
                        aria-label={`取消忽略 ${path}`} onClick={() => void updateIgnored(path)}>
                        取消忽略
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}

          <div>
          {scanning ? (
              <div className="flex flex-col items-center gap-3 px-4 py-10 text-center text-sm text-muted-foreground" role="status" aria-live="polite">
                <span>正在扫描…</span>
                <Button size="sm" variant="outline" onClick={cancelScan}>取消扫描</Button>
              </div>
            ) : !reviewing ? null : (
              <ul className="divide-y divide-border">
                {candidates.map((candidate) => {
                  const key = rowKey(candidate);
                  const row = rows[key] ?? initialRow(candidate);
                  if (automatic && !row.selected) return null;
                  return (
                    <ScanReviewRow key={key} rowId={key} candidate={candidate} row={row} automatic={automatic} toggleOne={toggleOne} busy={busy} setRowTitle={setRowTitle}
                      setRowExe={setRowExe} updateIgnored={updateIgnored} duplicates={duplicates}
                      setRows={setRows} />
                  );
                })}
              </ul>
            )}
          </div>

        </div>
        {reviewing && !scanning && <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 bg-muted/35 px-5 py-3.5">
          <span aria-live="polite" className="mr-auto text-xs text-muted-foreground">
            {automatic ? `已核对 ${selectedKeys.length - pending} / ${selectedKeys.length} 款` : invalid ? "请补全所选游戏的名称和启动程序" : "下一步选择匹配的游戏资料"}
          </span>
          {automatic && safePending > 0 && <Button variant="outline" disabled={busy} onClick={confirmAllSafe}>
            全部确认无误（跳过有冲突/异常项，{safePending}）
          </Button>}
          {selectedKeys.length > 1 && <Button variant="outline" disabled={busy} onClick={() => setBatch(!batch)}>
            {automatic ? "返回选择" : "批量核对"}
          </Button>}
          <Button key={automatic ? "batch" : "manual"} disabled={busy || !selectedKeys.length || invalid || (automatic && pending > 0)}
            onClick={() => runImport(automatic ? "automatic" : "manual")}>
            {automatic ? "开始自动导入" : selectedKeys.length > 1 ? "逐款确认" : "选择游戏资料"}（{selectedKeys.length}）
          </Button>
        </footer>}
          </>
        )}
        </div>
      </div>
      {scanFolderTipDialog}
    </div>
  );
}
