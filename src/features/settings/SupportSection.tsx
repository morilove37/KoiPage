/**
 * 支持恋页 — the 爱发电 (ifdian) entry point.
 *
 * It used to be a single underlined text link at the very bottom of the 关于
 * card, which nobody scrolled far enough to notice. It is now its own section,
 * placed first on the settings page and listed in the anchor nav, so the way to
 * support the project is visible without hunting for it.
 *
 * Kept deliberately compact (one row on wide windows): the settings page is a
 * utility surface, so the card reads as an offer, not an interstitial ad.
 */

import { useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';

import { buttonClassName } from '@/components/ui/button';
import { GeometryIcon } from '@/components/ui/geometry-icon';
import { BRAND } from '@/lib/brand';
import { useTranslate } from '@/lib/i18n';
import { cn } from '@/lib/utils';

export function SupportSection() {
  const t = useTranslate();
  const [error, setError] = useState<string | null>(null);

  return (
    <section
      id="settings-support"
      aria-labelledby="settings-support-heading"
      className={cn(
        'rounded-lg border border-primary/35 bg-primary/5 p-5',
        // Same frosted treatment the plain `Section` cards get under the glass
        // theme, plus a stronger accent tint so this card still stands out.
        '[.glass_&]:rounded-xl [.glass_&]:border-primary/40 [.glass_&]:bg-[hsl(var(--glass))]',
        '[.glass_&]:backdrop-blur-glass [.glass_&]:backdrop-saturate-150',
        '[.glass_&]:shadow-[inset_0_1px_0_0_hsl(var(--glass-highlight)),0_12px_36px_-14px_var(--glass-shadow)]',
      )}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <span
          aria-hidden="true"
          className={cn(
            'flex size-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary',
            '[.glass_&]:bg-white/10 [.glass_&]:backdrop-blur-md',
          )}
        >
          <GeometryIcon name="heart" className="size-5" />
        </span>

        <div className="min-w-0 flex-1">
          <h2 id="settings-support-heading" className="text-base font-semibold">
            {t('settingsUi.support.title')}
            <span className="ml-2 rounded-full border border-primary/35 px-2 py-0.5 align-middle text-[11px] font-normal text-primary">
              {t('settingsUi.support.badge')}
            </span>
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
            {t('settingsUi.support.description')}
          </p>
        </div>

        <a
          href={BRAND.supportUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonClassName({
            size: 'lg',
            className: 'w-full shrink-0 sm:w-auto',
          })}
          onClick={(event) => {
            if (!isTauri()) return;
            event.preventDefault();
            setError(null);
            void openUrl(BRAND.supportUrl).catch(() =>
              setError(t('settingsUi.support.openFailed', { url: BRAND.supportUrl })),
            );
          }}
        >
          {t('settingsUi.support.cta')}
          <span aria-hidden="true">↗</span>
        </a>
      </div>

      {error ? (
        <p role="alert" className="mt-3 select-all break-all text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}
