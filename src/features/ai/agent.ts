/** Pure, testable agent protocol. Never dispatch model-supplied IPC names. */
import type { TokenUsage } from './pricing';
import { assignFolder, createFolder, removeFolderTree, renameFolder } from '../library/folders.ts';
import type { LibraryFolder } from '../library/folders.ts';
import type { Game } from '../../types/game.ts';
import { diffGame, diffSummary, type FieldDiff } from './diff-model.ts';
export interface ToolCall { id: string; type: 'function'; function: { name: string; arguments: string } }
export interface Message { role: 'user' | 'assistant' | 'tool'; content?: string | null; tool_calls?: ToolCall[]; tool_call_id?: string; usage?: TokenUsage }
export interface AgentEvent { kind: 'text' | 'tool' | 'thinking' | 'usage' | 'delta'; text: string; ok?: boolean; name?: string; detail?: string; usage?: TokenUsage }
class ToolInputError extends Error {}
/** 给操作记录补充具体游戏名，便于用户核对；只读取工具结果里的标题或搜索词。 */
function toolDetail(name: string, args: Record<string, unknown>, result: unknown): string | undefined {
  const record = result && typeof result === 'object' ? result as Record<string, unknown> : {};
  if (name === 'list_games') {
    const search = typeof args.search === 'string' ? args.search.trim() : '';
    if (search) return `搜索「${search.slice(0, 40)}」`;
    return typeof record.total === 'number' ? `${record.total} 部游戏` : undefined;
  }
  if (name === 'get_stats') return undefined;
  if (name === 'search_metadata') {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    const count = Array.isArray(record.candidates) ? record.candidates.length : 0;
    return query ? `搜索「${query.slice(0, 30)}」· ${count} 个候选` : undefined;
  }
  if (name === 'bulk_update') {
    const count = typeof record.updated === 'number' ? record.updated : undefined;
    return count === undefined ? undefined : `共 ${count} 部`;
  }
  if (name === 'manage_folder') {
    const folder = typeof record.folder === 'string' ? record.folder : '';
    if (folder) return folder.slice(0, 40);
    const count = Array.isArray(record.folders) ? record.folders.length : 0;
    return `${count} 个文件夹`;
  }
  if (name === 'create_tag') {
    const tag = typeof record.tag === 'string' ? record.tag : '';
    return tag ? tag.slice(0, 40) : undefined;
  }
  if (name === 'get_play_history') {
    const count = Array.isArray(record.sessions) ? record.sessions.length : 0;
    return `${count} 条游玩记录`;
  }
  if (name === 'bulk_search_metadata') {
    const count = Array.isArray(record.results) ? record.results.length : 0;
    return `查询 ${count} 部游戏`;
  }
  if (name === 'manage_route_progress') {
    const action = typeof record.action === 'string' ? record.action : '';
    if (action === 'list') return `${Array.isArray(record.routes) ? record.routes.length : 0} 条路线`;
    return typeof record.title === 'string' ? record.title.slice(0, 40) : undefined;
  }
  if (name === 'manage_save_backup') {
    const count = Array.isArray(record.backups) ? record.backups.length : 0;
    if (count) return `${count} 个备份`;
    return typeof record.title === 'string' ? record.title.slice(0, 40) : undefined;
  }
  const title = typeof record.title === 'string' ? record.title.trim() : '';
  return title ? title.slice(0, 40) : undefined;
}
export function launchChecked(controller: { start: (id: number, before: () => Promise<boolean>) => Promise<{ kind: string }> }, id: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return controller.start(id, async () => !signal.aborted);
}
const statuses = ['unplayed', 'wishlist', 'playing', 'completed', 'on_hold', 'dropped'];
const statusLabels: Record<string, string> = { unplayed: '未游玩', wishlist: '想玩', playing: '游玩中', completed: '已通关', on_hold: '搁置', dropped: '弃坑' };
const fieldLabels: Record<string, string> = { title: '标题', original_title: '原名', developer: '开发商', release_date: '发售日', description: '简介', rating: '评分', vndb_id: 'VNDB 编号', bangumi_id: 'Bangumi 编号', tags: '标签' };
const metadataProviders = ['nextmoe', 'vndb', 'bangumi', '2dfan'];
const metadataFields = ['title', 'original_title', 'developer', 'release_date', 'description', 'rating', 'vndb_id', 'bangumi_id', 'tags'];
const folderActions = ['list', 'create', 'rename', 'delete', 'assign', 'unassign'];
/**
 * 工具定义就是发给模型的 JSON Schema 原文。
 *
 * 这里刻意只接受四个参数：TOOLS 会被原样序列化进请求体，任何额外的本地字段
 * 都可能被严格校验的接口拒掉，所以确认逻辑放在执行器里，不挂在工具定义上。
 */
