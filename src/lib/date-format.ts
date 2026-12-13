import { useLocaleStore, type Locale } from "./i18n-runtime.ts";

/** Format local wall time. Keep storage keys and export filenames locale independent. */
export function formatDateTime(
  date: Date,
  options?: Intl.DateTimeFormatOptions,
  locale: Locale = useLocaleStore.getState().locale,
): string {
  return date.toLocaleString(locale, options);
}

export function formatLocalDate(
  date: Date,
  options?: Intl.DateTimeFormatOptions,
  locale: Locale = useLocaleStore.getState().locale,
): string {
  return date.toLocaleDateString(locale, options);
}

export function formatLocalTime(date: Date, options?: Intl.DateTimeFormatOptions): string {
  return date.toLocaleTimeString(useLocaleStore.getState().locale, options);
}
