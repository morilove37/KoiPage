import type {FriendTitle} from './types';

/**
 * 头衔徽章：左侧图标 + 右侧固定文案，胶囊造型，静态展示。
 *
 * 两套配色由主题决定（浅色 / 深色与液态玻璃），尺寸固定在组件里，
 * 因此好友列表、好友主页和资料预览三处看起来完全一致。
 * 图标是装饰，读屏只会读到一次头衔文字。
 */
const STYLES: Record<FriendTitle, {
  label: string;
  light: {gradient: string; border: string; text: string; icon: string};
  dark: {gradient: string; border: string; text: string; icon: string};
}> = {
  admin: {
    label: '管理员',
    light: {gradient: 'linear-gradient(90deg,#E3F9F5 0%,#E8EFFF 100%)', border: '#BCDDE4', text: '#204E65', icon: '#216A80'},
    dark: {gradient: 'linear-gradient(90deg,#183639 0%,#222E49 100%)', border: '#3C6576', text: '#C7F1F5', icon: '#82D5E1'},
  },
  contributor: {
    label: '恋页贡献者',
    light: {gradient: 'linear-gradient(90deg,#FFF0E8 0%,#F3EAFE 100%)', border: '#E8CEDF', text: '#713653', icon: '#A34673'},
    dark: {gradient: 'linear-gradient(90deg,#3B2636 0%,#2F2547 100%)', border: '#6D4A67', text: '#FFD9EA', icon: '#F2A4CA'},
  },
};

/** 翻开的书 + 一颗小星。13px 下只保留能看清的笔画。 */
function ContributorIcon({color}: {color: string}) {
  return (
    <svg aria-hidden="true" focusable="false" width="13" height="13" viewBox="0 0 13 13" fill="none">
      <path d="M6.5 3.1C5.6 2.35 4.4 2 3.1 2c-.5 0-.9.05-1.3.15v7.2c.4-.1.8-.15 1.3-.15 1.3 0 2.5.35 3.4 1.1"
        stroke={color} strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6.5 3.1C7.4 2.35 8.6 2 9.9 2c.5 0 .9.05 1.3.15v7.2c-.4-.1-.8-.15-1.3-.15-1.3 0-2.5.35-3.4 1.1"
        stroke={color} strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6.5 3.1v7.2" stroke={color} strokeWidth="1.1" strokeLinecap="round" />
      <path d="M10.2 4.1l.34.79.79.34-.79.34-.34.79-.34-.79-.79-.34.79-.34.34-.79Z" fill={color} />
    </svg>
  );
}

/** 细线盾牌，中间一枚实心菱形。 */
function AdminIcon({color}: {color: string}) {
  return (
    <svg aria-hidden="true" focusable="false" width="13" height="13" viewBox="0 0 13 13" fill="none">
      <path d="M6.5 1.4l4.2 1.5v3.6c0 2.4-1.7 4.2-4.2 5-2.5-.8-4.2-2.6-4.2-5V2.9l4.2-1.5Z"
        stroke={color} strokeWidth="1.1" strokeLinejoin="round" />
      <path d="M6.5 4.1l1.5 1.9-1.5 1.9-1.5-1.9 1.5-1.9Z" fill={color} />
    </svg>
  );
}

export function TitleBadge({title, className}: {title: FriendTitle; className?: string}) {
  const style = STYLES[title];
  // The badge keeps its own solid colours on the glass theme, so contrast never
  // depends on whatever artwork sits behind the card.
  return (
    <span
      className={['koi-title-badge', `koi-title-badge--${title}`, className].filter(Boolean).join(' ')}
      style={{
        backgroundImage: style.light.gradient,
        borderColor: style.light.border,
        color: style.light.text,
        ['--koi-title-dark-bg' as string]: style.dark.gradient,
        ['--koi-title-dark-border' as string]: style.dark.border,
        ['--koi-title-dark-text' as string]: style.dark.text,
        ['--koi-title-light-icon' as string]: style.light.icon,
        ['--koi-title-dark-icon' as string]: style.dark.icon,
      }}
    >
      <span className="koi-title-badge__icon">
        {title === 'admin' ? <AdminIcon color="currentColor" /> : <ContributorIcon color="currentColor" />}
      </span>
      <span className="koi-title-badge__label">{style.label}</span>
    </span>
  );
}

/** 昵称旁的徽章组：管理员在前，普通徽章在后；放不下时整枚换行。 */
export function TitleBadges({titles, className}: {titles: FriendTitle[] | null | undefined; className?: string}) {
  if (!titles || titles.length === 0) return null;
  return (
    <span className={['koi-title-group', className].filter(Boolean).join(' ')}>
      {titles.map(title => <TitleBadge key={title} title={title} />)}
    </span>
  );
}

export default TitleBadge;
