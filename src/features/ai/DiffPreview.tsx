/**
 * 写入前的差异确认卡片。
 *
 * 只负责排版：算差异、算破坏性都在 diff-model 里，这样组件不需要
 * 理解字段语义，测试也不必挂 React。
 */
import { Button } from '@/components/ui/button';
import type { FieldDiff } from './diff-model';
import { destructiveFields, diffSummary, EMPTY_VALUE, isDestructive } from './diff-model';

export interface DiffPreviewProps {
  title: string;
  /** 一行摘要（例如「状态改为…；追加标签…」），与字段差异一起展示。 */
  detail?: string;
  /** 影响范围：受影响的游戏名、将写入的字段等。 */
  items?: readonly string[];
  diffs?: readonly FieldDiff[];
  onConfirm: () => void;
  onCancel: () => void;
}

export function DiffPreview({ title, detail, items, diffs, onConfirm, onCancel }: DiffPreviewProps) {
  const hasDiffs = diffs !== undefined;
  const changed = (diffs ?? []).filter(diff => diff.changed);
  const summary = changed.length ? diffSummary(changed) : '';
  const clearing = destructiveFields(changed);
  return <div className="rounded-lg border border-primary/40 bg-primary/5 p-4">
    <p className="text-sm font-medium">{title}</p>
    {detail ? <p className="mt-1 text-xs text-muted-foreground">{detail}</p> : null}
    {items?.length ? <ul aria-label="影响范围" className="mt-2 max-h-32 list-inside list-disc overflow-y-auto rounded-md border border-border/60 px-2 py-1.5 text-xs text-muted-foreground">
      {items.map(item => <li key={item}>{item}</li>)}
    </ul> : null}
    {changed.length ? <>
      {detail !== summary ? <p className="mt-2 text-xs text-muted-foreground">{summary}</p> : null}
      <div className="mt-2 max-h-64 overflow-y-auto rounded-md border border-border">
        <table className="w-full table-fixed border-collapse text-xs">
          <thead>
            <tr className="bg-muted/40 text-left text-muted-foreground">
              <th scope="col" className="w-20 px-2 py-1 font-medium">字段</th>
              <th scope="col" className="px-2 py-1 font-medium">修改前</th>
              <th scope="col" className="px-2 py-1 font-medium">修改后</th>
            </tr>
          </thead>
          <tbody>
            {changed.map(diff => <tr key={diff.field} className="border-t border-border align-top">
              <th scope="row" className="px-2 py-1 text-left font-medium">{diff.label}</th>
              <td className="px-2 py-1">
                <span className="block whitespace-pre-wrap break-all rounded bg-destructive/10 px-1 text-destructive line-through">
                  {diff.before || EMPTY_VALUE}
                </span>
              </td>
              <td className="px-2 py-1">
                <span className="block whitespace-pre-wrap break-all rounded bg-emerald-500/15 px-1 text-emerald-700 dark:text-emerald-300">
                  {diff.after || EMPTY_VALUE}
                </span>
              </td>
            </tr>)}
          </tbody>
        </table>
      </div>
    </> : hasDiffs ? <p className="mt-2 text-xs text-muted-foreground">没有需要修改的项</p> : null}
    {isDestructive(changed) && <p role="alert" className="mt-2 rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-xs leading-relaxed text-destructive">
      注意：这次会把「{clearing.join('、')}」清空，清空后原有内容不会保留。
    </p>}
    <div className="mt-3 flex gap-2">
      <Button type="button" size="sm" onClick={onConfirm}>确认执行</Button>
      <Button type="button" size="sm" variant="outline" onClick={onCancel}>取消</Button>
    </div>
  </div>;
}