const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'function' as const,
  function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
});
const idSchema = { type: 'integer', description: '必须使用本轮 list_games 返回的游戏 ID' };
const idListSchema = { type: 'array', items: idSchema, minItems: 1, maxItems: 200, description: '必须全部来自本轮 list_games 返回的游戏 ID' };
export const TOOLS = [
  tool('list_games', '搜索游戏库。修改、打开、启动之前必须先查询目标。返回有限页，可用 nextOffset 继续。', {
    search: { type: 'string' }, status: { type: 'string', enum: statuses }, favoriteOnly: { type: 'boolean' },
    sort: { type: 'string', enum: ['title', 'rating', 'playTimeSeconds', 'lastPlayedAt'] },
    limit: { type: 'integer', minimum: 1, maximum: 50 }, offset: { type: 'integer', minimum: 0 },
  }),
  tool('get_game', '读取游戏资料、简介和标签。简介每页最多8000字符；nextDescriptionOffset非空时按该偏移继续读取，直到descriptionComplete=true，再翻译或改写完整简介。', {
    id: idSchema, descriptionOffset: { type: 'integer', minimum: 0, description: '首次从0开始，后续使用nextDescriptionOffset顺序读取' },
  }, ['id']),
  tool('get_stats', '读取游戏库数量、状态分布、收藏数和总游玩时长。', {}),
  tool('update_game', '按用户明确要求修改游戏资料，包括翻译后替换简介。每次写入前软件都会显示修改前后对照并要求用户确认，用户拒绝后不要重试。只传需要修改的字段。替换非空简介前须get_game完整读取原文，不得将片段当作全文；只修改用户指定内容。标签仅追加。', {
    id: idSchema, status: { type: 'string', enum: statuses }, favorite: { type: 'boolean' },
    title: { type: 'string', minLength: 1, maxLength: 500 },
    originalTitle: { type: ['string', 'null'], maxLength: 500 },
    developer: { type: ['string', 'null'], maxLength: 500 },
    releaseDate: { type: ['string', 'null'], description: 'YYYY-MM-DD格式的有效日期，null清空' },
    rating: { type: ['number', 'null'], minimum: 0, maximum: 10 },
    description: { type: ['string', 'null'], maxLength: 30000, description: '完整的新简介，保留段落；用户明确要求翻译并替换时直接保存，null清空' },
    addTags: { type: 'array', items: { type: 'string' }, maxItems: 20 },
  }, ['id']),
  tool('open_game', '在软件中打开已查询游戏的详情页面。', { id: idSchema }, ['id']),
  tool('launch_game', '启动已查询游戏，软件会要求用户确认。不要在用户拒绝后重试。', { id: idSchema }, ['id']),
  tool('bulk_update', '批量修改多部已查询游戏的共同字段。软件会先显示变更清单要求用户确认，用户拒绝后不要重试。只传需要修改的字段。', {
    ids: idListSchema, status: { type: 'string', enum: statuses }, favorite: { type: 'boolean' },
    addTags: { type: 'array', items: { type: 'string' }, maxItems: 20, description: '按名称追加标签，标签不存在会报错，请先用 create_tag' },
    removeTags: { type: 'array', items: { type: 'string' }, maxItems: 20, description: '按名称移除标签' },
  }, ['ids']),
  tool('search_metadata', '在资料源搜索候选条目，只返回候选列表，不写入任何内容。选定候选后再用 apply_metadata。', {
    query: { type: 'string', minLength: 1, maxLength: 200 },
    sources: { type: 'array', items: { type: 'string', enum: metadataProviders }, maxItems: 4 },
  }, ['query']),
  tool('apply_metadata', '把选定资料源条目写入已查询游戏。软件会先显示将写入的字段要求用户确认，用户拒绝后不要重试。', {
    id: idSchema,
    provider: { type: 'string', enum: metadataProviders },
    externalId: { type: 'string', minLength: 1, maxLength: 200, description: 'search_metadata 返回的 externalId' },
    fields: { type: 'array', items: { type: 'string', enum: metadataFields }, maxItems: 9, description: '不传则使用该条目的全部可用字段' },
    tagMode: { type: 'string', enum: ['merge', 'replace'], description: '默认 merge 合并标签' },
  }, ['id', 'provider', 'externalId']),
  tool('manage_folder', '管理自定义文件夹。list 只列出文件夹不写入；create 需要 name；rename 需要 folderId 与 name；delete 需要 folderId；assign 与 unassign 需要 folderId 与 ids。写操作都会先要求用户确认。', {
    action: { type: 'string', enum: folderActions },
    name: { type: 'string', minLength: 1, maxLength: 40 },
    folderId: { type: 'string', minLength: 1, maxLength: 100, description: '已有文件夹 ID，可用 action=list 查看' },
    ids: { type: 'array', items: idSchema, maxItems: 200 },
  }, ['action']),
  tool('create_tag', '创建新标签。同名标签已存在时直接复用，不重复创建。软件会先要求用户确认。', {
    name: { type: 'string', minLength: 1, maxLength: 80 },
    color: { type: 'string', maxLength: 40 },
  }, ['name']),
  tool('get_play_history', '读取最近一段时间的游玩记录，用来回答「我这周玩了什么」。不传 gameId 就是全库记录。', {
    gameId: { type: 'integer', description: '只查某一部游戏，必须是本轮 list_games 返回的 ID' },
    days: { type: 'integer', minimum: 1, maximum: 365, description: '统计最近多少天，默认 30' },
  }),
  tool('bulk_search_metadata', '一次为最多 10 部已查询游戏按标题搜索资料候选，只返回候选不写入。超过 10 部请分批调用。', {
    gameIds: { type: 'array', items: idSchema, minItems: 1, maxItems: 10, description: '必须全部来自本轮 list_games 返回的游戏 ID，最多 10 个' },
  }, ['gameIds']),
  tool('manage_route_progress', '管理某部游戏的路线/结局进度。list 只读取；save 需要 name（路线名），可用 achieved 标记是否达成；delete 需要 routeId。save 与 delete 会先要求用户确认。', {
    action: { type: 'string', enum: ['list', 'save', 'delete'] },
    gameId: idSchema,
    routeId: { type: 'integer', description: 'action=delete 时必填，来自 action=list 的结果' },
    name: { type: 'string', minLength: 1, maxLength: 120, description: 'action=save 时的路线或结局名' },
    achieved: { type: 'boolean', description: 'action=save 时是否已达成' },
  }, ['action', 'gameId']),
  tool('manage_save_backup', '查看和创建存档备份。list 列出已有备份；create 立即新建一个备份（会先要求用户确认）；diff 需要 backupId 与 otherBackupId，比较两个备份的文件差异。恢复与删除备份不在 AI 能力范围内。', {
    action: { type: 'string', enum: ['list', 'create', 'diff'] },
    gameId: idSchema,
    backupId: { type: 'string', maxLength: 100, description: '来自 action=list 的备份 ID' },
    otherBackupId: { type: 'string', maxLength: 100, description: 'action=diff 时作为对比基准的备份 ID' },
  }, ['action', 'gameId']),
];

