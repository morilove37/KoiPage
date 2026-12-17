import { useTranslate } from "@/lib/i18n";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { errorMessage } from "@/features/io/io";
import { invoke } from "@/lib/logging";
import { hotkeyGet, hotkeySet } from './hotkey-api';
import type { HotkeySettings } from './hotkey-api';

interface SingleHotkeyRowProps {
  title: string;
  description: string;
  placeholder: string;
  ariaLabel: string;
  value: HotkeySettings | null;
  draft: string;
  pending: 'save' | 'disable' | null;
  error: string | null;
  onDraftChange: (value: string) => void;
  onResetDraft: () => void;
  onSave: (enabled: boolean) => void;
}

function SingleHotkeyRow({
  title,
  description,
  placeholder,
  ariaLabel,
  value,
  draft,
  pending,
  error,
  onDraftChange,
  onResetDraft,
  onSave,
}: SingleHotkeyRowProps) {
  const t = useTranslate();
  const busy = pending !== null;
  const changed = value !== null && draft !== value.spec;

  return (
    <div data-tip-editor="" className="flex flex-col gap-3">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold">{title}</h3>
          <span role="status" className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
            {!value ? (error ? t("hotkeySettings.couldNotLoad") : t("recentPlayHistory.loading")) : value.error ? t("hotkeySettings.registrationFailed") : value.enabled ? t("common.enabled") : t("hotkeySettings.disabled")}
          </span>
          {changed && <span className="text-xs text-muted-foreground">{t("tags.unsaved")}</span>}
        </div>
        <p className="mt-1 text-xs text-muted-foreground" data-setting-tip="description">{description}</p>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-full max-w-56">
          <Field label={t("hotkeySettings.hotkey")}>
            <Input
              aria-label={ariaLabel}
              value={draft}
              placeholder={placeholder}
              disabled={busy || !value}
              onChange={event => onDraftChange(event.target.value)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Enter' && draft.trim() && !busy && value) {
                  event.preventDefault();
                  onSave(true);
                }
              }}
            />
          </Field>
        </div>
        <Button size="sm" loading={pending === 'save'} disabled={busy || !value || !draft.trim()} onClick={() => onSave(true)}>
          {value?.enabled ? t("hotkeySettings.saveHotkey") : t("hotkeySettings.enableAndSave")}
        </Button>
        {changed && value && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={onResetDraft}>{t("hotkeySettings.discardChanges")}</Button>
        )}
        {value?.enabled ? (
          <Button size="sm" variant="outline" loading={pending === 'disable'} disabled={busy} onClick={() => onSave(false)}>{t("hotkeySettings.disable")}</Button>
        ) : null}
      </div>
      <div className="text-xs text-muted-foreground" data-setting-tip="">{t("hotkeySettings.forExample")} <kbd className="rounded border border-border bg-muted px-1.5 py-0.5">{placeholder}</kbd>{t("hotkeySettings.pressEnterToSaveAndEnable")} </div>
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}

interface BossKeySettings extends HotkeySettings {
  hideGame: boolean;
  muteAudio: boolean;
  active: boolean;
}

/**
 * 全局快捷键 — summon the manager while a game is fullscreen, in-game screenshot capture, and Boss Key.
 */
