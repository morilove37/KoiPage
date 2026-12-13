import { useTranslate } from "@/lib/i18n";
import { GeometryIcon, type GeometryIconName } from '@/components/ui/geometry-icon';
import type { FolderDropProps } from './useFolderDrag';

const statuses: Record<string, [GeometryIconName, string]> = {
  unplayed: ['bookmark', 'text-sky-600 dark:text-sky-300'],
  wishlist: ['heart', 'text-rose-500 dark:text-rose-300'],
  playing: ['play', 'text-violet-600 dark:text-violet-300'],
  completed: ['check', 'text-emerald-600 dark:text-emerald-300'],
  on_hold: ['pause', 'text-amber-600 dark:text-amber-300'],
  dropped: ['stop', 'text-muted-foreground'],
  waiting: ['clock', 'text-primary'],
};

interface Props {
  name: string;
  count: number;
  description?: string;
  onClick: () => void;
  interaction?: FolderDropProps;
  artwork?: React.ReactNode;
  status?: string;
  total?: number;
}

export function FolderTile({ name, count, description, onClick, interaction, artwork, status, total }: Props) {
  const t = useTranslate();
  const [icon, tone] = statuses[status ?? ''] ?? ['folder', 'text-primary'];
  return <button {...interaction} type="button" title={name} onClick={onClick}
    className="folder-drop-target group/tile flex w-full min-w-0 flex-col gap-3 rounded-2xl border border-border bg-card/80 p-3 text-left shadow-sm transition hover:border-primary/50 hover:shadow-md focus-visible:outline-primary motion-safe:hover:-translate-y-0.5">
    {artwork ?? <span className={`flex w-full items-center justify-between ${tone}`}>
      <span className="relative grid size-11 place-items-center">
        <span className="absolute inset-0 rounded-xl bg-current opacity-10" />
        <GeometryIcon name={icon} className="size-6" />
      </span>
      <GeometryIcon name="arrow-left" className="mr-1 rotate-180 opacity-50 transition-transform group-hover/tile:translate-x-1" />
    </span>}
    <span className="flex w-full items-center gap-2 px-1 pb-1">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">{name}</span>
        {description && <span className="mt-1 block text-xs text-muted-foreground">{description}</span>}
      </span>
      <span className="shrink-0 rounded-lg bg-muted/70 px-2 py-1 text-xs tabular-nums text-muted-foreground">{count} {t("friends.gamesUnit")}<span className="sr-only">{t("player.library")}</span></span>
    </span>
    {status && <span aria-hidden="true" className={`h-1 w-full overflow-hidden rounded-full bg-muted ${tone}`}>
      <span className="block h-full rounded-full bg-current" style={{ width: `${total ? 100 * count / total : 0}%` }} />
    </span>}
  </button>;
}
