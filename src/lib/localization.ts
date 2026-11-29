import { useCallback, useEffect } from "react";
import { create } from "zustand";
import { settingsGet, settingsSet } from "@/lib/db";

type TagDictionary = Record<string, string>;
const useTagDictionary = create<TagDictionary | null>(() => null);
let loadingDictionary: Promise<void> | null = null;

export const LOCALIZATION_SETTING = "metadata_localization_enabled";

interface LocalizationState {
  loaded: boolean;
  enabled: boolean;
}

export const useLocalizationStore = create<LocalizationState>(() => ({
  loaded: false,
  enabled: false,
}));

let loadingPreference: Promise<void> | null = null;
let preferenceRevision = 0;

export function loadLocalizationPreference(): Promise<void> {
  if (!loadingPreference) {
    const revision = preferenceRevision;
    loadingPreference = settingsGet(LOCALIZATION_SETTING).then(value => {
      if (revision === preferenceRevision) {
        useLocalizationStore.setState({ loaded: true, enabled: value === "1" });
      }
    }).finally(() => { loadingPreference = null; });
  }
  return loadingPreference;
}

export async function setLocalizationEnabled(enabled: boolean): Promise<void> {
  await settingsSet(LOCALIZATION_SETTING, enabled ? "1" : "0");
  preferenceRevision++;
  useLocalizationStore.setState({ loaded: true, enabled });
}

function loadTagDictionary(): void {
  if (useTagDictionary.getState() || loadingDictionary || !useLocalizationStore.getState().enabled) return;
  loadingDictionary = Promise.all([
    import("./tag-translations.json"),
    import("./vndb-tag-translations.json"),
  ]).then(([base, vndb]) => {
    useTagDictionary.setState({ ...vndb.default, ...base.default }, true);
  }).catch(cause => {
    console.warn("[localization] offline dictionary:", cause);
  }).finally(() => {
    loadingDictionary = null;
  });
}

/** Exact catalogue lookup after harmless spelling normalization; never guess. */
function localizeTagName(original: string, dictionary: TagDictionary): string {
  const key = original.normalize("NFKC").trim().toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[‐‑‒–—]/g, "-")
    .replace(/\s+/g, " ");
  return Object.prototype.hasOwnProperty.call(dictionary, key)
    ? dictionary[key]
    : original;
}

/** Translate displayed tag labels using the bundled offline dictionaries. */
export function useLocalizedTags(needsDictionary: boolean) {
  const enabled = useLocalizationStore(state => state.loaded && state.enabled);
  const shouldLoad = enabled && needsDictionary;
  const dictionary = useTagDictionary(state => shouldLoad ? state : null);
  useEffect(() => {
    if (shouldLoad) loadTagDictionary();
  }, [shouldLoad]);
  const t = useCallback((original: string) => dictionary ? localizeTagName(original, dictionary) : original, [dictionary]);
  return { t, enabled };
}
