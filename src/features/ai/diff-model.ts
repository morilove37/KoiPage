/**
 * 写入前的字段差异计算。
 *
 * 纯函数、零 React、零运行时依赖：Node 的测试可以直接 import 这个文件，
 * 浏览器里也能被组件和 agent 同时使用。之所以把「展示成什么文字」也放在这里，
 * 是因为确认层只负责排版，不再自己猜某个字段该怎么翻译。
 */
import type { Game } from '../../types/game.ts';

export interface FieldDiff {
  field: string;
  label: string;
  before: string;
  after: string;
  changed: boolean;
}

/** 空值在界面上的写法，导出给组件复用，避免两处文案不一致。 */
export const EMPTY_VALUE = '（空）';

const statusLabels: Record<string, string> = {
  unplayed: '未游玩', wishlist: '想玩', playing: '游玩中', completed: '已通关', on_hold: '搁置', dropped: '弃坑',
};

/** 字段顺序即确认表里的行顺序：先看名字和评分，再看路径这类不常改的。 */
const fieldOrder = [
  'title', 'originalTitle', 'developer', 'releaseDate', 'rating', 'status', 'favorite',
  'description', 'notes', 'installPath', 'exePath', 'launchArgs', 'workdir', 'savePath',
  'vndbId', 'bangumiId', 'tagNames',
] as const;

const fieldLabels: Record<string, string> = {
  title: '标题', originalTitle: '原名', developer: '开发商', releaseDate: '发售日', rating: '评分',
  status: '状态', favorite: '收藏', description: '简介', notes: '备注', installPath: '安装路径',
  exePath: '启动程序', launchArgs: '启动参数', workdir: '工作目录', savePath: '存档路径',
  vndbId: 'VNDB 编号', bangumiId: 'Bangumi 编号', tagNames: '标签',
};

/** 把任意字段值折算成可比对的完整文本；null 与空串视为同一件事。 */
function raw(field: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  if (field === 'status') return statusLabels[String(value)] ?? String(value);
  // 收藏在数据库里是 0/1，工具参数里可能是布尔，两种都读成同一句话。
  if (field === 'favorite') return Number(value) === 1 || value === true ? '已收藏' : '未收藏';
  if (field === 'rating') {
    const rating = Number(value);
    return Number.isFinite(rating) ? rating.toFixed(1) : String(value);
  }
  // 标签补丁是一组名称；旧值也可能是一组名称（调用方负责把 id 换成名称）。
  if (Array.isArray(value)) return value.map(item => String(item)).join('、');
  if (typeof value === 'boolean') return value ? '是' : '否';
  return String(value);
}

/** 单格最多显示的字数。简介动辄上万字，整段塞进表格会把确认卡片撑爆。 */
const CELL_LIMIT = 240;

/**
 * 比较用完整文本、展示用截断文本。
 *
 * 两件事必须分开：如果用截断后的文本比较，两段前 240 字相同、后面不同的简介
 * 会被判成「没有变化」而直接漏改；反过来把完整简介放进表格又没法看。
 */
function cell(text: string): string {
  return text.length > CELL_LIMIT ? `${text.slice(0, CELL_LIMIT)}…（共 ${text.length} 字）` : text;
}

/**
 * 只返回真正会变的字段。
 *
 * `after` 里没有出现的键一律跳过：工具补丁本来就是「只带要改的字段」，
 * 把缺失字段当成清空会让确认层显示一堆假的破坏性修改。
 */
export function diffGame(before: Game, after: Partial<Game>): FieldDiff[] {
  const source = before as unknown as Record<string, unknown>;
  const patch = after as unknown as Record<string, unknown>;
  const diffs: FieldDiff[] = [];
  for (const field of fieldOrder) {
    // apply_metadata 的资料条目用 titleOriginal 命名原名，与游戏的 originalTitle 是同一个字段。
    const patchKey = field === 'originalTitle' && !Object.prototype.hasOwnProperty.call(patch, field)
      ? 'titleOriginal' : field;
    if (!Object.prototype.hasOwnProperty.call(patch, patchKey)) continue;
    const previous = raw(field, source[field]);
    const next = raw(field, patch[patchKey]);
    if (previous === next) continue;
    diffs.push({ field, label: fieldLabels[field] ?? field, before: cell(previous), after: cell(next), changed: true });
  }
  return diffs;
}

/** 一行话说清这次要改什么，用在确认卡片标题下面。 */
export function diffSummary(diffs: readonly FieldDiff[]): string {
  const changed = diffs.filter(diff => diff.changed);
  if (!changed.length) return '没有需要修改的项';
  return `将修改 ${changed.length} 项：${changed.map(diff => diff.label).join('、')}`;
}

/**
 * 破坏性变更：原本有内容、改完变成空。
 *
 * 只按「清空」判断，不看字段类型：安装路径和简介被清空的后果完全不同，
 * 但两者都需要用户多看一眼，所以统一提示、由界面列出具体字段。
 */
export function isDestructive(diffs: readonly FieldDiff[]): boolean {
  return diffs.some(diff => diff.changed && diff.before.trim() !== '' && diff.after.trim() === '');
}

/** 被清空的字段名，供确认层单独点名。 */
export function destructiveFields(diffs: readonly FieldDiff[]): string[] {
  return diffs.filter(diff => diff.changed && diff.before.trim() !== '' && diff.after.trim() === '').map(diff => diff.label);
}
