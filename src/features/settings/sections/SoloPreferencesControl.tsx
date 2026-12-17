/**
 * 单人体验与隐私偏好：纯本地模式、侧边栏显隐、全局安全模式（SFW）、挂机/前台计时保护。
 */

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { errorMessage } from '@/features/io/io';
import { invoke } from '@/lib/logging';
import { useTranslate } from '@/lib/i18n';
import type { SafeModeScope } from '@/lib/safe-mode';
import { LOCKED_NAV_PATHS } from '@/lib/sidebar-preference';
import { useAppStore } from '@/store/app';
import { Status } from './SettingsPrimitives';

interface PlaytimePolicy {
  afkMinutes: number;
  foregroundOnly: boolean;
}

const CUSTOMIZABLE_NAV_ROUTES = [
  { to: '/folders', labelKey: 'nav.folders' },
  { to: '/tools', labelKey: 'nav.tools' },
  { to: '/tags', labelKey: 'nav.tags' },
  { to: '/friends', labelKey: 'nav.friends' },
  { to: '/player', labelKey: 'nav.player' },
  { to: '/insights', labelKey: 'nav.insights' },
] as const;

const AFK_OPTIONS = [
  { value: '0', labelKey: 'solo.afkOff' },
  { value: '5', labelKey: 'solo.afk5' },
  { value: '10', labelKey: 'solo.afk10' },
  { value: '15', labelKey: 'solo.afk15' },
  { value: '30', labelKey: 'solo.afk30' },
] as const;

export function SoloPreferencesControl() {
  const t = useTranslate();
  const soloMode = useAppStore((state) => state.soloMode);
  const setSoloMode = useAppStore((state) => state.setSoloMode);
  const hiddenNavPaths = useAppStore((state) => state.hiddenNavPaths);
  const toggleNavPath = useAppStore((state) => state.toggleNavPath);
  const setHiddenNavPaths = useAppStore((state) => state.setHiddenNavPaths);
  const safeMode = useAppStore((state) => state.safeMode);
  const setSafeMode = useAppStore((state) => state.setSafeMode);

  const [policy, setPolicy] = useState<PlaytimePolicy | null>(null);
  const [policySaving, setPolicySaving] = useState(false);
  const [policyError, setPolicyError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void invoke<PlaytimePolicy>('playtime_policy_get')
      .then((res) => {
        if (alive) setPolicy(res);
      })
      .catch((cause) => {
        if (alive) setPolicyError(errorMessage(cause));
      });
    return () => {
      alive = false;
    };
  }, []);

  async function savePolicy(next: PlaytimePolicy) {
    setPolicySaving(true);
    setPolicyError(null);
    try {
      const saved = await invoke<PlaytimePolicy>('playtime_policy_set', {
        afkMinutes: next.afkMinutes,
        foregroundOnly: next.foregroundOnly,
      });
      setPolicy(saved);
    } catch (cause) {
      setPolicyError(errorMessage(cause));
    } finally {
      setPolicySaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <div id="settings-solo-privacy" className="space-y-4">
        <div className="space-y-2">
          <h3 className="text-sm font-medium">{t('solo.privacyTitle')}</h3>
          <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border px-3 py-2.5 text-sm hover:bg-muted/40">
            <input
              type="checkbox"
              className="mt-0.5 size-4 shrink-0 accent-primary"
              checked={soloMode}
              onChange={(event) => setSoloMode(event.target.checked)}
            />
            <span className="space-y-0.5">
              <span className="block font-medium">{t('solo.pureLocalLabel')}</span>
              <span className="block text-xs text-muted-foreground">{t('solo.pureLocalHint')}</span>
            </span>
          </label>
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">{t('solo.sidebarItemsTitle')}</span>
            {hiddenNavPaths.length > 0 ? (
              <Button size="sm" variant="ghost" onClick={() => setHiddenNavPaths([])}>
                {t('solo.restoreSidebar')}
              </Button>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            {CUSTOMIZABLE_NAV_ROUTES.map((item) => {
              const disabledBySolo = soloMode && item.to === '/friends';
              const checked = !disabledBySolo && (LOCKED_NAV_PATHS.has(item.to) || !hiddenNavPaths.includes(item.to));
              return (
                <label
                  key={item.to}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs hover:bg-muted/40 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50"
                >
                  <input
                    type="checkbox"
                    className="size-3.5 accent-primary"
                    checked={checked}
                    disabled={disabledBySolo}
                    onChange={() => toggleNavPath(item.to)}
                  />
                  <span>{t(item.labelKey)}</span>
                </label>
              );
            })}
          </div>
        </div>

        <div className="space-y-2.5 rounded-md border border-border/80 bg-muted/20 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-medium">{t('safeMode.title')}</p>
              <p className="text-xs text-muted-foreground">{t('safeMode.hint')}</p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={safeMode.enabled}
                onChange={(event) => setSafeMode({ enabled: event.target.checked })}
              />
              <span>{safeMode.enabled ? t('common.enabled') : t('common.disabled')}</span>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <div className="w-52">
              <Select<SafeModeScope>
                aria-label={t('safeMode.scopeLabel')}
                value={safeMode.scope}
                options={[
                  { value: 'all', label: t('safeMode.scopeAll') },
                  { value: 'nsfw', label: t('safeMode.scopeNsfw') },
                ]}
                onValueChange={(scope) => setSafeMode({ scope })}
              />
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                className="size-3.5 accent-primary"
                checked={safeMode.blurScreenshots}
                onChange={(event) => setSafeMode({ blurScreenshots: event.target.checked })}
              />
              <span>{t('safeMode.blurScreenshots')}</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                className="size-3.5 accent-primary"
                checked={safeMode.disguiseTitle}
                onChange={(event) => setSafeMode({ disguiseTitle: event.target.checked })}
              />
              <span>{t('safeMode.disguiseTitle')}</span>
            </label>
          </div>
        </div>
      </div>

      <div id="settings-play-timing" className="space-y-3 border-t border-border pt-4">
        <div>
          <h3 className="text-sm font-medium">{t('solo.timingTitle')}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground" data-setting-tip="">{t('solo.timingHint')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <div className="w-52 space-y-1">
            <label htmlFor="afk-pause-select" className="block text-xs font-medium text-muted-foreground">
              {t('solo.afkLabel')}
            </label>
            <Select<string>
              id="afk-pause-select"
              aria-label={t('solo.afkLabel')}
              value={String(policy?.afkMinutes ?? 0)}
              disabled={!policy || policySaving}
              options={AFK_OPTIONS.map((option) => ({ value: option.value, label: t(option.labelKey) }))}
              onValueChange={(val) => {
                if (!policy) return;
                void savePolicy({ ...policy, afkMinutes: Number(val) || 0 });
              }}
            />
          </div>
          <label className="mt-4 inline-flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={policy?.foregroundOnly ?? false}
              disabled={!policy || policySaving}
              onChange={(event) => {
                if (!policy) return;
                void savePolicy({ ...policy, foregroundOnly: event.target.checked });
              }}
            />
            <span>{t('solo.foregroundOnly')}</span>
          </label>
        </div>
        {policyError ? <Status tone="error">{policyError}</Status> : null}
      </div>
    </div>
  );
}
