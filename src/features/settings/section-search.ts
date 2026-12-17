import { matchesPinyinSearch } from '../../lib/pinyin-search.ts';

export const SECTION_GROUPS = [
  { id: 'general', label: '常规' },
  { id: 'library', label: '游戏库' },
  { id: 'services', label: '连接与同步' },
  { id: 'data', label: '数据与维护' },
  { id: 'about', label: '关于' },
] as const;

export type SettingsGroupId = typeof SECTION_GROUPS[number]['id'];

export const SECTIONS = [
  { id: 'settings-general', group: 'general', label: '基本偏好', keywords: '常规 语言 界面语言 窗口 关闭 托盘 最小化 退出 角色生日 生日 提醒 启动 极速启动 跳过开场动画 开场动画 启动速度 纯本地 隐藏好友 侧边栏 安全模式 打码 挂机 前台计时' },
  { id: 'settings-appearance', group: 'general', label: '外观', keywords: '主题 深色 浅色 玻璃 透明度 背景 壁纸 强调色 主题色 模糊' },
  { id: 'settings-hotkey', group: 'general', label: '快捷键', keywords: '全局 热键 截图 老板键 静音 隐藏游戏 boss key' },
  { id: 'settings-scan', group: 'library', label: '扫描目录', keywords: '文件夹 自动扫描 根目录 深度' },
  { id: 'settings-metadata', group: 'library', label: '资料与人物', keywords: '资料匹配 元数据 刮削 数据源 标题语言 资料汉化 标签汉化 翻译 同步人物 人物 声优 主创 焕新' },
  { id: 'settings-paths', group: 'library', label: '路径与去重', keywords: '游戏路径 修复 搬盘 迁移 重复 去重 合并 健康 检查 磁盘 体积 空间清理 归档清盘' },
  { id: 'settings-proxy', group: 'services', label: '网络代理', keywords: 'HTTP SOCKS5 代理 外网' },
  { id: 'settings-ai', group: 'services', label: 'AI 助手', keywords: '模型 API 密钥 费用 token' },
  { id: 'settings-bangumi-sync', group: 'services', label: 'Bangumi 同步', keywords: '双向同步 BGM 令牌' },
  { id: 'settings-webdav', group: 'services', label: 'WebDAV 同步', keywords: '跨设备 云同步 存档 加密 网盘' },
  { id: 'settings-data', group: 'data', label: '备份与数据', keywords: '数据管理 备份 自动备份 恢复 导入 导出 迁移 数据库 资源存储 收藏导入 VNDB' },
  { id: 'settings-maintenance', group: 'data', label: '维护与诊断', keywords: '维护 清理 封面 缓存 缩略图 数据库整理 日志 诊断 诊断包 排查' },
  { id: 'settings-feedback', group: 'about', label: '问题反馈', keywords: '反馈 问题 报告 建议' },
  { id: 'settings-about', group: 'about', label: '关于与更新', keywords: '关于 版本 更新 公告 通知 协议 隐私 联系' },
  { id: 'settings-support', group: 'about', label: '支持恋页', keywords: '赞助 爱发电' },
  { id: 'settings-account', group: 'about', label: '账号注销', keywords: '删除账户 账号安全 危险操作' },
] as const;

export type SettingsSectionId = typeof SECTIONS[number]['id'];

export const SETTINGS_ANCHOR_ALIASES: Record<string, SettingsSectionId> = {
  'settings-language': 'settings-general',
  'settings-solo-privacy': 'settings-general',
  'settings-play-timing': 'settings-general',
  'settings-window': 'settings-general',
  'settings-birthdays': 'settings-general',
  'settings-localization': 'settings-metadata',
  'settings-credits-sync': 'settings-metadata',
  'settings-disk-cleanup': 'settings-paths',
  'settings-auto-backup': 'settings-data',
  'settings-collection-import': 'settings-data',
  'settings-logs': 'settings-maintenance',
  'settings-announcements': 'settings-about',
};

export function resolveSettingsSectionId(hashOrId: string): SettingsSectionId | null {
  const clean = hashOrId.replace(/^#/, '').trim();
  if (!clean) return null;
  const direct = SECTIONS.find(section => section.id === clean);
  if (direct) return direct.id;
  return SETTINGS_ANCHOR_ALIASES[clean] ?? null;
}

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
