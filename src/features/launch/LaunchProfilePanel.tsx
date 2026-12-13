import { useTranslate, currentTranslate } from "@/lib/i18n";
import { useToast } from '@/components/Toast';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/input';
import { PathInput } from '@/components/ui/path-input';
import { Select } from '@/components/ui/select';
import { errorMessage } from '@/features/io/io';
import { magpieScalingConfig } from '@/features/tools/io';
import { launchProfileGet, launchProfileSave } from './profile-api';
import type { EffectiveLaunchProfile } from './profile-api';
import { normalizeLaunchProfile } from './profile-model';
import type { LaunchProfile, LaunchSwitch } from './profile-model';

const options = [{ value: 'inherit', label: currentTranslate("launchProfile.useGlobalSetting") }, { value: 'on', label: currentTranslate("launch.on") }, { value: 'off', label: currentTranslate("common.close") }] as const;
export function LaunchProfilePanel({ gameId, onSaved }: { gameId: number; onSaved?: (value: EffectiveLaunchProfile) => void }) {
  const t = useTranslate();
  const [profile, setProfile] = useState<LaunchProfile>(normalizeLaunchProfile(null));
  const [effective, setEffective] = useState<EffectiveLaunchProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const [modes, setModes] = useState<string[]>([]);
  useEffect(() => {
    let alive = true;
    setLoaded(false);
    void launchProfileGet(gameId).then(value => { if (alive) { setProfile(normalizeLaunchProfile(value.profile)); setEffective(value); setLoaded(true); } }).catch(e => { if (alive) setError(errorMessage(e)); });
    void magpieScalingConfig().then(value => { if (alive) setModes(value.modes.map(mode => mode.name)); }).catch(() => {});
    return () => { alive = false; };
  }, [gameId]);
  async function save(reset = false) {
    setBusy(true); setError(null); void 0;
    try {
      const value = await launchProfileSave(gameId, reset ? normalizeLaunchProfile(null) : profile);
      setProfile(normalizeLaunchProfile(value.profile)); setEffective(value); setLoaded(true); onSaved?.(value);
      window.dispatchEvent(new CustomEvent('launch-profile-changed', { detail: gameId }));
      toast(reset ? t("launchProfile.globalSettingsRestored") : t("launchProfile.launchSettingsSavedForThisGame"));
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  return <section className="space-y-3 border-t border-border pt-4 sm:col-span-2" aria-label={t("launchProfile.gameLaunchSettings")}>
    <div><h3 className="text-sm font-semibold">{t("launchProfile.gameLaunchSettings")}</h3><p className="mt-1 text-xs text-muted-foreground">{t("launchProfile.theseSettingsApplyOnlyToThis")}</p></div>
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
    {effective ? <p className="text-xs text-muted-foreground">{t("launchProfile.effectiveSettingsLocaleEmulation")}{effective.locale ? t("launch.on") : t("common.close")} · Magpie {effective.magpie ? t("launch.on") : t("common.close")} · Luna {effective.luna ? t("launch.on") : t("common.close")}</p> : null}
    <div className="flex flex-wrap gap-2"><Button size="sm" loading={busy} disabled={!loaded} onClick={() => void save()}>{t("launchProfile.saveLaunchSettings")}</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => void save(true)}>{t("launchProfile.useAllGlobalSettings")}</Button></div>
    {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
  </section>;
}
