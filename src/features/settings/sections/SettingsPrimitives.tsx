/**
 * 设置页各 section 共用的三个小零件：卡片外壳、状态行、按钮。
 *
 * 它们原来和页面写在同一文件里，拆分后每个 section 一个文件，于是这些零件
 * 必须单独成文件——否则要么每个 section 复制一份（改样式就得改七处），
 * 要么 section 反过来 import 主页面，形成环。
 */

import { cn } from '@/lib/utils';
import { useTranslate } from '@/lib/i18n';
import { Skeleton } from '@/components/ui/skeleton';

import type { SettingsSectionId } from '../SettingsSectionNav';

export function Section({
  id,
  title,
  description,
  children,
}: {
  /** Nav literals keep autocomplete; the extra sections are not listed in the nav yet. */
  id: SettingsSectionId | (string & {});
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-heading`}
      className={cn(
        'rounded-2xl border border-border bg-card p-5',
        // Glass theme: the whole settings card is a frosted pane. The ancestor
        // rule in index.css already handles `bg-card`; these add the heavier
        // frost, the specular top edge and the roomier radius.
        '[.glass_&]:rounded-xl [.glass_&]:bg-[hsl(var(--glass))]',
        '[.glass_&]:backdrop-blur-glass [.glass_&]:backdrop-saturate-150',
        '[.glass_&]:shadow-[inset_0_1px_0_0_hsl(var(--glass-highlight)),0_12px_36px_-14px_var(--glass-shadow)]',
      )}
    >
      <header className="mb-4">
        <h2 id={`${id}-heading`} className="text-base font-semibold">{title}</h2>
        {description ? (
          <p data-setting-tip={id === 'settings-account' ? undefined : ''} className="mt-1 text-sm text-muted-foreground">{description}</p>
        ) : null}
      </header>
      {children}
    </section>
  );
}

/** Inline status line. `tone` picks the colour; `null` renders nothing. */
export function Status({
  tone,
  children,
}: {
  tone: 'ok' | 'error' | 'info';
  children: React.ReactNode;
}) {
  return (
    <p
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'text-sm',
        tone === 'ok' && 'text-emerald-500',
        tone === 'error' && 'text-destructive',
        tone === 'info' && 'text-muted-foreground',
      )}
    >
      {children}
    </p>
  );
}

export function Button({
  children,
  onClick,
  disabled,
  variant = 'default',
  type = 'button',
  title,
}: {
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  variant?: 'default' | 'primary' | 'danger' | 'ghost';
  type?: 'button' | 'submit';
  title?: string;
}) {
  return (
    <button
      type={type}
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'rounded-md px-3 py-1.5 text-sm tap disabled:cursor-not-allowed disabled:opacity-50',
        variant === 'primary' &&
          'bg-primary text-primary-foreground hover:opacity-90 [.glass_&]:bg-primary/85 [.glass_&]:backdrop-blur-md',
        variant === 'default' &&
          'border border-border bg-background hover:bg-accent hover:text-accent-foreground [.glass_&]:bg-white/5 [.glass_&]:backdrop-blur-md',
        variant === 'danger' &&
          'border border-destructive/40 text-destructive hover:bg-destructive/10 [.glass_&]:backdrop-blur-sm',
        variant === 'ghost' &&
          'text-muted-foreground hover:bg-accent hover:text-accent-foreground [.glass_&]:backdrop-blur-sm',
      )}
    >
      {children}
    </button>
  );
}

/** Placeholder rows shown while the scan-root list is loading. */
export function SkeletonScanRoots() {
  const t = useTranslate();
  return (
    <div className="space-y-2" aria-busy="true">
      <span className="sr-only">{t('settingsUi.scan.loadingRoots')}</span>
      {[0, 1].map((index) => (
        <div
          key={index}
          className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2"
        >
          <Skeleton variant="shimmer" className="h-3.5 min-w-0 flex-1" />
          <Skeleton className="h-4 w-14" />
          <Skeleton className="h-4 w-16" />
          <Skeleton className="h-7 w-14 rounded-md" />
        </div>
      ))}
    </div>
  );
}
