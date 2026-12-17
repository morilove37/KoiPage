/**
 * 固定短句目录（零自由文本 UGC）。
 *
 * 这张表必须与 `src-tauri/src/friends/interact.rs` 的 `PHRASE_CODES` / `REC_CODES`
 * 以及 `supabase/migrations/20261215133000_friend_interactions.sql` 的 CHECK 约束逐条一致。
 * 任何地方都不允许把用户自由输入的字符串当作短句发送或展示。
 */
export type PhraseCategory = 'ask' | 'rec' | 'reply' | 'ping';

export type PhraseCode =
  | 'ask_moe'
  | 'ask_folklore'
  | 'ask_nakige'
  | 'ask_mystery'
  | 'ask_scifi'
  | 'ask_plot'
  | 'ask_daily'
  | 'ask_short'
  | 'ask_classic'
  | 'rec_must_play'
  | 'rec_moe'
  | 'rec_folklore'
  | 'rec_story'
  | 'rec_cry'
  | 'rec_music'
  | 'rec_casual'
  | 'rec_for_you'
  | 'reply_thanks'
  | 'reply_wishlisted'
  | 'reply_played'
  | 'reply_next'
  | 'ping_what_playing';

export interface PhraseEntry {
  code: PhraseCode;
  category: PhraseCategory;
  /** 仅 `game_share` 可用的推荐附言为 `game_share`，其余为 `phrase`。 */
  kind: 'phrase' | 'game_share';
  /** 字典键，中文为默认文案。 */
  key: string;
}

/** 字典键：`friends.phrases.<camelCase code>`，如 `friends.phrases.askMoe`（键名规则不允许下划线）。 */
export function phraseKey(code: PhraseCode): string {
  return `friends.phrases.${code.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())}`;
}

const entry = (code: PhraseCode, category: PhraseCategory, kind: PhraseEntry['kind']): PhraseEntry => ({
  code, category, kind, key: phraseKey(code),
});

/** 22 条固定短句，顺序与计划文档表格一致。 */
export const PHRASE_CATALOG: readonly PhraseEntry[] = [
  entry('ask_moe', 'ask', 'phrase'),
  entry('ask_folklore', 'ask', 'phrase'),
  entry('ask_nakige', 'ask', 'phrase'),
  entry('ask_mystery', 'ask', 'phrase'),
  entry('ask_scifi', 'ask', 'phrase'),
  entry('ask_plot', 'ask', 'phrase'),
  entry('ask_daily', 'ask', 'phrase'),
  entry('ask_short', 'ask', 'phrase'),
  entry('ask_classic', 'ask', 'phrase'),
  entry('rec_must_play', 'rec', 'game_share'),
  entry('rec_moe', 'rec', 'game_share'),
  entry('rec_folklore', 'rec', 'game_share'),
  entry('rec_story', 'rec', 'game_share'),
  entry('rec_cry', 'rec', 'game_share'),
  entry('rec_music', 'rec', 'game_share'),
  entry('rec_casual', 'rec', 'game_share'),
  entry('rec_for_you', 'rec', 'game_share'),
  entry('reply_thanks', 'reply', 'phrase'),
  entry('reply_wishlisted', 'reply', 'phrase'),
  entry('reply_played', 'reply', 'phrase'),
  entry('reply_next', 'reply', 'phrase'),
  entry('ping_what_playing', 'ping', 'phrase'),
] as const;

const BY_CODE: ReadonlyMap<string, PhraseEntry> = new Map(PHRASE_CATALOG.map(item => [item.code, item]));

export function isPhraseCode(value: unknown): value is PhraseCode {
  return typeof value === 'string' && BY_CODE.has(value);
}

export function phraseEntry(code: unknown): PhraseEntry | null {
  return typeof code === 'string' ? BY_CODE.get(code) ?? null : null;
}

/** 某类消息可用的短句；`phrase` 必须选择其一，`game_share` 的 `rec_*` 为可选附言。 */
export function phrasesByKind(kind: 'phrase' | 'game_share'): PhraseEntry[] {
  return PHRASE_CATALOG.filter(item => item.kind === kind);
}

/** 某分类下的短句（求推荐 / 推游附言 / 快捷回复 / 轻互动）。 */
export function phrasesByCategory(category: PhraseCategory): PhraseEntry[] {
  return PHRASE_CATALOG.filter(item => item.category === category);
}

/**
 * 把 `phrase_code` 渲染成当前语言文案。未知或伪造的 code 返回空串，
 * 绝不把原始字符串回显到界面上。
 */
export function phraseLabel(code: string | null | undefined, t: (key: string) => string): string {
  const found = phraseEntry(code);
  return found ? t(found.key) : '';
}

/** 收到的 `game_share` 卡片可用的快捷回复。 */
export const SHARE_REPLY_CODES: readonly PhraseCode[] = ['reply_thanks', 'reply_wishlisted', 'reply_played', 'reply_next'];

/** 校验 `(kind, phraseCode)` 是否在固定白名单内——与 Rust / SQL 的规则一致。 */
export function validPhraseCode(kind: string, code: string | null | undefined): boolean {
  if (kind === 'phrase') return isPhraseCode(code) && BY_CODE.get(code)!.kind === 'phrase';
  if (kind === 'game_share') return code === null || code === undefined || (isPhraseCode(code) && BY_CODE.get(code)!.kind === 'game_share');
  return false;
}
