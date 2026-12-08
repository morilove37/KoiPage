import { useTranslate } from "@/lib/i18n";
import type { GameStatus } from "@/types/game";

/**
 * `GameStatus` 的下划线写法（`on_hold`）不能直接拼进字典 key —— 字典 key 只允许
 * 驼峰段（测试会校验 `^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$`），所以这里做一层
 * 显式映射，而不是 `status.${status}` 这种字符串拼接。
 */
const STATUS_KEY: Record<GameStatus, string> = {
  unplayed: "status.unplayed",
  wishlist: "status.wishlist",
  playing: "status.playing",
  completed: "status.completed",
  on_hold: "status.onHold",
  dropped: "status.dropped",
};

/**
 * 取「游玩状态」的本地化标签。
 *
 * 为什么不用 `GAME_STATUS_LABELS`（`src/types/game.ts`）：那张表是模块级常量，
 * 语言切换时不会重渲染；这里的 hook 订阅了 locale，切换后立刻更新。
 */
export function useStatusLabel(): (status: GameStatus) => string {
  const t = useTranslate();
  return (status: GameStatus) => t(STATUS_KEY[status]);
}

export { STATUS_KEY as GAME_STATUS_I18N_KEYS };
