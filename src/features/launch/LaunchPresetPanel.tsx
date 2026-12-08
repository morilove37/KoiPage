import { useToast } from '@/components/Toast';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input, Field } from '@/components/ui/input';
import { PathInput } from '@/components/ui/path-input';
import { Select } from '@/components/ui/select';
import { errorMessage } from '@/features/io/io';
import { emptyPresetSet, launchPresetActivate, launchPresetsGet, launchPresetsSave } from './preset-api';
import type { LaunchPreset, PresetSet } from './preset-api';

const MAX_PRESETS = 24;
const blank = (index: number): LaunchPreset => ({ name: `配置 ${index + 1}`, exePath: '', launchArgs: '', workdir: '' });

/**
 * Several entry points for one game — a patched exe, a windowed build, a
 * `start.bat`. The active preset replaces the paths used at launch; the
 * locale/Magpie/Luna switches stay on the launch profile above.
 */
export function LaunchPresetPanel({ gameId, exePath }: { gameId: number; exePath: string }) {
  const [set, setSet] = useState<PresetSet>(emptyPresetSet);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  useEffect(() => {
    let alive = true;
    setLoaded(false);
    void launchPresetsGet(gameId)
      .then(value => { if (alive) { setSet(value); setLoaded(true); } })
      .catch(cause => { if (alive) setError(errorMessage(cause)); });
    return () => { alive = false; };
  }, [gameId]);

  const update = (index: number, patch: Partial<LaunchPreset>) => setSet(current => ({
    ...current,
    presets: current.presets.map((preset, position) => position === index ? { ...preset, ...patch } : preset),
  }));

  async function save(next: PresetSet) {
    setBusy(true); setError(null);
    try {
      const saved = await launchPresetsSave(gameId, next);
      setSet(saved); setLoaded(true);
      window.dispatchEvent(new CustomEvent('launch-presets-changed', { detail: gameId }));
      toast('已保存启动配置。');
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); }
  }

  async function activate(index: number | null) {
    setBusy(true); setError(null);
    try {
      setSet(await launchPresetActivate(gameId, index));
      window.dispatchEvent(new CustomEvent('launch-presets-changed', { detail: gameId }));
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); }
  }

  function add() {
    if (set.presets.length >= MAX_PRESETS) { setError(`最多保存 ${MAX_PRESETS} 套启动配置。`); return; }
    const preset = blank(set.presets.length);
    if (exePath.trim()) preset.exePath = exePath.trim();
    setSet(current => ({ ...current, presets: [...current.presets, preset] }));
  }

  function remove(index: number) {
    setSet(current => {
      const presets = current.presets.filter((_, position) => position !== index);
      const active = current.active === null ? null
        : current.active === index ? null
        : current.active > index ? current.active - 1 : current.active;
      return { active, presets };
    });
  }

  return <section className="space-y-3 border-t border-border pt-4 sm:col-span-2" aria-label="多套启动配置">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h3 className="text-sm font-semibold">多套启动配置</h3>
        <p className="mt-1 text-xs text-muted-foreground">同一款游戏可以保存多个入口（补丁版 exe、窗口版、启动脚本）。启动时使用选中的那一套，其余设置保持不变。</p>
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={!loaded || busy} onClick={add}>添加配置</Button>
        <Button size="sm" loading={busy} disabled={!loaded} onClick={() => void save(set)}>保存</Button>
      </div>
    </div>
    {loaded && !set.presets.length ? <p className="text-xs text-muted-foreground">还没有启动配置。添加一套后，可以在启动对话框里快速切换。</p> : null}
    {set.presets.length ? <Field label="启动时使用">
      <Select
        aria-label="启动时使用的配置"
        value={set.active === null ? '' : String(set.active)}
        disabled={!loaded || busy}
        options={[{ value: '', label: '使用游戏自身的路径' }, ...set.presets.map((preset, index) => ({ value: String(index), label: preset.name || `配置 ${index + 1}` }))]}
        onValueChange={value => void activate(value === '' ? null : Number(value))}
      />
    </Field> : null}
    <ol className="space-y-3">
      {set.presets.map((preset, index) => <li key={index} className="space-y-2 rounded-lg border border-border p-3">
        <div className="flex items-end gap-2">
          <div className="flex-1"><Field label="名称"><Input aria-label={`配置 ${index + 1} 名称`} maxLength={40} value={preset.name} disabled={busy} onChange={event => update(index, { name: event.target.value })} /></Field></div>
          {set.active === index ? <span className="pb-2 text-xs font-medium text-primary">使用中</span> : null}
          <Button size="sm" variant="ghost" className="text-destructive" disabled={busy} onClick={() => remove(index)}>移除</Button>
        </div>
        <PathInput label="可执行文件" kind="file" value={preset.exePath} disabled={busy} onChange={value => update(index, { exePath: value })} />
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label="启动参数"><Input aria-label={`配置 ${index + 1} 启动参数`} value={preset.launchArgs} disabled={busy} onChange={event => update(index, { launchArgs: event.target.value })} /></Field>
          <Field label="工作目录" hint="留空时使用可执行文件所在目录"><PathInput label={`配置 ${index + 1} 工作目录`} kind="directory" value={preset.workdir} disabled={busy} onChange={value => update(index, { workdir: value })} /></Field>
        </div>
      </li>)}
    </ol>
    {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
  </section>;
}
