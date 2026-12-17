import { Select } from "@/components/ui/select";
import { useLocaleStore, setLocale, useTranslate } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n";

/**
 * 语言 — interface language picker.
 *
 * The option labels are endonyms (each language written in itself) and are
 * deliberately *not* translated: someone who opened settings because the app is
 * in a language they cannot read still needs to recognise their own. Everything
 * around them goes through the i18n layer.
 */
const LOCALE_OPTIONS: ReadonlyArray<{ value: Locale; label: string }> = [
  { value: "zh-CN", label: "简体中文" },
  { value: "en", label: "English" },
];

export function LanguageSettings() {
  const locale = useLocaleStore(state => state.locale);
  const t = useTranslate();

  return (
    <div className="flex flex-col gap-2">
      <div className="w-56">
        <Select<Locale>
          aria-label={t("settings.language.title")}
          value={locale}
          options={LOCALE_OPTIONS}
          // Optimistic in the store and persisted in the background: a failed
          // write is logged, not surfaced as a dialog the user cannot act on.
          onValueChange={value => void setLocale(value)}
        />
      </div>
      <p className="text-xs text-muted-foreground" data-setting-tip="">{t("settings.language.description")}</p>
    </div>
  );
}
