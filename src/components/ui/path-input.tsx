import { useEffect, useRef, useState, type ReactNode } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Button } from "./button";
import { Input } from "./input";
import { useTranslate } from "@/lib/i18n";

/** A path can be typed, pasted, or selected with the native file dialog; `actions` adds caller-owned buttons after the pickers. */
export function PathInput({ label, value, onChange, kind, disabled = false, actions }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  kind: "file" | "directory" | "either";
  disabled?: boolean;
  actions?: ReactNode;
}) {
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 原生对话框的标题、筛选器名字和按钮文字都是组件自带的展示文案，
  // 因此在这里取 t()；label 本身由调用方传入，保持不翻译。
  const t = useTranslate();
  const pending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  async function pick(directory: boolean) {
    if (disabled || pending.current) return;
    pending.current = true;
    setPicking(true); setError(null);
    try {
      const path = await open({
        // 中文里「选择可执行文件文件」会重复，所以按 label 是否已带「文件/文件夹」
        // 后缀选不同的模板；英文两种模板都自然，不必做这层判断。
        title: directory ? t("ui.chooseFolderTitle", { label }) : t("ui.chooseFileTitle", { label }),
        multiple: false,
        directory,
        defaultPath: value.trim() || undefined,
        filters: !directory && kind === "file" ? [{ name: t("ui.fileFilter"), extensions: ["exe", "bat", "cmd"] }] : undefined,
      });
      if (mounted.current && typeof path === "string") onChange(path);
    } catch (cause) {
      if (mounted.current) setError(typeof cause === "string" ? cause : cause instanceof Error ? cause.message : String(cause));
    } finally {
      pending.current = false;
      if (mounted.current) setPicking(false);
    }
  }

  return <div className="flex min-w-0 flex-col gap-1.5">
    <div className="flex min-w-0 items-center gap-2">
      <Input aria-label={label} value={value} disabled={disabled || picking}
        onChange={event => { setError(null); onChange(event.target.value); }} className="min-w-0 flex-1" />
      {kind !== "directory" ? <Button variant="outline" size="sm" disabled={disabled || picking}
        aria-label={t("ui.chooseFileTitle", { label })} onClick={() => void pick(false)}>{t("ui.chooseFile")}</Button> : null}
      {kind !== "file" ? <Button variant="outline" size="sm" disabled={disabled || picking}
        aria-label={t("ui.chooseFolderTitle", { label })} onClick={() => void pick(true)}>{t("ui.chooseFolder")}</Button> : null}
      {actions}
    </div>
    {error ? <span role="alert" className="text-xs text-destructive">{error}</span> : null}
  </div>;
}
