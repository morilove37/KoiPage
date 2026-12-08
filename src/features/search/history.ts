/**
 * 库页搜索历史。
 *
 * 为什么放 settings 而不是 localStorage：库数据本身存在 SQLite，
 * 设置项走同一条 IPC 通道才能在重装/换机器（导出配置）后保持一致。
 */
import { settingsGet, settingsSet } from '@/lib/db';

export const SEARCH_HISTORY_KEY = 'koipage.library.search-history.v1';

/** 12 条：再多下拉里就得滚动了，反而不好点。 */
export const SEARCH_HISTORY_LIMIT = 12;

/** 单条长度上限，和搜索框本身的实用长度对齐，避免脏数据把面板撑爆。 */
const MAX_NEEDLE_LENGTH = 80;

/**
 * 解析存档。任何异常都退回空数组——
 * 搜索历史是纯便利功能，坏一条记录不值得让整个库页白屏。
 */
export function parseHistory(raw: string | null): string[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: string[] = [];
  // 用大小写不敏感的键去重，和 `pushHistory` 保持一致：磁盘上被手改成
  // `Foo`/`foo` 两条时，下拉里不该出现两个看起来一样的选项。
  const seen = new Set<string>();
  for (const item of parsed) {
    if (typeof item !== 'string') continue;
    const value = item.trim();
    if (!value) continue;
    if (value.length > MAX_NEEDLE_LENGTH) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= SEARCH_HISTORY_LIMIT) break;
  }
  return out;
}

/** 归一化：只认非空、非纯空白，且截断超长串。 */
function normalizeNeedle(needle: string): string {
  return needle.trim().slice(0, MAX_NEEDLE_LENGTH);
}

/**
 * 压入一条历史：去重（大小写不敏感，重敲同一个词只是把它提到最前）、
 * 最新的排最前、超出上限截断。空串直接原样返回，避免上下键选中空行。
 */
export function pushHistory(list: readonly string[], needle: string): string[] {
  const value = normalizeNeedle(needle);
  if (!value) return [...list];
  const lowered = value.toLowerCase();
  const rest = list.filter((item) => item.trim().toLowerCase() !== lowered);
  return [value, ...rest].slice(0, SEARCH_HISTORY_LIMIT);
}

/** 从列表里摘掉一条（下拉里点 × 时用）。 */
export function removeHistory(list: readonly string[], needle: string): string[] {
  const lowered = needle.trim().toLowerCase();
  if (!lowered) return [...list];
  return list.filter((item) => item.trim().toLowerCase() !== lowered);
}

export async function loadHistory(): Promise<string[]> {
  try {
    return parseHistory(await settingsGet(SEARCH_HISTORY_KEY));
  } catch {
    return [];
  }
}

async function saveHistory(list: string[]): Promise<string[]> {
  const next = list.slice(0, SEARCH_HISTORY_LIMIT);
  await settingsSet(SEARCH_HISTORY_KEY, next.length > 0 ? JSON.stringify(next) : null);
  return next;
}

/**
 * 所有写操作排成一条链。
 *
 * `recordHistory` 是「读 → 改 → 写」，两次调用同帧发出（回车提交搜索 + 点联想
 * 项）时会读到同一份 `current`，后写把前写覆盖掉——用户连按两次回车只留下最后
 * 一条。串行化后第二次读到的是第一次写完的结果。
 */
let writeQueue: Promise<unknown> = Promise.resolve();

function serialize<T>(work: () => Promise<T>): Promise<T> {
  const next = writeQueue.then(work, work);
  // 队列本身不能因为某次失败就断掉，所以吞掉异常只用于串联。
  writeQueue = next.catch(() => undefined);
  return next;
}

/** 记一条搜索历史，返回写入后的完整列表，调用方直接 setState 即可。 */
export function recordHistory(needle: string): Promise<string[]> {
  return serialize(async () => saveHistory(pushHistory(await loadHistory(), needle)));
}

/** 清空历史（写入 null 而不是 '[]'，让设置表里不留空壳行）。 */
export function clearHistory(): Promise<string[]> {
  return serialize(async () => saveHistory([]));
}

export function forgetHistory(needle: string): Promise<string[]> {
  return serialize(async () => saveHistory(removeHistory(await loadHistory(), needle)));
}
