import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { errorMessage } from "@/features/io/io";
import { hotkeyGet, hotkeySet } from './hotkey-api';
import type { HotkeySettings } from './hotkey-api';

/**
 * 全局快捷键 — summon the manager while a game is fullscreen.
 *
 * The shortcut is a native `RegisterHotKey` registration, so it fires even when
 * a game owns the foreground. That also means a combination already claimed by
 * another program cannot be taken: the backend reports it and we show it inline
 * rather than pretending the save worked.
 */
export function HotkeySettingsPanel() {
  const [value, setValue] = useState<HotkeySettings | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void hotkeyGet()
      .then(settings => { if (alive) { setValue(settings); setDraft(settings.spec); } })
      .catch(cause => { if (alive) setError(errorMessage(cause)); });
    return () => { alive = false; };
  }, []);

  async function save(enabled: boolean) {
    setBusy(true); setError(null);
    try {
      const settings = await hotkeySet(enabled, draft);
      setValue(settings);
      setDraft(settings.spec);
      if (settings.error) setError(settings.error);
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); }
  }

  return <div className="flex flex-col gap-3">
    <div>
      <h3 className="text-sm font-semibold">全局快捷键</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        游戏全屏时也能用。按下一次显示主窗口，再按一次收回到托盘。至少需要一个修饰键，避免占用普通按键。
      </p>
    </div>
    <div className="flex flex-wrap items-end gap-2">
      <div className="w-48">
        <Field label="快捷键" hint="例如 Ctrl+Alt+K">
          <Input
            aria-label="全局快捷键"
            value={draft}
            placeholder="Ctrl+Alt+K"
            disabled={busy || !value}
            onChange={event => setDraft(event.target.value)}
          />
        </Field>
      </div>
      <Button size="sm" loading={busy} disabled={!value} onClick={() => void save(true)}>启用并保存</Button>
      {value?.enabled ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void save(false)}>停用</Button> : null}
      <span className="pb-2 text-xs text-muted-foreground">
        {value === null ? '读取中…' : value.enabled ? '已启用' : '未启用'}
      </span>
    </div>
    {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
  </div>;
}