type GameData = { id: number; title: string; [key: string]: unknown };
/** What the user is asked to approve before a write is executed. */
export interface ConfirmationPreview {
  title: string;
  detail?: string;
  items?: string[];
  /**
   * 逐字段的修改前后对照。带上它确认卡片会换成表格形式，
   * 用户能一眼看出哪一项被改、哪一项被清空。
   */
  diffs?: FieldDiff[];
}
/** 游玩记录里的一行，给 AI 回答「我这周玩了什么」用。 */
export interface PlayHistoryEntry { gameId: number; title: string; startedAt: string; endedAt: string | null; durationSeconds: number }
export interface RouteProgressRecord { id: number; gameId: number; route: string; ending: string; achievedAt: string | null; notes: string | null; position: number }
export interface SaveBackupRecord { id: string; createdAt: string; reason: string; files: number; bytes: number; sourcePath: string }
export interface SaveBackupDiffEntry { path: string; beforeBytes: number | null; afterBytes: number | null }
export interface SaveBackupDiff { before: string; after: string; added: SaveBackupDiffEntry[]; removed: SaveBackupDiffEntry[]; changed: SaveBackupDiffEntry[]; unchanged: number }
export interface ToolDependencies {
  list: (filter: { search?: string; status?: string; favoriteOnly?: boolean }) => Promise<GameData[]>;
  get: (id: number) => Promise<GameData>;
  tags: () => Promise<Array<{ id: number; name: string }>>;
  stats: () => Promise<unknown>;
  update: (id: number, patch: Record<string, unknown>) => Promise<unknown>;
  open: (id: number) => Promise<void>;
  launch: (id: number) => Promise<{ kind: string }>;
  confirmLaunch: (title: string) => Promise<boolean>;
  /** Approve a batch write; resolves false when the user declines or stops. */
  confirm: (preview: ConfirmationPreview) => Promise<boolean>;
  batchUpdate: (ids: number[], patch: Record<string, unknown>) => Promise<number>;
  searchMetadata: (query: string, sources?: string[]) => Promise<unknown>;
  metadataDetail: (provider: string, externalId: string) => Promise<Record<string, unknown>>;
  applyMetadata: (id: number, detail: Record<string, unknown>, fields: string[], tagMode?: string) => Promise<unknown>;
  folders: () => Promise<LibraryFolder[]>;
  saveFolders: (folders: LibraryFolder[]) => Promise<boolean>;
  createTag: (name: string, color?: string) => Promise<{ id: number; name: string }>;
  /** 最近 days 天的游玩记录，gameId 为空表示全库。 */
  playHistory: (gameId: number | undefined, days: number) => Promise<PlayHistoryEntry[]>;
  routeProgress: {
    list: (gameId: number) => Promise<RouteProgressRecord[]>;
    save: (gameId: number, input: { route: string; achieved: boolean }) => Promise<RouteProgressRecord>;
    remove: (routeId: number) => Promise<void>;
  };
  saveBackup: {
    list: (gameId: number) => Promise<SaveBackupRecord[]>;
    create: (gameId: number) => Promise<SaveBackupRecord>;
    diff: (gameId: number, beforeId: string, afterId: string) => Promise<SaveBackupDiff>;
  };
  changed: () => void;
}
/** 游戏行上的标签是 id 列表；确认表要给人看，先换成名称（未知 id 保留为 #id）。 */
function tagNamesOf(game: Record<string, unknown>, names: ReadonlyMap<number, string>): string[] {
  if (!Array.isArray(game.tags)) return [];
  return game.tags.map(id => names.get(Number(id)) ?? `#${String(id)}`);
}
function project(game: GameData) {
  const result: Record<string, unknown> = {};
  for (const key of ['id', 'title', 'originalTitle', 'developer', 'releaseDate', 'status', 'rating', 'favorite', 'playTimeSeconds', 'lastPlayedAt']) {
    if (game[key] !== undefined) result[key] = game[key];
  }
  return result;
}
/**
 * 批量修改的差异合并。
 *
 * 一次改 N 部游戏时逐部列行会让确认表爆炸，所以按字段合并：同一个字段
 * 只留一行，「修改前」把各部游戏的不同旧值并列出来，用户仍然能看到
 * 哪几部会被改动。只为真正会变的游戏产生行，已经符合目标的游戏不出现。
 */
function mergeDiffs(perGame: readonly FieldDiff[][]): FieldDiff[] {
  const merged = new Map<string, FieldDiff>();
  for (const diffs of perGame) {
    for (const diff of diffs) {
      const existing = merged.get(diff.field);
      if (!existing) { merged.set(diff.field, { ...diff }); continue; }
      const seen = existing.before.split(' / ');
      if (!seen.includes(diff.before)) existing.before = `${existing.before} / ${diff.before}`;
    }
  }
  return [...merged.values()];
}
function integer(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new ToolInputError(`${name} 参数无效`);
  return value;
}
/** Accept only ids from the current session's list_games results. */
function knownIds(value: unknown, known: Set<number>, name: string): number[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 200) throw new ToolInputError(`${name} 参数无效`);
  const ids = [...new Set(value.map(item => integer(item, name, 1, Number.MAX_SAFE_INTEGER)))];
  for (const id of ids) if (!known.has(id)) throw new ToolInputError('请先查询游戏，使用查询结果中的 ID');
  return ids;
}
function nameList(value: unknown, name: string, max = 20): string[] {
  if (!Array.isArray(value) || value.length > max) throw new ToolInputError(`${name} 参数无效`);
  const names = value.map(item => {
    if (typeof item !== 'string' || !item.trim() || item.length > 80) throw new ToolInputError(`${name} 参数无效`);
    return item.trim();
  });
  return [...new Set(names)];
}
/**
 * Control characters must never reach the database.
 *
 * Written as a code-point walk rather than a regex literal because the set is
 * "everything below U+0020 except the ones we allow", which reads badly as a
 * character class and trips `no-control-regex`. `allowWhitespace` decides
 * whether tab, newline, and carriage return survive: multi-line fields keep
 * them, single-line fields do not.
 */
