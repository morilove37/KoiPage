import { matchesPinyinSearch } from '../../lib/pinyin-search.ts';

export const SECTIONS = [
  { id: 'settings-scan', label: '扫描目录', keywords: '文件夹 自动扫描' },
  { id: 'settings-appearance', label: '外观', keywords: '主题 深色 浅色 玻璃 透明度 背景 壁纸 强调色 模糊' },
  { id: 'settings-language', label: '语言', keywords: '界面语言' },
  { id: 'settings-window', label: '窗口', keywords: '关闭 托盘 最小化 退出' },
  { id: 'settings-localization', label: '资料汉化', keywords: '翻译' },
  { id: 'settings-metadata', label: '资料匹配', keywords: '元数据 刮削' },
  { id: 'settings-proxy', label: '网络代理', keywords: 'HTTP SOCKS5' },
  { id: 'settings-ai', label: 'AI 助手', keywords: '模型 API 密钥' },
  { id: 'settings-bangumi-sync', label: 'Bangumi 同步', keywords: '双向同步 BGM' },
  { id: 'settings-birthdays', label: '角色生日', keywords: '提醒' },
  { id: 'settings-data', label: '数据管理', keywords: '备份 恢复 导入 导出 迁移 数据库 资源存储' },
  { id: 'settings-paths', label: '游戏路径', keywords: '修复 迁移' },
  { id: 'settings-logs', label: '日志', keywords: '诊断' },
  { id: 'settings-maintenance', label: '维护', keywords: '清理 封面 缓存 缩略图' },
  { id: 'settings-hotkey', label: '快捷键', keywords: '全局 热键' },
  { id: 'settings-announcements', label: '公告', keywords: '通知' },
  { id: 'settings-account', label: '账号注销', keywords: '删除账户' },
  { id: 'settings-feedback', label: '反馈', keywords: '问题 报告' },
  { id: 'settings-about', label: '关于', keywords: '版本 更新' },
  { id: 'settings-support', label: '支持恋页', keywords: '赞助' },
] as const;

export type SettingsSectionId = typeof SECTIONS[number]['id'];

export function findSettingsSections(query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  if (!terms[0]) return SECTIONS;
  const direct: typeof SECTIONS[number][] = [];
  const phonetic: typeof SECTIONS[number][] = [];
  for (const section of SECTIONS) {
    const { label, keywords } = section;
    const names = [label, ...keywords.split(' ')];
    const literal = (term: string) => names.some(name => name.toLowerCase().includes(term));
    if (terms.every(literal)) direct.push(section);
    else if (terms.every(term => literal(term) || names.some(name => matchesPinyinSearch(name, term)))) {
      phonetic.push(section);
    }
  }
  return [...direct, ...phonetic];
}
