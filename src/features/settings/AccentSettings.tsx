import { useToast } from '@/components/Toast';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { useTranslate } from '@/lib/i18n';
import { loadAccent, setAccent } from '@/lib/accent';
import {
  ACCENT_PRESETS,
  DEFAULT_ACCENT,
  normalizeAccentHex,
  type AccentSettings as AccentChoice,
} from '@/lib/accent-model';

/** Settings → 外观. The surrounding ThemeSection owns the section/card. */
export function AccentSettings() {
  const t = useTranslate();
  const [choice, setChoice] = useState<AccentChoice>({ ...DEFAULT_ACCENT });
  const [hexDraft, setHexDraft] = useState<string>(DEFAULT_ACCENT.customHex);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const request = useRef(0);
  const choiceRef = useRef(choice);

  useEffect(() => {
    let alive = true;
    const requestRef = request;
    void loadAccent().then(stored => {
      if (!alive) return;
      choiceRef.current = stored;
      setChoice(stored);
      setHexDraft(stored.customHex);
      setLoaded(true);
    });
    return () => { alive = false; requestRef.current++; };
  }, []);

  async function commit(next: AccentChoice) {
    const version = ++request.current;
    choiceRef.current = next;
    setChoice(next);
    setHexDraft(next.customHex);
    setError(null);
    void 0;
    try {
      await setAccent(next);
      if (version === request.current) toast(t('settingsUi.accent.savedToast'));
    } catch (cause) {
      if (version === request.current) {
        const message = cause instanceof Error ? cause.message : String(cause);
        setError(t('settingsUi.accent.saveFailed', { message }));
      }
    }
  }

  function applyHex() {
    const hex = normalizeAccentHex(hexDraft);
    if (!hex) {
      setError(t('settingsUi.accent.invalidHex'));
      return;
    }
    void commit({ preset: 'custom', customHex: hex });
  }

  return (
    <div className="mt-5 space-y-3 border-t border-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium" id="accent-settings-label">{t('settingsUi.accent.title')}</h3>
        </div>
        <Button type="button" variant="outline" size="sm" disabled={!loaded} onClick={() => void commit({ ...DEFAULT_ACCENT })}>
          {t('settingsUi.accent.reset')}
        </Button>
      </div>

      <div role="group" aria-labelledby="accent-settings-label" className="flex flex-wrap gap-2">
        {ACCENT_PRESETS.map(preset => (
          <button
            key={preset.id}
            type="button"
            aria-pressed={choice.preset === preset.id}
            disabled={!loaded}
            onClick={() => void commit({ ...choiceRef.current, preset: preset.id })}
            className={cn(
              'tap inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
              choice.preset === preset.id ? 'border-ring bg-primary/10 text-foreground' : 'border-border bg-background hover:bg-accent',
            )}
          >
            <span aria-hidden="true" className="size-4 rounded-full border border-black/10" style={{ backgroundColor: preset.hex }} />
            {t(`settingsUi.accent.preset.${preset.id}`)}
            {choice.preset === preset.id ? <span aria-hidden="true" className="text-primary">✓</span> : null}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={choice.preset === 'custom'}
          disabled={!loaded}
          onClick={() => void commit({ ...choiceRef.current, preset: 'custom' })}
          className={cn(
            'tap inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
            choice.preset === 'custom' ? 'border-ring bg-primary/10 text-foreground' : 'border-border bg-background hover:bg-accent',
          )}
        >
          <span aria-hidden="true" className="size-4 rounded-full border border-border" style={{ backgroundColor: choice.customHex }} />
          {t('settingsUi.accent.custom')}{choice.preset === 'custom' ? <span aria-hidden="true" className="text-primary">✓</span> : null}
        </button>
      </div>

      {choice.preset === 'custom' && <div className="space-y-2" data-tip-editor="">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
          {t('settingsUi.accent.pickColor')}
          <input
            aria-label={t('settingsUi.accent.customAria')}
            type="color"
            value={choice.customHex}
            disabled={!loaded}
            onChange={event => void commit({ ...choiceRef.current, preset: 'custom', customHex: event.target.value.toUpperCase() })}
            className="h-9 w-12 cursor-pointer rounded-md border border-border bg-background p-1 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          />
        </label>
        <label className="flex w-36 flex-col gap-1.5 text-xs text-muted-foreground">
          {t('settingsUi.accent.hexLabel')}
          <Input
            aria-label={t('settingsUi.accent.hexAria')}
            aria-describedby="accent-color-hint"
            value={hexDraft}
            disabled={!loaded}
            spellCheck={false}
            maxLength={9}
            onChange={event => { setHexDraft(event.target.value); setError(null); }}
            onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); applyHex(); } }}
            placeholder="#7C3AED"
            className="font-mono uppercase"
          />
        </label>
        <Button type="button" variant="outline" size="md" disabled={!loaded} onClick={applyHex}>{t('settingsUi.accent.apply')}</Button>
      </div>
      <p id="accent-color-hint" className="text-xs text-muted-foreground" data-setting-tip="">{t('settingsUi.accent.hint')}</p>
      </div>}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