export function HotkeySettingsPanel() {
  const t = useTranslate();
  const [value, setValue] = useState<HotkeySettings | null>(null);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState<'save' | 'disable' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [shotValue, setShotValue] = useState<HotkeySettings | null>(null);
  const [shotDraft, setShotDraft] = useState('');
  const [shotPending, setShotPending] = useState<'save' | 'disable' | null>(null);
  const [shotError, setShotError] = useState<string | null>(null);

  const [bossValue, setBossValue] = useState<BossKeySettings | null>(null);
  const [bossDraft, setBossDraft] = useState('');
  const [bossHideGame, setBossHideGame] = useState(true);
  const [bossMuteAudio, setBossMuteAudio] = useState(true);
  const [bossPending, setBossPending] = useState<'save' | 'disable' | null>(null);
  const [bossError, setBossError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void hotkeyGet()
      .then(settings => { if (alive) { setValue(settings); setDraft(settings.spec); setError(settings.error); } })
      .catch(cause => { if (alive) setError(errorMessage(cause)); });
    void invoke<HotkeySettings>('screenshot_hotkey_get')
      .then(settings => { if (alive) { setShotValue(settings); setShotDraft(settings.spec); setShotError(settings.error); } })
      .catch(cause => { if (alive) setShotError(errorMessage(cause)); });
    void invoke<BossKeySettings>('boss_key_get')
      .then(settings => {
        if (alive) {
          setBossValue(settings);
          setBossDraft(settings.spec);
          setBossHideGame(settings.hideGame);
          setBossMuteAudio(settings.muteAudio);
          setBossError(settings.error);
        }
      })
      .catch(cause => { if (alive) setBossError(errorMessage(cause)); });
    return () => { alive = false; };
  }, []);

  async function saveWake(enabled: boolean) {
    setPending(enabled ? 'save' : 'disable');
    setError(null);
    try {
      const settings = await hotkeySet(enabled, enabled ? draft.trim() : value?.spec ?? draft);
      setValue(settings);
      setDraft(settings.spec);
      if (settings.error) setError(settings.error);
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(null); }
  }

  async function saveShot(enabled: boolean) {
    setShotPending(enabled ? 'save' : 'disable');
    setShotError(null);
    try {
      const settings = await invoke<HotkeySettings>('screenshot_hotkey_set', {
        enabled,
        spec: enabled ? shotDraft.trim() : shotValue?.spec ?? shotDraft,
      });
      setShotValue(settings);
      setShotDraft(settings.spec);
      if (settings.error) setShotError(settings.error);
    } catch (cause) { setShotError(errorMessage(cause)); }
    finally { setShotPending(null); }
  }

  async function saveBoss(enabled: boolean, hideGame = bossHideGame, muteAudio = bossMuteAudio) {
    setBossPending(enabled ? 'save' : 'disable');
    setBossError(null);
    try {
      const settings = await invoke<BossKeySettings>('boss_key_set', {
        enabled,
        spec: enabled ? bossDraft.trim() : bossValue?.spec ?? bossDraft,
        hideGame,
        muteAudio,
      });
      setBossValue(settings);
      setBossDraft(settings.spec);
      setBossHideGame(settings.hideGame);
      setBossMuteAudio(settings.muteAudio);
      if (settings.error) setBossError(settings.error);
    } catch (cause) { setBossError(errorMessage(cause)); }
    finally { setBossPending(null); }
  }

  return (
    <div className="space-y-6">
      <SingleHotkeyRow
        title={t("hotkeySettings.globalToggleShortcut")}
        description={t("hotkeySettings.showTheMainWindowOrMinimize")}
        placeholder="Alt+Shift+K"
        ariaLabel={t("hotkeySettings.globalShortcut")}
        value={value}
        draft={draft}
        pending={pending}
        error={error}
        onDraftChange={setDraft}
        onResetDraft={() => {
          if (!value) return;
          setDraft(value.spec);
          setError(value.error);
        }}
        onSave={(enabled) => void saveWake(enabled)}
      />

      <div className="border-t border-border pt-5">
        <SingleHotkeyRow
          title={t("hotkeySettings.inGameScreenshotShortcut")}
          description={t("hotkeySettings.whenPlayingAGameLaunchedBy")}
          placeholder="Alt+Shift+S"
          ariaLabel={t("hotkeySettings.inGameScreenshotShortcut")}
          value={shotValue}
          draft={shotDraft}
          pending={shotPending}
          error={shotError}
          onDraftChange={setShotDraft}
          onResetDraft={() => {
            if (!shotValue) return;
            setShotDraft(shotValue.spec);
            setShotError(shotValue.error);
          }}
          onSave={(enabled) => void saveShot(enabled)}
        />
      </div>

      <div className="space-y-3 border-t border-border pt-5">
        <SingleHotkeyRow
          title={t("bossKey.title")}
          description={t("bossKey.description")}
          placeholder="Alt+Shift+B"
          ariaLabel={t("bossKey.title")}
          value={bossValue}
          draft={bossDraft}
          pending={bossPending}
          error={bossError}
          onDraftChange={setBossDraft}
          onResetDraft={() => {
            if (!bossValue) return;
            setBossDraft(bossValue.spec);
            setBossError(bossValue.error);
          }}
          onSave={(enabled) => void saveBoss(enabled)}
        />
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              className="size-3.5 accent-primary"
              checked={bossHideGame}
              disabled={bossPending !== null || !bossValue}
              onChange={(event) => {
                const next = event.target.checked;
                setBossHideGame(next);
                if (bossValue) void saveBoss(bossValue.enabled, next, bossMuteAudio);
              }}
            />
            <span>{t("bossKey.hideGame")}</span>
          </label>
          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              className="size-3.5 accent-primary"
              checked={bossMuteAudio}
              disabled={bossPending !== null || !bossValue}
              onChange={(event) => {
                const next = event.target.checked;
                setBossMuteAudio(next);
                if (bossValue) void saveBoss(bossValue.enabled, bossHideGame, next);
              }}
            />
            <span>{t("bossKey.muteAudio")}</span>
          </label>
        </div>
      </div>
    </div>
  );
}
