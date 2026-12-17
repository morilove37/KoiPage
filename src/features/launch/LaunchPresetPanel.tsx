import { useTranslate } from "@/lib/i18n";
import { useToast } from '@/components/Toast';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input, Field } from '@/components/ui/input';
import { PathInput } from '@/components/ui/path-input';
import { Select } from '@/components/ui/select';
import { errorMessage } from '@/features/io/io';
import { emptyPresetSet, launchPresetActivate, launchPresetsGet, launchPresetsSave } from './preset-api';
import type { LaunchPreset, PresetSet } from './preset-api';
import { presetDisplayName, removePresetAt, samePresetSet } from './preset-draft';

const MAX_PRESETS = 24;

/** What the user asked for while the draft still had unsaved edits. */
type PendingChoice = { kind: 'activate'; index: number | null } | { kind: 'remove'; index: number };

/**
 * Several entry points for one game — a patched exe, a windowed build, a
 * `start.bat`. The active preset replaces the paths used at launch; the
 * locale/Magpie/Luna switches stay on the launch profile above.
 *
 * This panel owns its own save button ("保存预设"): the main form's save only
 * covers the executable / arguments / working directory. Switching the active
 * preset or deleting the active one goes straight to the backend, so when the
 * draft differs from the saved list (`dirty`) those actions first ask whether
 * to save the edits, discard them, or cancel — nothing is silently dropped.
 */
