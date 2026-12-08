import { Channel, invoke } from '@tauri-apps/api/core';
import {
  initDatabase, gameGet, gamesList, gamesStats, gameUpdate, tagsList, tagCreate,
  settingsGet, settingsSet, metadataSearch, metadataDetail, metadataApply, playSessionsList,
} from '@/lib/db';
import { gameProcesses } from '@/features/launch/game-process';
import { useAppStore } from '@/store/app';
import type { GameListFilter, GamePatch } from '@/types/game';
import { gamesBatchUpdate } from '@/features/library/api';
import { applyLibraryFolders } from '@/features/library/data-store';
import { FOLDERS_KEY, parseFolders } from '@/features/library/folders';
import type { LibraryFolder } from '@/features/library/folders';
import {
  TOOLS, createToolExecutor, launchChecked,
  type ConfirmationPreview, type Message, type PlayHistoryEntry,
  type RouteProgressRecord, type SaveBackupDiff, type SaveBackupRecord,
} from './agent';

export interface AiConfig { baseUrl: string; model: string; hasKey: boolean }
export async function getConfig(): Promise<AiConfig> {
  await initDatabase(); return invoke<AiConfig>('ai_config_get');
}
export async function saveConfig(config: Pick<AiConfig, 'baseUrl' | 'model'>, apiKey: string, clearKey = false): Promise<AiConfig> {
  await initDatabase(); return invoke<AiConfig>('ai_config_save', { config: { baseUrl: config.baseUrl, model: config.model }, apiKey: apiKey || null, clearKey });
}
async function request<T>(payload: Record<string, unknown>, signal: AbortSignal, onDelta?: (text: string) => void): Promise<T> {
  await initDatabase(); signal.throwIfAborted();
  const id = crypto.randomUUID();
  const cancel = () => { void invoke('ai_cancel', { id }).catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  // 通道总是存在（后端参数是必需的）；测试连接时它收不到任何增量。
  const channel = new Channel<string>(onDelta ?? (() => {}));
  try { return await invoke<T>('ai_request', { request: { ...payload, id }, onDelta: channel }); }
  finally {
    signal.removeEventListener('abort', cancel);
    channel.onmessage = () => {};
  }
}
export function testConfig(config: Pick<AiConfig, 'baseUrl' | 'model'>, apiKey: string, signal: AbortSignal) {
  return request<{ ok: boolean; message: string }>({ test: true, config, apiKey: apiKey || null }, signal);
}
export function chat(messages: Message[], signal: AbortSignal, onDelta?: (text: string) => void): Promise<Message> {
  return request<Message>({ messages, tools: TOOLS }, signal, onDelta);
}
/**
 * 最近 days 天的游玩记录。
 *
 * 后端的 play_sessions_list 没有「按天数」参数，只有 limit 和游标；
 * 所以这里按天数反推一个足够大的 limit，再在本地按 startedAt 过滤，
 * 避免为了一个时间窗去翻十几页。
 */
async function playHistory(gameId: number | undefined, days: number): Promise<PlayHistoryEntry[]> {
  const since = Date.now() - days * 86_400_000;
  // 一次最多取 1000 条（后端上限），足够覆盖 365 天内的高强度游玩。
  const sessions = await playSessionsList(gameId, 1000);
  const inWindow = sessions.filter(item => Date.parse(item.startedAt) >= since);
  // 游玩记录表只有 game_id，没有标题；补一次全库标题表，AI 才能直接说出游戏名。
  const titles = new Map((await gamesList()).map(game => [game.id, game.title]));
  return inWindow.map(item => ({
    gameId: item.gameId,
    title: titles.get(item.gameId) ?? `#${item.gameId}`,
    startedAt: item.startedAt,
    endedAt: item.endedAt,
    durationSeconds: item.durationSeconds,
  }));
}
const routeProgress = {
  list: (gameId: number) => invoke<RouteProgressRecord[]>('route_progress_list', { gameId }),
  save: async (gameId: number, input: { route: string; achieved: boolean }) => {
    // achieved 在数据库里是 achieved_at 时间戳，不是布尔；未达成传 null。
    const achievedAt = input.achieved ? new Date().toISOString() : null;
    return invoke<RouteProgressRecord>('route_progress_save', { gameId, input: { route: input.route, achievedAt } });
  },
  remove: (routeId: number) => invoke<void>('route_progress_delete', { id: routeId }),
};
const saveBackup = {
  list: (gameId: number) => invoke<SaveBackupRecord[]>('save_backup_list', { gameId }),
  create: (gameId: number) => invoke<SaveBackupRecord>('save_backup_create', { gameId }),
  diff: (gameId: number, beforeId: string, afterId: string) => invoke<SaveBackupDiff>('save_backup_diff', { gameId, beforeId, afterId }),
};
export function executor(
  navigate: (path: string) => void,
  confirm: (preview: ConfirmationPreview) => Promise<boolean>,
  signal: AbortSignal,
) {
  return createToolExecutor({
    list: async filter => (await gamesList(filter as GameListFilter)).map(game => ({ ...game })),
    get: async id => ({ ...await gameGet(id) }), tags: tagsList, stats: gamesStats,
    update: (id, patch) => gameUpdate(id, patch as GamePatch),
    open: async id => { navigate(`/library/${id}`); },
    launch: id => launchChecked(gameProcesses, id, signal), confirmLaunch: title => confirm({ title: `启动「${title}」？`, detail: '将按该游戏已保存的启动配置运行。' }),
    confirm,
    batchUpdate: (ids, patch) => gamesBatchUpdate(ids, patch as Parameters<typeof gamesBatchUpdate>[1]),
    searchMetadata: (query, sources) => metadataSearch(query, (sources?.length ? sources : ['nextmoe', 'vndb', 'bangumi', '2dfan']) as Parameters<typeof metadataSearch>[1]),
    metadataDetail: (provider, externalId) => metadataDetail(provider as Parameters<typeof metadataDetail>[0], externalId) as unknown as Promise<Record<string, unknown>>,
    applyMetadata: (id, detail, fields, tagMode) => metadataApply(
      id, detail as unknown as Parameters<typeof metadataApply>[1], fields as Parameters<typeof metadataApply>[2],
      tagMode as Parameters<typeof metadataApply>[3],
    ),
    folders: async () => parseFolders(await settingsGet(FOLDERS_KEY)),
    saveFolders: async (folders: LibraryFolder[]) => {
      try {
        await settingsSet(FOLDERS_KEY, JSON.stringify(folders));
        // 游戏文件夹 renders the shared folder cache, so a folder edit made by
        // the assistant has to land there too instead of waiting for a reload.
        applyLibraryFolders(folders);
        return true;
      } catch { return false; }
    },
    createTag: (name, color) => tagCreate(name, color ?? null),
    playHistory,
    routeProgress,
    saveBackup,
    changed: () => useAppStore.getState().bumpPlayTimeRevision(),
  }, signal);
}
