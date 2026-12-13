import { useTranslate } from "@/lib/i18n";
/**
 * The prompt shown when the window's close button is pressed.
 *
 * Rust intercepts `CloseRequested` and emits `close-requested` (see
 * `lib.rs`); this component answers it: a stored preference acts immediately,
 * otherwise the user chooses between hiding to the tray and quitting.
 */

import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { settingsGet, settingsSet } from "@/lib/db";

import { CLOSE_BEHAVIOR_KEY, normalizeCloseBehavior } from "./close-behavior";

export function CloseBehaviorDialog() {
  const t = useTranslate();
  const [open, setOpen] = useState(false);
  const [remember, setRemember] = useState(false);
  const [pending, setPending] = useState<"tray" | "exit" | null>(null);
  const busy = pending !== null;
  const [error, setError] = useState<string | null>(null);
  const [runningCount, setRunningCount] = useState(0);

  useEffect(() => {
    let unlisten: UnlistenFn | null = null;
    let quitUnlisten: UnlistenFn | null = null;
    let cancelled = false;

    void listen("close-requested", () => {
      void (async () => {
        try {
          const behavior = normalizeCloseBehavior(await settingsGet(CLOSE_BEHAVIOR_KEY));
          if (behavior === "tray") {
            await invoke("app_hide_to_tray");
            return;
          }
          if (behavior === "exit") {
            const count = await invoke<number>('manager_running_count');
            if (count > 0) {
              if (!cancelled) { setRunningCount(count); setRemember(false); setError(null); setOpen(true); }
              return;
            }
            await invoke("app_quit");
            return;
          }
        } catch (cause) {
          // Reading the setting failed: fall through to the prompt so the user
          // can still decide instead of the close button doing nothing.
          console.warn("[window] close behaviour:", cause);
        }
        if (!cancelled) {
          setRunningCount(await invoke<number>('manager_running_count').catch(() => 0));
          setRemember(false);
          setError(null);
          setOpen(true);
        }
      })();
    })
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch((cause) => console.warn("[window] close listener:", cause));

    void listen('quit-requested', () => {
      void invoke<number>('manager_running_count').then(async count => {
        if (cancelled) return;
        if (count === 0) { await invoke('app_quit'); return; }
        setRunningCount(count); setRemember(false); setError(null); setOpen(true);
      }).catch(cause => { if (!cancelled) { setError(String(cause)); setOpen(true); } });
    }).then(stop => { if (cancelled) stop(); else quitUnlisten = stop; }).catch(cause => console.warn('[window] quit listener:', cause));

    return () => {
      cancelled = true;
      unlisten?.();
      quitUnlisten?.();
    };
  }, []);

  async function choose(behavior: "tray" | "exit") {
    if (busy) return;
    setPending(behavior);
    setError(null);
    try {
      if (remember) {
        // The chosen action wins even if persisting the preference fails.
        await settingsSet(CLOSE_BEHAVIOR_KEY, behavior).catch(() => {});
      }
      setOpen(false);
      await invoke(behavior === "tray" ? "app_hide_to_tray" : "app_quit");
    } catch (cause) {
      setError(typeof cause === "string" ? cause : String(cause));
      setOpen(true);
    } finally {
      setPending(null);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!busy) setOpen(false);
      }}
      title={t("closeBehavior.closeKoiPage")}
      description={t("closeBehavior.changeThisLaterInSettingsWindow")}
      className="max-w-md"
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
          <Button variant="outline" disabled={busy} loading={pending === "exit"} onClick={() => void choose("exit")}>{runningCount ? t("closeBehavior.savePlaytimeAndExit") : t("closeBehavior.exit")}</Button>
          <Button disabled={busy} loading={pending === "tray"} onClick={() => void choose("tray")}>{t("closeBehavior.minimizeToTray")}</Button>
        </>
      }
    >
      <div className="space-y-3 text-sm leading-relaxed text-muted-foreground">
        {runningCount > 0 ? <p className="rounded-md border border-primary/40 bg-primary/10 p-3">{runningCount} {t("closeBehavior.gamesRunningMinimizeToKeepTracking")}</p> : null}
        <dl className="divide-y divide-border rounded-xl border border-border bg-muted/30">
          <div className="p-3">
            <dt className="font-medium text-foreground">{t("closeBehavior.minimizeToTray")}</dt>
            <dd className="mt-1 text-xs leading-5">{t("closeBehavior.koipageStaysOpenInTheBackground")}</dd>
          </div>
          <div className="p-3">
            <dt className="font-medium text-foreground">{runningCount ? t("closeBehavior.savePlaytimeAndExit") : t("closeBehavior.exit")}</dt>
            <dd className="mt-1 text-xs leading-5">{runningCount ? t("closeBehavior.savePlaytimeAndExitKoiPageGames") : t("closeBehavior.exitKoiPageAndRemoveItsTray")}</dd>
          </div>
        </dl>
        <label className="flex w-full cursor-pointer items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={remember}
            disabled={busy}
            onChange={(event) => setRemember(event.target.checked)}
            className="h-4 w-4 accent-[hsl(var(--primary))]"
          />{t("closeBehavior.rememberMyChoiceAndDonT")} </label>
        {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
      </div>
    </Dialog>
  );
}