export function LaunchPresetPanel({ gameId, exePath }: { gameId: number; exePath: string }) {
  const t = useTranslate();
  const [set, setSet] = useState<PresetSet>(emptyPresetSet);
  /** Last value confirmed by the backend; the draft in `set` is compared against it. */
  const [saved, setSaved] = useState<PresetSet>(emptyPresetSet);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingChoice | null>(null);
  const toast = useToast();
  const dirty = loaded && !samePresetSet(set, saved);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  useEffect(() => {
    let alive = true;
    let request = 0;
    // 重新读取时保留已加载的列表与当前选择，只替换数据，避免面板在保存/切换后闪成未加载态。
    // 本地有未保存草稿时不覆盖草稿（例如别处触发了预设变更事件）。
    const reload = () => {
      const current = ++request;
      void launchPresetsGet(gameId)
        .then(value => {
          if (!alive || current !== request) return;
          if (!dirtyRef.current) { setSet(value); setSaved(value); }
          setLoaded(true);
        })
        .catch(cause => { if (alive && current === request) setError(errorMessage(cause)); });
    };
    const onPresetsChanged = (event: Event) => {
      const detail = (event as CustomEvent<number | undefined>).detail;
      if (detail === undefined || detail === gameId) reload();
    };
    setLoaded(false);
    setPending(null);
    reload();
    window.addEventListener('launch-presets-changed', onPresetsChanged);
    return () => {
      alive = false;
      window.removeEventListener('launch-presets-changed', onPresetsChanged);
    };
  }, [gameId]);

  const blank = (index: number): LaunchPreset => ({ name: t("launchPreset.profile", { count: index + 1 }), exePath: '', launchArgs: '', workdir: '' });

  const update = (index: number, patch: Partial<LaunchPreset>) => {
    setPending(null);
    setSet(current => ({
      ...current,
      presets: current.presets.map((preset, position) => position === index ? { ...preset, ...patch } : preset),
    }));
  };

  /** Persist `next`; returns the saved value, or null when the backend rejected it. */
  async function persist(next: PresetSet, announce = true): Promise<PresetSet | null> {
    setBusy(true); setError(null);
    try {
      const value = await launchPresetsSave(gameId, next);
      setSet(value); setSaved(value); setLoaded(true);
      window.dispatchEvent(new CustomEvent('launch-presets-changed', { detail: gameId }));
      if (announce) toast(t("launchPreset.launchProfileSaved"));
      return value;
    } catch (cause) { setError(errorMessage(cause)); return null; }
    finally { setBusy(false); }
  }

  async function save(next: PresetSet) {
    setPending(null);
    await persist(next);
  }

  /** Ask the backend to activate a preset in the saved list. */
  async function applyActivate(index: number | null) {
    setBusy(true); setError(null);
    try {
      const value = await launchPresetActivate(gameId, index);
      setSet(value); setSaved(value); setLoaded(true);
      window.dispatchEvent(new CustomEvent('launch-presets-changed', { detail: gameId }));
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); }
  }

  function activate(index: number | null) {
    if (!loaded || busy) return;
    if (dirty) { setPending({ kind: 'activate', index }); return; }
    void applyActivate(index);
  }

  function add() {
    if (busy) return;
    if (set.presets.length >= MAX_PRESETS) { setError(t("launchPreset.saveUpToLaunchProfiles", { count: MAX_PRESETS })); return; }
    const preset = blank(set.presets.length);
    if (exePath.trim()) preset.exePath = exePath.trim();
    setPending(null);
    setSet(current => ({ ...current, presets: [...current.presets, preset] }));
  }

  function remove(index: number) {
    if (busy) return;
    // Removing the preset that is in use changes what the next launch runs, so
    // with unsaved edits around it ask first instead of silently dropping them.
    if (dirty && set.active === index) { setPending({ kind: 'remove', index }); return; }
    setPending(null);
    setSet(current => removePresetAt(current, index));
  }

  async function saveAndContinue() {
    const action = pending;
    if (!action || busy) return;
    setPending(null);
    if (action.kind === 'activate') {
      const value = await persist(set, false);
      if (value) await applyActivate(action.index);
    } else {
      await persist(removePresetAt(set, action.index));
    }
  }

  async function discardAndContinue() {
    const action = pending;
    if (!action || busy) return;
    setPending(null);
    if (action.kind === 'activate') {
      // Backend activation works on the saved list; the returned set replaces the draft.
      await applyActivate(action.index);
    } else {
      // Drop the edits, then delete the active preset from the saved baseline as a new draft.
      setSet(removePresetAt(saved, action.index));
    }
  }

  return <section className="space-y-3 border-t border-border pt-4 sm:col-span-2" aria-label={t("launchPreset.launchProfiles")}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h3 className="text-sm font-semibold">{t("launchPreset.launchProfiles")}</h3>
        <p className="mt-1 text-xs text-muted-foreground">{t("launchPreset.saveMultipleLaunchersForThisGame")}</p>
        <p className="mt-1 text-xs text-muted-foreground">{t("launchPreset.savedSeparatelyHint")}</p>
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={!loaded || busy} onClick={add}>{t("launchPreset.addProfile")}</Button>
        <Button size="sm" loading={busy} disabled={!loaded} onClick={() => void save(set)}>{t("launchPreset.savePresets")}</Button>
      </div>
    </div>
    {dirty ? <p className="text-xs font-medium text-amber-600 dark:text-amber-400">{t("launchPreset.unsavedChanges")}</p> : null}
    {pending ? <div role="alertdialog" aria-label={t("launchPreset.unsavedChangesTitle")} className="space-y-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-xs">
      <p className="font-medium">{t("launchPreset.unsavedChangesTitle")}</p>
      <p className="leading-relaxed text-muted-foreground">{t("launchPreset.unsavedChangesDescription")}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" loading={busy} onClick={() => void saveAndContinue()}>{t("launchPreset.saveAndContinue")}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void discardAndContinue()}>{t("launchPreset.discardAndContinue")}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPending(null)}>{t("common.cancel")}</Button>
      </div>
    </div> : null}
    {loaded && !set.presets.length ? <p className="text-xs text-muted-foreground">{t("launchPreset.noProfilesYetAddOneTo")}</p> : null}
    {set.presets.length ? <Field label={t("launchPreset.useAtLaunch")}>
      <Select
        aria-label={t("launchPreset.activeLaunchProfile")}
        value={set.active === null ? '' : String(set.active)}
        disabled={!loaded || busy}
        options={[{ value: '', label: t("launchPreset.useTheGameSOwnPaths") }, ...set.presets.map((preset, index) => ({ value: String(index), label: presetDisplayName(preset, index, t) }))]}
        onValueChange={value => activate(value === '' ? null : Number(value))}
      />
    </Field> : null}
    <ol className="space-y-3">
      {set.presets.map((preset, index) => <li key={index} className="space-y-2 rounded-lg border border-border p-3">
        <div className="flex items-end gap-2">
          <div className="flex-1"><Field label={t("common.name")}><Input aria-label={t("launchPreset.profileName", { count: index + 1 })} maxLength={40} value={preset.name} disabled={busy} onChange={event => update(index, { name: event.target.value })} /></Field></div>
          {set.active === index ? <span className="pb-2 text-xs font-medium text-primary">{t("tags.headerUsage")}</span> : null}
          <Button size="sm" variant="ghost" className="text-destructive" disabled={busy} onClick={() => remove(index)}>{t("common.remove")}</Button>
        </div>
        <PathInput label={t("files.executable")} kind="file" value={preset.exePath} disabled={busy} onChange={value => update(index, { exePath: value })} />
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label={t("files.launchArguments")}><Input aria-label={t("launchPreset.profileArguments", { count: index + 1 })} value={preset.launchArgs} disabled={busy} onChange={event => update(index, { launchArgs: event.target.value })} /></Field>
          <Field label={t("files.workingDirectory")} hint={t("files.defaultsToTheExecutableSFolder")}><PathInput label={t("launchPreset.profileWorkingDirectory", { count: index + 1 })} kind="directory" value={preset.workdir} disabled={busy} onChange={value => update(index, { workdir: value })} /></Field>
        </div>
      </li>)}
    </ol>
    {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
  </section>;
}
