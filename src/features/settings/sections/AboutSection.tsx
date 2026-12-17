/**
 * 设置页第 8 段：关于（品牌信息 / 更新 / 协议与隐私 / 联系方式）。
 *
 * 这一段几乎没有状态，纯粹是静态内容 + 三个外部组件的堆叠；单独成文件是为了
 * 让主文件读起来像一张「目录」，而不是被商标图和协议链接打断。
 */

import { BRAND } from '@/lib/brand';
import { useTranslate } from '@/lib/i18n';
import { GithubProfileLink } from '@/components/ui/github-profile-link';
import { LegalDocuments } from '@/features/legal/LegalDocuments';
import { UpdateSettings } from '@/features/updates/UpdateSettings';
import { AnnouncementSettings } from '@/features/announcements/AnnouncementSettings';
import { AnnouncementContact } from '@/features/announcements/AnnouncementContact';

import { Section } from './SettingsPrimitives';

export function AboutSection() {
  const t = useTranslate();
  return (
    <Section
      id="settings-about"
      title={t('settingsUi.about.title')}
      description={t('settingsUi.about.description')}
    >
      <div className="flex items-center gap-4">
        <img src={BRAND.icon} alt={t('settingsUi.about.iconAlt')} width={64} height={64} className="h-16 w-16 shrink-0" />
        <div className="min-w-0">
          <p className="text-lg font-semibold">{BRAND.name} <span className="text-sm font-normal text-muted-foreground">{BRAND.latinName}</span></p>
          <p className="mt-1 text-sm text-muted-foreground">{BRAND.tagline}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t('settingsUi.about.tagline', { version: BRAND.version })}</p>
          <p className="mt-2 text-xs text-muted-foreground">GitHub：<GithubProfileLink display="url" className="break-all" /></p>
        </div>
      </div>
      <UpdateSettings />
      <div id="settings-announcements" className="mt-4 space-y-2 border-t border-border pt-4">
        <h3 className="text-sm font-medium">{t('settingsUi.about.announcements')}</h3>
        <AnnouncementSettings />
      </div>
      <div className="mt-4 space-y-2 border-t border-border pt-4"><p className="text-sm font-medium">{t('settingsUi.about.legal')}</p><LegalDocuments/></div>
      <p className="mt-4 text-xs text-muted-foreground">{t('settingsUi.about.openSourceNote')}</p>
      <AnnouncementContact />
    </Section>
  );
}
