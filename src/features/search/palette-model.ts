import { currentTranslate } from "../../lib/i18n-runtime.ts";
/**
 * 命令面板（Alt+K）的数据模型，纯函数零 React。
 *
 * 为什么把排序算法单独拆出来：面板里既混着游戏、页面，也混着一次性动作，
 * 排序规则（前缀优先 → 包含 → 拼音）值得单独测，不必启动整个 UI。
 */
import { matchesPinyinSearch, needsSearchIndex } from '@/lib/pinyin-search';

export interface PaletteItem {
  id: string;
  label: string;
  hint?: string;
  shortcut?: string;
  keywords?: string;
  kind: 'game' | 'page' | 'action';
  run: () => void;
  secondaryRun?: () => void;
  secondaryHint?: string;
}

/**
 * 分数越高越靠前：
 * 0 前缀命中 / 1 子串命中 / 2 拼音命中 / 3 无命中（不会返回）。
 * 同分时用 kind 和原顺序兜底，保证排序稳定——面板每次重渲染顺序不变，
 * 用户按下箭头时不会跳来跳去。
 */
const SCORE_PREFIX = 0;
const SCORE_INCLUDES = 1;
const SCORE_PINYIN = 2;
const SCORE_NONE = 99;

const KIND_WEIGHT: Record<PaletteItem['kind'], number> = {
  // 动作类（新建、导入…）通常比翻页面更急，排在前面。
  action: 0,
  page: 1,
  game: 2,
};

function scoreItem(item: PaletteItem, needle: string): number {
  const label = item.label.toLowerCase();
  if (label.startsWith(needle)) return SCORE_PREFIX;
  if (label.includes(needle)) return SCORE_INCLUDES;
  if (item.hint) {
    const hint = item.hint.toLowerCase();
    if (hint.startsWith(needle)) return SCORE_INCLUDES;
    if (hint.includes(needle)) return SCORE_INCLUDES;
  }
  if (item.keywords && item.keywords.toLowerCase().includes(needle)) {
    return SCORE_INCLUDES;
  }
  if (
    needsSearchIndex(needle) &&
    (matchesPinyinSearch(item.label, needle) ||
      (item.hint ? matchesPinyinSearch(item.hint, needle) : false) ||
      (item.keywords ? matchesPinyinSearch(item.keywords, needle) : false))
  ) {
    return SCORE_PINYIN;
  }
  return SCORE_NONE;
}

/**
 * 空查询直接给前 limit 条（调用方已按「页面 → 动作 → 游戏」的顺序拼好）；
 * 非空查询按分数排序，同分保留入参顺序。
 */
export function rankItems(items: readonly PaletteItem[], query: string, limit = 20): PaletteItem[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return items.slice(0, limit);
  const scored: Array<{ item: PaletteItem; score: number; index: number }> = [];
  items.forEach((item, index) => {
    const score = scoreItem(item, needle);
    if (score === SCORE_NONE) return;
    scored.push({ item, score, index });
  });
  scored.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    const kindDelta = KIND_WEIGHT[a.item.kind] - KIND_WEIGHT[b.item.kind];
    if (kindDelta !== 0) return kindDelta;
    return a.index - b.index;
  });
  return scored.slice(0, limit).map((entry) => entry.item);
}

/**
 * 循环移动选中项。total 为 0 时返回 -1（没有可选中的东西），
 * 其余情况按模运算绕圈：在最后一条按↓回到第一条。
 */
export function moveSelection(index: number, delta: number, total: number): number {
  if (total <= 0) return -1;
  if (index < 0) return delta >= 0 ? 0 : total - 1;
  return ((index + delta) % total + total) % total;
}

/** 把游戏转成面板条目。取前 50 条由调用方决定，这里只管形状。 */
export function gameToPaletteItem(
  game: { id: number; title: string; developer: string; originalTitle?: string | null },
  onOpenGame: (id: number) => void,
  onLaunchGame?: (id: number) => void,
  translate = currentTranslate,
): PaletteItem {
  const developer = game.developer?.trim() || undefined;
  const original = game.originalTitle?.trim();
  // 原名与标题不同（通常标题被译成中文）时，把原名放进关键词参与匹配，
  // 并在副标题里显示出来，用户能分清是哪一个版本。
  const originalTitle = original && original.toLowerCase() !== game.title.trim().toLowerCase() ? original : undefined;
  const hint = originalTitle ? (developer ? `${originalTitle} · ${developer}` : originalTitle) : developer;
  return {
    id: `game:${game.id}`,
    label: game.title,
    hint,
    keywords: originalTitle,
    kind: 'game',
    run: () => onOpenGame(game.id),
    secondaryRun: onLaunchGame ? () => onLaunchGame(game.id) : undefined,
    secondaryHint: onLaunchGame ? translate("paletteModel.shiftEnterLaunch") : undefined,
  };
}

export interface PaletteActionSpec {
  id: string;
  label: string;
  hint?: string;
  shortcut?: string;
  keywords?: string;
  run: () => void;
}

export function actionToPaletteItem(spec: PaletteActionSpec): PaletteItem {
  return {
    id: spec.id,
    label: spec.label,
    hint: spec.hint,
    shortcut: spec.shortcut,
    keywords: spec.keywords,
    kind: 'action',
    run: spec.run,
  };
}

export interface PalettePage {
  path: string;
  label: string;
  shortcut?: string;
}

/** 侧边栏的九个一级页面，与 routes/pages.tsx 保持一致。 */
export const PALETTE_PAGES: readonly PalettePage[] = [
  { path: '/home', get label() { return currentTranslate("nav.home"); } },
  { path: '/library', get label() { return currentTranslate("nav.library"); } },
  { path: '/folders', get label() { return currentTranslate("nav.folders"); } },
  { path: '/insights', get label() { return currentTranslate("paletteModel.insights"); } },
  { path: '/player', get label() { return currentTranslate("nav.player"); } },
  { path: '/tools', get label() { return currentTranslate("paletteModel.tools"); } },
  { path: '/tags', get label() { return currentTranslate("nav.tags"); } },
  { path: '/friends', get label() { return currentTranslate("nav.friends"); } },
  { path: '/settings', get label() { return currentTranslate("nav.settings"); } },
];

export function pageToPaletteItem(page: PalettePage, onNavigate: (path: string) => void, shortcut?: string): PaletteItem {
  return {
    id: `page:${page.path}`,
    label: page.label,
    hint: page.path,
    shortcut: shortcut ?? page.shortcut,
    kind: 'page',
    run: () => onNavigate(page.path),
  };
}
