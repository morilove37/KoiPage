import { useTranslate } from "@/lib/i18n";
/**
 * 「存档备份」分区。
 *
 * 从 `GameDetailPage.tsx` 原样搬出，行为不变。`onPathSaved` 会同时回写
 * 页面级 `game`、表单基线 `formBaseline` 与 `form` 三处：存档备份面板里
 * 改的路径必须立刻成为新的「已保存值」，否则再点保存会把旧路径写回去。
 */

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { SaveBackupPanel } from '@/features/save-backups/SaveBackupPanel';
import type { GameDetail } from '@/types/game';

export interface SavesTabProps {
  game: GameDetail;
  onSavePathSaved: (path: string) => void;
}

export function SavesTab({ game, onSavePathSaved }: SavesTabProps) {
  const t = useTranslate();
  return (
    <Card>
      <CardHeader><CardTitle>{t("saves.gameSaveBackups")}</CardTitle></CardHeader>
      <CardContent>
        <SaveBackupPanel gameId={game.id} savePath={game.savePath} onPathSaved={onSavePathSaved} />
      </CardContent>
    </Card>
  );
}