function hasControlCharacter(value: string, allowWhitespace: boolean): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0x20) continue;
    const whitespace = code === 0x09 || code === 0x0a || code === 0x0d;
    if (!(allowWhitespace && whitespace)) return true;
  }
  return false;
}
function singleLine(value: unknown, name: string, max: number): string {
  if (typeof value !== 'string') throw new ToolInputError(`${name} 参数无效`);
  const text = value.trim();
  if (!text || text.length > max || hasControlCharacter(text, false)) throw new ToolInputError(`${name} 内容无效或超过 ${max} 字符`);
  return text;
}
/** Stable-enough folder id without touching the model-supplied data. */
function newFolderId(existing: LibraryFolder[]): string {
  const taken = new Set(existing.map(folder => folder.id));
  for (let attempt = 0; attempt < 8; attempt++) {
    const id = `folder-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    if (!taken.has(id)) return id;
  }
  throw new ToolInputError('无法生成新的文件夹标识，请重试');
}
export function createToolExecutor(deps: ToolDependencies, signal?: AbortSignal) {
  const known = new Set<number>();
  const titles = new Map<number, string>();
  const descriptionReads = new Map<number, { source: string; until: number }>();
  return async (call: ToolCall): Promise<Record<string, unknown>> => {
    signal?.throwIfAborted();
    const definition = TOOLS.find(t => t.function.name === call.function.name);
    if (!definition) throw new ToolInputError('不支持这个操作');
    const args: Record<string, unknown> = JSON.parse(call.function.arguments);
    if (!args || Array.isArray(args) || typeof args !== 'object') throw new ToolInputError('工具参数必须为对象');
    for (const key of Object.keys(args)) if (!(key in definition.function.parameters.properties)) throw new ToolInputError(`不支持的参数：${key}`);
    for (const key of definition.function.parameters.required) if (!(key in args)) throw new ToolInputError(`缺少参数：${key}`);
    const name = call.function.name;
    if ('status' in args && !statuses.includes(args.status as string)) throw new ToolInputError('游戏状态无效');
    if (name === 'list_games') {
      if ('search' in args && (typeof args.search !== 'string' || args.search.length > 200)) throw new ToolInputError('搜索关键词无效');
      if ('favoriteOnly' in args && typeof args.favoriteOnly !== 'boolean') throw new ToolInputError('收藏筛选无效');
      const sort = args.sort ?? 'title';
      if (!['title', 'rating', 'playTimeSeconds', 'lastPlayedAt'].includes(sort as string)) throw new ToolInputError('排序字段无效');
      const limit = integer(args.limit ?? 30, 'limit', 1, 50);
      const offset = integer(args.offset ?? 0, 'offset', 0, 1000000);
      const games = await deps.list({ search: args.search as string | undefined, status: args.status as string | undefined, favoriteOnly: args.favoriteOnly as boolean | undefined });
      games.sort((a, b) => {
        if (sort === 'title') return String(a.title).localeCompare(String(b.title));
        if (sort === 'lastPlayedAt') return String(b.lastPlayedAt ?? '').localeCompare(String(a.lastPlayedAt ?? ''));
        return Number(b[sort as string] ?? -1) - Number(a[sort as string] ?? -1) || a.id - b.id;
      });
      const page = games.slice(offset, offset + limit);
      for (const g of page) { known.add(g.id); titles.set(g.id, String(g.title)); }
      return { total: games.length, games: page.map(project), nextOffset: offset + limit < games.length ? offset + limit : null };
    }
    if (name === 'get_stats') return { stats: await deps.stats() };
    if (name === 'search_metadata') {
      const query = singleLine(args.query, 'query', 200);
      if ('sources' in args) {
        if (!Array.isArray(args.sources) || args.sources.length > 4 || args.sources.some(s => !metadataProviders.includes(s as string))) throw new ToolInputError('资料源参数无效');
      }
      const result = await deps.searchMetadata(query, args.sources as string[] | undefined) as Record<string, unknown>;
      signal?.throwIfAborted();
      const candidates = Array.isArray(result.candidates) ? result.candidates as Array<Record<string, unknown>> : [];
      return {
        query,
        candidates: candidates.slice(0, 20).map(item => ({
          provider: item.provider, externalId: item.externalId, title: item.title, originalTitle: item.originalTitle,
          releaseDate: item.releaseDate, rating: item.rating, sourceLabel: item.sourceLabel,
        })),
        errors: Array.isArray(result.errors) ? result.errors : [],
      };
    }
    if (name === 'create_tag') {
      const tagName = singleLine(args.name, 'name', 80);
      const color = 'color' in args ? singleLine(args.color, 'color', 40) : undefined;
      const tags = await deps.tags();
      const existing = tags.find(tag => tag.name.trim().toLowerCase() === tagName.toLowerCase());
      if (existing) return { created: false, reused: true, tag: existing.name, id: existing.id };
      if (!(await deps.confirm({ title: `创建标签「${tagName}」？`, detail: '标签会出现在标签页和筛选条件中。' }))) return { cancelled: true, tag: tagName };
      signal?.throwIfAborted();
      const created = await deps.createTag(tagName, color);
      deps.changed();
      return { created: true, tag: created.name, id: created.id };
    }
    if (name === 'manage_folder') {
      const action = args.action as string;
      if (!folderActions.includes(action)) throw new ToolInputError('文件夹操作无效');
      const folders = await deps.folders();
      const folderOf = (folderId: unknown) => {
        const id = singleLine(folderId, 'folderId', 100);
        const folder = folders.find(item => item.id === id);
        if (!folder) throw new ToolInputError('文件夹不存在，请先用 action=list 查看');
        return folder;
      };
      if (action === 'list') return { folders: folders.map(folder => ({ id: folder.id, name: folder.name, parentId: folder.parentId ?? null, gameCount: folder.gameIds.length })) };
      let next: LibraryFolder[]; let preview: ConfirmationPreview;
      if (action === 'create') {
        const folderName = singleLine(args.name, 'name', 40);
        next = createFolder(folders, folderName, newFolderId(folders));
        preview = { title: `创建文件夹「${folderName}」？`, detail: '文件夹只保存在本机，不影响游戏文件。' };
      } else if (action === 'rename') {
        const folder = folderOf(args.folderId);
        const folderName = singleLine(args.name, 'name', 40);
        next = renameFolder(folders, folder.id, folderName);
        preview = { title: `把文件夹「${folder.name}」改名为「${folderName}」？` };
      } else if (action === 'delete') {
        const folder = folderOf(args.folderId);
        next = removeFolderTree(folders, folder.id);
        preview = { title: `删除文件夹「${folder.name}」？`, detail: '只会删除文件夹分类，不会删除游戏，也不会删除硬盘上的文件。' };
      } else {
        const folder = folderOf(args.folderId);
        const ids = knownIds(args.ids, known, 'ids');
        next = assignFolder(folders, folder.id, ids, action === 'assign');
        preview = {
          title: action === 'assign' ? `把 ${ids.length} 部游戏加入「${folder.name}」？` : `把 ${ids.length} 部游戏移出「${folder.name}」？`,
          items: ids.slice(0, 12).map(id => titles.get(id) ?? `#${id}`),
        };
      }
      if (!(await deps.confirm(preview))) return { cancelled: true, action };
      signal?.throwIfAborted();
      if (!(await deps.saveFolders(next))) return { error: '保存文件夹失败，请稍后重试' };
      deps.changed();
      return { action, saved: true };
    }
    if (name === 'bulk_update') {
      const ids = knownIds(args.ids, known, 'ids');
      const patch: Record<string, unknown> = {};
      if ('status' in args) patch.status = args.status;
      if ('favorite' in args) {
        if (typeof args.favorite !== 'boolean') throw new ToolInputError('收藏参数无效');
        patch.favorite = args.favorite;
      }
      const addNames = 'addTags' in args ? nameList(args.addTags, 'addTags') : [];
      const removeNames = 'removeTags' in args ? nameList(args.removeTags, 'removeTags') : [];
      let tagNamesById = new Map<number, string>();
      if (addNames.length || removeNames.length) {
        const tags = await deps.tags();
        tagNamesById = new Map(tags.map(tag => [tag.id, tag.name]));
        const byName = new Map(tags.map(tag => [tag.name.trim().toLowerCase(), tag.id]));
        const resolve = (names: string[], label: string) => names.map(tagName => {
          const id = byName.get(tagName.toLowerCase());
          if (id === undefined) throw new ToolInputError(`${label}中的标签「${tagName}」不存在，请先用 create_tag 创建`);
          return id;
        });
        const addTagIds = resolve(addNames, 'addTags');
        const removeTagIds = resolve(removeNames, 'removeTags');
        if (addTagIds.some(id => removeTagIds.includes(id))) throw new ToolInputError('同一个标签不能同时添加和移除');
        if (addTagIds.length) patch.addTagIds = addTagIds;
        if (removeTagIds.length) patch.removeTagIds = removeTagIds;
      }
      if (!Object.keys(patch).length) throw new ToolInputError('没有需要修改的内容');
      const changes: string[] = [];
      if ('status' in patch) changes.push(`状态改为「${statusLabels[patch.status as string] ?? patch.status}」`);
      if ('favorite' in patch) changes.push(patch.favorite ? '加入收藏' : '取消收藏');
      if (addNames.length) changes.push(`追加标签 ${addNames.join('、')}`);
      if (removeNames.length) changes.push(`移除标签 ${removeNames.join('、')}`);
      // 一次 list 拿全库快照来算差异，比逐部 get 省得多；批量最多 200 部，逐部取会打爆 IPC。
      const snapshot = new Map((await deps.list({})).map(game => [game.id, game]));
      signal?.throwIfAborted();
      const diffs = mergeDiffs(ids.map(id => {
        const before = snapshot.get(id);
        if (!before) return [];
        const after: Partial<Game> = {};
        if ('status' in patch) after.status = patch.status as Game['status'];
        if ('favorite' in patch) after.favorite = patch.favorite as Game['favorite'];
        const beforeWithTags = { ...before, tagNames: tagNamesOf(before, tagNamesById) } as unknown as Game;
        if (addNames.length || removeNames.length) {
          const current = tagNamesOf(before, tagNamesById);
          const next = [...current.filter(name => !removeNames.includes(name)), ...addNames.filter(name => !current.includes(name))];
          (after as Record<string, unknown>).tagNames = next;
        }
        return diffGame(beforeWithTags, after);
      }));
      if (!(await deps.confirm({
        title: `批量修改 ${ids.length} 部游戏？`, detail: changes.join('；'),
        items: ids.slice(0, 12).map(id => titles.get(id) ?? `#${id}`),
        diffs,
      }))) return { cancelled: true };
      signal?.throwIfAborted();
      const updated = await deps.batchUpdate(ids, patch);
      deps.changed();
      return { updated, changes };
    }
    if (name === 'apply_metadata') {
      const id = integer(args.id, 'id', 1, Number.MAX_SAFE_INTEGER);
      if (!known.has(id)) throw new ToolInputError('请先查询游戏，使用查询结果中的 ID');
      const provider = args.provider as string;
      if (!metadataProviders.includes(provider)) throw new ToolInputError('资料源无效');
      const externalId = singleLine(args.externalId, 'externalId', 200);
      const tagMode = 'tagMode' in args ? args.tagMode as string : 'merge';
      if (tagMode !== 'merge' && tagMode !== 'replace') throw new ToolInputError('标签模式无效');
      const detail = await deps.metadataDetail(provider, externalId);
      signal?.throwIfAborted();
      const available = metadataFields.filter(field => {
        const value = detail[field === 'original_title' ? 'titleOriginal' : field === 'release_date' ? 'releaseDate' : field === 'vndb_id' ? 'vndbId' : field === 'bangumi_id' ? 'bangumiId' : field];
        if (field === 'tags') return Array.isArray(detail.tags) && detail.tags.length > 0;
        return value !== undefined && value !== null && String(value).trim() !== '';
      });
      let fields = available;
      if ('fields' in args) {
        if (!Array.isArray(args.fields) || !args.fields.length || args.fields.some(f => !metadataFields.includes(f as string))) throw new ToolInputError('字段参数无效');
        fields = [...new Set(args.fields as string[])];
        const missing = fields.filter(field => !available.includes(field));
        if (missing.length) throw new ToolInputError(`该条目没有这些字段：${missing.join('、')}`);
      }
      if (!fields.length) throw new ToolInputError('该条目没有可写入的字段');
      const target = await deps.get(id);
      signal?.throwIfAborted();
      const gameTitle = titles.get(id) ?? String(target.title ?? '');
      // 把资料条目的字段名翻译成游戏字段名，再交给 diff-model 统一算差异。
      const asPatch: Record<string, unknown> = {};
      for (const field of fields) {
        if (field === 'tags') continue;
        const key = field === 'original_title' ? 'titleOriginal' : field === 'release_date' ? 'releaseDate'
          : field === 'vndb_id' ? 'vndbId' : field === 'bangumi_id' ? 'bangumiId' : field;
        asPatch[key] = detail[key] ?? null;
      }
      const diffs = diffGame(target as unknown as Game, asPatch as Partial<Game>);
      if (!(await deps.confirm({
        title: `把资料写入「${gameTitle}」？`,
        detail: `来源 ${provider} · 将写入 ${fields.length} 个字段`,
        items: fields.map(field => fieldLabels[field] ?? field),
        diffs,
      }))) return { cancelled: true, id };
      signal?.throwIfAborted();
      const applied = await deps.applyMetadata(id, detail, fields, tagMode);
      deps.changed();
      return { applied: true, id, title: gameTitle, fields, result: applied };
    }
    if (name === 'get_play_history') {
      const days = integer(args.days ?? 30, 'days', 1, 365);
      let gameId: number | undefined;
      if ('gameId' in args) {
        gameId = integer(args.gameId, 'gameId', 1, Number.MAX_SAFE_INTEGER);
        if (!known.has(gameId)) throw new ToolInputError('请先查询游戏，使用查询结果中的 ID');
      }
      const sessions = await deps.playHistory(gameId, days);
      signal?.throwIfAborted();
      // 数据库里的游玩记录没有备注列，所以这里给出的是「哪天玩的、玩了多久、玩的是哪部」，
      // 不编造一个不存在的人工备注字段。
      return {
        days,
        gameId: gameId ?? null,
        totalSeconds: sessions.reduce((sum, item) => sum + Math.max(0, item.durationSeconds), 0),
        sessions: sessions.slice(0, 100).map(item => ({
          gameId: item.gameId, title: item.title, startedAt: item.startedAt,
          endedAt: item.endedAt, durationSeconds: item.durationSeconds,
          minutes: Math.round(item.durationSeconds / 60),
        })),
      };
    }
    if (name === 'bulk_search_metadata') {
      if (!Array.isArray(args.gameIds) || args.gameIds.length > 10) {
        // 上游资料站有速率限制，一次几十部会直接被封；让模型分批而不是替它硬扛。
        throw new ToolInputError('一次最多查询 10 部游戏，请分批调用');
      }
      const ids = knownIds(args.gameIds, known, 'gameIds');
      const results: Array<Record<string, unknown>> = [];
      for (const gameId of ids) {
        signal?.throwIfAborted();
        const game = await deps.get(gameId);
        const query = String(game.title ?? '').trim();
        if (!query) { results.push({ gameId, title: '', candidates: [] }); continue; }
        const raw = await deps.searchMetadata(query) as Record<string, unknown>;
        const candidates = Array.isArray(raw.candidates) ? raw.candidates as Array<Record<string, unknown>> : [];
        results.push({
          gameId,
          title: query,
          candidates: candidates.slice(0, 5).map(item => ({
            source: item.provider,
            externalId: item.externalId,
            title: item.title,
            developer: item.developer ?? null,
            releaseDate: item.releaseDate ?? null,
            score: item.rating ?? null,
            coverUrl: item.coverUrl ?? null,
          })),
        });
      }
      signal?.throwIfAborted();
      return { results, truncated: false };
    }
    if (name === 'manage_route_progress') {
      const action = args.action as string;
      if (action !== 'list' && action !== 'save' && action !== 'delete') throw new ToolInputError('路线操作无效');
      const gameId = integer(args.gameId, 'gameId', 1, Number.MAX_SAFE_INTEGER);
      if (!known.has(gameId)) throw new ToolInputError('请先查询游戏，使用查询结果中的 ID');
      if (action === 'list') {
        const routes = await deps.routeProgress.list(gameId);
        signal?.throwIfAborted();
        return { action, gameId, routes };
      }
      if (action === 'save') {
        const route = singleLine(args.name, 'name', 120);
        const achieved = 'achieved' in args ? args.achieved === true : false;
        const preview: ConfirmationPreview = {
          title: `记录「${titles.get(gameId) ?? `#${gameId}`}」的路线「${route}」？`,
          detail: achieved ? '标记为已达成。' : '标记为未达成。',
          items: [route],
        };
        if (!(await deps.confirm(preview))) return { cancelled: true, action, gameId };
        signal?.throwIfAborted();
        const record = await deps.routeProgress.save(gameId, { route, achieved });
        deps.changed();
        return { action, gameId, route: record };
      }
      const routeId = integer(args.routeId, 'routeId', 1, Number.MAX_SAFE_INTEGER);
      // 删除路线进度不可撤销，但它的影响范围只有一条路线记录，所以仍允许确认后执行；
      // 真正的不可逆操作（备份恢复）根本不暴露给模型。
      const existing = await deps.routeProgress.list(gameId);
      signal?.throwIfAborted();
      const target = existing.find(item => item.id === routeId);
      if (!target) throw new ToolInputError('路线记录不存在，请先用 action=list 查看');
      if (!(await deps.confirm({
        title: `删除路线记录「${target.route}」？`,
        detail: '只删除这条进度记录，不会影响游戏文件。',
        items: [target.route],
      }))) return { cancelled: true, action, gameId };
      signal?.throwIfAborted();
      await deps.routeProgress.remove(routeId);
      deps.changed();
      return { action, gameId, deleted: routeId };
    }
    if (name === 'manage_save_backup') {
      const action = args.action as string;
      if (action !== 'list' && action !== 'create' && action !== 'diff') throw new ToolInputError('备份操作无效');
      const gameId = integer(args.gameId, 'gameId', 1, Number.MAX_SAFE_INTEGER);
      if (!known.has(gameId)) throw new ToolInputError('请先查询游戏，使用查询结果中的 ID');
      const title = titles.get(gameId) ?? `#${gameId}`;
      if (action === 'list') {
        const backups = await deps.saveBackup.list(gameId);
        signal?.throwIfAborted();
        return { action, gameId, backups };
      }
      if (action === 'create') {
        if (!(await deps.confirm({
          title: `为「${title}」新建存档备份？`,
          detail: '会把当前存档目录复制一份到本地备份区，不会修改游戏存档。',
        }))) return { cancelled: true, action, gameId };
        signal?.throwIfAborted();
        const backup = await deps.saveBackup.create(gameId);
        deps.changed();
        return { action, gameId, backup };
      }
      const backupId = singleLine(args.backupId, 'backupId', 100);
      const otherBackupId = singleLine(args.otherBackupId, 'otherBackupId', 100);
      if (backupId === otherBackupId) throw new ToolInputError('请选择两个不同的备份进行对比');
      const diff = await deps.saveBackup.diff(gameId, otherBackupId, backupId);
      signal?.throwIfAborted();
      return { action, gameId, diff };
    }
    const id = integer(args.id, 'id', 1, Number.MAX_SAFE_INTEGER);
    if (!known.has(id)) throw new ToolInputError('请先查询游戏，使用查询结果中的 ID');
    const game = await deps.get(id);
    signal?.throwIfAborted();
    if (name === 'get_game') {
      const description = String(game.description ?? '');
      const offset = integer(args.descriptionOffset ?? 0, 'descriptionOffset', 0, description.length);
      const previous = descriptionReads.get(id);
      if (offset > 0 && (!previous || previous.source !== description || offset > previous.until)) {
        throw new ToolInputError('简介尚未顺序读取或已改变，请从descriptionOffset=0重新读取');
      }
      const end = Math.min(description.length, offset + 8000);
      const tags = await deps.tags();
      signal?.throwIfAborted();
      const until = offset === 0 ? end : Math.max(previous!.until, end);
      descriptionReads.set(id, { source: description, until });
      return { ...project(game), description: description.slice(offset, end), descriptionOffset: offset,
        descriptionLength: description.length, nextDescriptionOffset: end < description.length ? end : null,
        descriptionComplete: until >= description.length,
        tags: tags.filter(t => Array.isArray(game.tags) && game.tags.includes(t.id)).map(t => t.name) };
    }
    if (name === 'update_game') {
      const patch: Record<string, unknown> = {};
      for (const field of ['title', 'originalTitle', 'developer', 'releaseDate', 'description']) {
        if (!(field in args)) continue;
        const value = args[field];
        if (value === null && field !== 'title') { patch[field] = null; continue; }
        const max = field === 'description' ? 30000 : 500;
        if (typeof value !== 'string' || value.length > max || hasControlCharacter(value, true)) throw new ToolInputError(`${field} 内容无效或超过 ${max} 字符`);
        if (field !== 'description' && /[\r\n\t]/.test(value)) throw new ToolInputError(`${field} 不能包含换行或制表符`);
        if (field === 'title' && !value.trim()) throw new ToolInputError('游戏标题不能为空');
        if (field === 'releaseDate' && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(`${value}T00:00:00Z`)) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value)) {
          throw new ToolInputError('发售日期必须为有效的 YYYY-MM-DD 日期，清空请传 null');
        }
        patch[field] = field === 'description' ? value : value.trim();
      }
      if ('rating' in args) {
        const rating = args.rating;
        if (rating !== null && (typeof rating !== 'number' || !Number.isFinite(rating) || rating < 0 || rating > 10)) throw new ToolInputError('评分必须为0到10之间的数字，清空请传null');
        patch.rating = rating;
      }
      if ('description' in patch && String(game.description ?? '').length > 0) {
        const read = descriptionReads.get(id);
        if (!read || read.source !== game.description) throw new ToolInputError('请重新读取当前完整简介后再替换');
        if (read.until < read.source.length) throw new ToolInputError('请先使用get_game顺序读取完整简介，再保存完整译文或改写内容');
      }
      if ('status' in args) patch.status = args.status;
      if ('favorite' in args) {
        if (typeof args.favorite !== 'boolean') throw new ToolInputError('收藏参数无效');
        patch.favorite = args.favorite ? 1 : 0;
      }
      if ('addTags' in args) {
        if (!Array.isArray(args.addTags) || args.addTags.length > 20 || args.addTags.some(t => typeof t !== 'string' || !t.trim() || t.length > 80)) throw new ToolInputError('标签参数无效');
        if (args.addTags.length) patch.tagNames = [...new Set(args.addTags.map(t => (t as string).trim()))];
      }
      if (!Object.keys(patch).length) throw new ToolInputError('没有需要修改的内容');
      // 写操作一律先给用户看差异：AI 说「改好了」和数据库里真的改了是两件事。
      // 标签补丁是名称列表，旧值要把 id 换成名称后再比较，否则「仅追加标签」会被判成空差异。
      let beforeTags: string[] = [];
      let diffPatch: Record<string, unknown> = patch;
      if ('tagNames' in patch) {
        const tags = await deps.tags();
        beforeTags = tagNamesOf(game, new Map(tags.map(tag => [tag.id, tag.name])));
        if (Array.isArray(patch.tagNames)) {
          // 后端 attach_tag_names 是追加语义而非替换，diff 必须展示追加后的并集，
          // 否则会把游戏已有标签误标成被删除。
          const seen = new Set(beforeTags.map(tag => tag.toLowerCase()));
          const merged = [...beforeTags];
          for (const tag of patch.tagNames as string[]) {
            if (!seen.has(tag.toLowerCase())) {
              seen.add(tag.toLowerCase());
              merged.push(tag);
            }
          }
          diffPatch = { ...patch, tagNames: merged };
        }
      }
      const diffs = diffGame(
        { ...game, tagNames: beforeTags } as unknown as Game,
        diffPatch as Partial<Game>,
      );
      const summary = diffSummary(diffs);
      if (!(await deps.confirm({ title: `修改「${String(game.title ?? '')}」？`, detail: summary, diffs }))) {
        return { cancelled: true, id };
      }
      signal?.throwIfAborted();
      await deps.update(id, patch);
      if ('description' in patch) descriptionReads.delete(id);
      deps.changed();
      const changes = { ...patch };
      if (typeof changes.description === 'string') changes.description = { characters: changes.description.length, preview: changes.description.slice(0, 200) };
      return { updated: true, id, title: patch.title ?? game.title, changes };
    }
    if (name === 'open_game') { await deps.open(id); return { opened: true, id, title: game.title }; }
    if (!(await deps.confirmLaunch(game.title))) return { cancelled: true, id, title: game.title };
    signal?.throwIfAborted();
    const result = await deps.launch(id);
    return { id, title: game.title, started: result.kind === 'started', state: result.kind };
  };
}

