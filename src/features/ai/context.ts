/**
 * 界面上下文提示：用户正在浏览某部游戏时，让 AI 知道「这款/当前游戏」指谁。
 *
 * 纯函数、不依赖 React，方便单测。后端不接受客户端发来的 system 消息，
 * 所以上下文以用户消息前缀的形式附在本轮输入里；界面气泡仍只显示用户原文。
 */

/** 从当前路由路径解析正在浏览的游戏 id；不在详情页时返回 null。 */
export function parseBrowsingGameId(pathname: string): number | null {
  const match = /^\/library\/(\d+)(?:\/|$)/.exec(pathname);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** 给本轮用户输入附上当前浏览游戏提示；没有上下文时原样返回。 */
export function withBrowsingContext(text: string, gameId: number | null): string {
  if (gameId === null) return text;
  return `（界面上下文：用户当前正在浏览游戏库中 ID 为 ${gameId} 的游戏；若用户说「这款」「当前游戏」，通常指它。修改前仍需先用 list_games 查询确认。）\n${text}`;
}
