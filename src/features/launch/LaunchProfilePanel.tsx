import { useTranslate } from "@/lib/i18n";
import { useToast } from '@/components/Toast';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/input';
import { PathInput } from '@/components/ui/path-input';
import { Select } from '@/components/ui/select';
import { errorMessage } from '@/features/io/io';
import { magpieScalingConfig } from '@/features/tools/io';
import { launchProfileGet, launchProfileSave } from './profile-api';
import type { EffectiveLaunchProfile } from './profile-api';
import { normalizeLaunchProfile, sameLaunchProfile } from './profile-model';
import type { LaunchProfile, LaunchSwitch } from './profile-model';

/**
 * Per-game launch settings: locale emulation, Magpie, Luna. This section owns
 * its own save button ("保存启动配置" / "全部跟随全局"): the main form's save
 * button only covers the executable, arguments and working directory. The
 * launch dialog flips the same switches for a single game and announces it
 * with `launch-profile-changed`, which reloads this panel unless the user has
 * unsaved edits here.
 */
export function LaunchProfilePanel({ gameId, onSaved }: { gameId: number; onSaved?: (value: EffectiveLaunchProfile) => void }) {
  const t = useTranslate();
  const options = [{ value: 'inherit', label: t("launchProfile.useGlobalSetting") }, { value: 'on', label: t("launch.on") }, { value: 'off', label: t("launch.off") }] as const;
  const [profile, setProfile] = useState<LaunchProfile>(normalizeLaunchProfile(null));
  const [saved, setSaved] = useState<LaunchProfile>(normalizeLaunchProfile(null));
  const [effective, setEffective] = useState<EffectiveLaunchProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const [modes, setModes] = useState<string[]>([]);
  const dirty = loaded && !sameLaunchProfile(profile, saved);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    let alive = true;
    let request = 0;
    setLoaded(false);
    const reload = () => {
      const current = ++request;
      void launchProfileGet(gameId).then(value => {
        if (!alive || current !== request) return;
        // 有未保存草稿时不覆盖；保存/弹窗切换后回到已保存基线。
        if (!dirtyRef.current) { setProfile(normalizeLaunchProfile(value.profile)); setSaved(normalizeLaunchProfile(value.profile)); }
        setEffective(value); setLoaded(true);
      }).catch(e => { if (alive && current === request) setError(errorMessage(e)); });
    };
    const onProfileChanged = (event: Event) => {
      const detail = (event as CustomEvent<number | undefined>).detail;
      if (detail === undefined || detail === gameId) reload();
    };
    reload();
    window.addEventListener('launch-profile-changed', onProfileChanged);
    void magpieScalingConfig().then(value => { if (alive) setModes(value.modes.map(mode => mode.name)); }).catch(() => {});
    return () => { alive = false; window.removeEventListener('launch-profile-changed', onProfileChanged); };
  }, [gameId]);
  async function save(reset = false) {
    setBusy(true); setError(null);
    try {
      const next = reset ? normalizeLaunchProfile(null) : profile;
      const value = await launchProfileSave(gameId, next);
      const normalized = normalizeLaunchProfile(value.profile);
      setProfile(normalized); setSaved(normalized); setEffective(value); setLoaded(true); onSaved?.(value);
      window.dispatchEvent(new CustomEvent('launch-profile-changed', { detail: gameId }));
      toast(reset ? t("launchProfile.globalSettingsRestored") : t("launchProfile.launchSettingsSavedForThisGame"));
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  return <section className="space-y-3 border-t border-border pt-4 sm:col-span-2" aria-label={t("launchProfile.gameLaunchSettings")}>
    <div><h3 className="text-sm font-semibold">{t("launchProfile.gameLaunchSettings")}</h3><p className="mt-1 text-xs text-muted-foreground">{t("launchProfile.theseSettingsApplyOnlyToThis")}</p><p className="mt-1 text-xs text-muted-foreground">{t("launchProfile.savedSeparatelyHint")}</p></div>
    <div className="grid gap-3 sm:grid-cols-3">
      {([['locale', t("tools.localeEmulator")], ['magpie', t("launchProfile.launchMagpieWithGame")], ['luna', t("launchProfile.launchLunaWithGame")]] as const).map(([key, label]) => <Field key={key} label={label}>
        <Select<LaunchSwitch> aria-label={label} value={profile[key]} options={options} disabled={!loaded || busy} onValueChange={value => setProfile(p => ({ ...p, [key]: value }))} />
      </Field>)}
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label={t("launchProfile.localeEmulator")}><Select aria-label={t("launchProfile.localeEmulatorForThisGame")} value={profile.localeSource} disabled={!loaded || busy} onValueChange={value => setProfile(p => ({ ...p, localeSource: value }))} options={[{ value: 'inherit', label: t("launchProfile.useGlobalTool") }, { value: 'bundled', label: t("launchProfile.builtInLocaleEmulator") }, { value: 'custom', label: t("launchProfile.customTool") }]} /></Field>
      <Field label={t("launchProfile.magpieScalingMode")}><Select aria-label={t("launchProfile.scalingModeForThisGame")} value={profile.scalingMode} disabled={!loaded || busy} options={[{ value: '', label: t("launchProfile.useGlobalSetting") }, ...modes.map(name => ({ value: name, label: name })), ...(profile.scalingMode && !modes.includes(profile.scalingMode) ? [{ value: profile.scalingMode, label: t("launchProfile.unavailable", { count: profile.scalingMode }), disabled: true }] : [])]} onValueChange={value => setProfile(p => ({ ...p, scalingMode: value }))} /></Field>
    </div>
    {profile.localeSource === 'custom' ? <PathInput label={t("launchProfile.localeEmulatorPathForThisGame")} kind="file" value={profile.localePath} disabled={!loaded || busy} onChange={value => setProfile(p => ({ ...p, localePath: value }))} /> : null}
    {effective ? <p className="text-xs text-muted-foreground">{t("launchProfile.effectiveSettingsLocaleEmulation")}{effective.locale ? t("launch.on") : t("launch.off")} · Magpie {effective.magpie ? t("launch.on") : t("launch.off")} · Luna {effective.luna ? t("launch.on") : t("launch.off")}</p> : null}
    <div className="flex flex-wrap items-center gap-2"><Button size="sm" loading={busy} disabled={!loaded} onClick={() => void save()}>{t("launchProfile.saveLaunchSettings")}</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => void save(true)}>{t("launchProfile.useAllGlobalSettings")}</Button>{dirty ? <span className="text-xs font-medium text-amber-600 dark:text-amber-400">{t("launchProfile.unsavedChanges")}</span> : null}</div>
    {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
  </section>;
}
