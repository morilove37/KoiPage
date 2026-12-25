export const homeCards = [
  { id: 'hero', label: '游戏大封面' },
  { id: 'total', label: '累计游玩' },
  { id: 'playing', label: '游玩中' },
  { id: 'completed', label: '已通关' },
  { id: 'upNext', label: '待开始' },
  { id: 'recent', label: '最近游玩记录' },
  { id: 'statistics', label: '游玩时长与回顾' },
  { id: 'screenshots', label: '游戏截图' },
  { id: 'friends', label: '好友同好' },
  { id: 'birthdays', label: '角色生日' },
  { id: 'waiting', label: '等待开启的故事' },
  { id: 'progress', label: '游戏库进度' },
  { id: 'goal', label: '本周目标' },
  { id: 'resume', label: '继续上次的故事' },
  { id: 'revive', label: '回坑提醒' },
  { id: 'snapshot', label: '本月速览' },
] as const;

export type HomeCardId = typeof homeCards[number]['id'];
export const homeCardPreferencesKey = 'koipage.home.hidden-cards.v1';

export function readHiddenHomeCards(raw: string | null): HomeCardId[] {
  try {
    const value: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(value) ? homeCards.map(card => card.id).filter(id => value.includes(id)) : [];
  } catch {
    return [];
  }
}
export const defaultOrder: HomeCardId[] = [
  'total', 'playing', 'completed', 'upNext',
  'goal', 'snapshot', 'screenshots', 'recent', 'statistics',
  'resume', 'revive', 'progress', 'waiting', 'friends', 'birthdays',
];
export const layoutKey = 'koipage.home.layout.v1';

export function readOrder(raw: string | null): HomeCardId[] {
  try {
    const order: unknown = JSON.parse(raw || 'null');
    if (!Array.isArray(order) || order.length < 4) return defaultOrder;
    const defaultMetrics = defaultOrder.slice(0, 4);
    const defaultPanels = defaultOrder.slice(4);
    const savedMetrics = order.slice(0, 4);
    const savedPanels = order.slice(4);
    const validMetrics = defaultMetrics.every(id => savedMetrics.includes(id));
    if (!validMetrics || savedPanels.length === 0) return defaultOrder;
    const panelSet = new Set(savedPanels);
    if (panelSet.size !== savedPanels.length) return defaultOrder;
    if (!savedPanels.every(id => typeof id === 'string' && defaultPanels.includes(id as HomeCardId))) {
      return defaultOrder;
    }
    if (savedPanels.length === defaultPanels.length) {
      return order as HomeCardId[];
    }
    // Preserve customized legacy layouts by inserting newly introduced panel cards
    // at their default positions instead of resetting the entire order.
    const merged: HomeCardId[] = [...(order as HomeCardId[])];
    for (let i = 4; i < defaultOrder.length; i += 1) {
      const id = defaultOrder[i];
      if (!merged.includes(id)) {
        merged.splice(Math.min(i, merged.length), 0, id);
      }
    }
    return merged;
  } catch { /* Ignore malformed preferences. */ }
  return defaultOrder;
}

export function exchangeCards(current: HomeCardId[], from: string, to: string) {
  const a = current.findIndex(id => id === from);
  const b = current.findIndex(id => id === to);
  if (a < 0 || b < 0 || a === b || (a < 4) !== (b < 4)) return current;
  const order = [...current];
  [order[a], order[b]] = [order[b], order[a]];
  return order;
}