export async function runAgent(options: {
  history: Message[]; signal: AbortSignal;
  request: (messages: Message[], onDelta: (text: string) => void) => Promise<Message>;
  execute: (call: ToolCall) => Promise<unknown>;
  onEvent: (event: AgentEvent) => void;
}) {
  const { history, signal, request, execute, onEvent } = options;
  // 不设轮数或单次操作数上限：持续执行，直到模型给出最终回复、用户停止或出错。
  while (true) {
    signal.throwIfAborted();
    onEvent({ kind: 'thinking', text: '正在思考…' });
    // 增量文本先显示，整段回复到达后就不再重复播一遍。
    let streamed = false;
    const message = await request(history, (text) => {
      if (!text) return;
      streamed = true;
      onEvent({ kind: 'delta', text });
    });
    signal.throwIfAborted();
    if (message.usage) onEvent({ kind: 'usage', text: '', usage: message.usage });
    const calls = message.tool_calls ?? [];
    // Do not retain the assistant's unpaired calls on interruption. Rebuild a
    // complete protocol turn before committing it to conversational history.
    const turn: Message[] = [message];
    try {
      if (message.content && !streamed) onEvent({ kind: 'text', text: message.content });
      for (const call of calls) {
        signal.throwIfAborted();
        onEvent({ kind: 'thinking', text: `正在执行 ${call.function.name}…` });
        let result: unknown; let ok = true; let localError: string | undefined;
        try { result = await execute(call); }
        catch (error) {
          signal.throwIfAborted(); ok = false;
          localError = error instanceof Error ? error.message : String(error);
          // IPC errors can contain executable/database paths. Keep diagnostics
          // in the local trace; send only a stable failure description upstream.
          result = { error: error instanceof ToolInputError ? error.message : '操作失败，请告知用户查看本地操作记录，检查参数或游戏配置；不要自动重试。' };
        }
        let args: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(call.function.arguments || '{}');
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
        } catch { /* 参数格式错误已由执行器处理 */ }
        // Report completed effects even if Stop arrived while an existing IPC
        // was finishing; stop only prevents subsequent operations.
        onEvent({ kind: 'tool', name: call.function.name, detail: toolDetail(call.function.name, args, result), text: `${call.function.name}：${localError ?? JSON.stringify(result)}`, ok });
        turn.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
      }
      signal.throwIfAborted();
    } catch (error) {
      // Retain completed results with explicit cancelled placeholders for the
      // rest so a later user message never silently replays previous writes.
      for (const call of calls.slice(turn.length - 1)) turn.push({ role: 'tool', tool_call_id: call.id, content: '{"cancelled":true,"message":"用户已停止后续操作"}' });
      history.push(...turn);
      throw error;
    }
    history.push(...turn);
    if (!calls.length) {
      if (!message.content?.trim()) throw new Error('模型没有返回有效内容，请检查模型和接口兼容性');
      return;
    }
  }
}
