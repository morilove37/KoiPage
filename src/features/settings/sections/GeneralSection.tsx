/**
 * 设置页「常规」段：合并原先分散成三张小卡的「语言」「窗口」「角色生日」。
 */

import { BirthdayReminderSettings } from '@/features/birthdays/BirthdayReminderSettings';
import { useTranslate } from '@/lib/i18n';
import { LanguageSettings } from '../LanguageSettings';
import { Section } from './SettingsPrimitives';
import { SoloPreferencesControl } from './SoloPreferencesControl';
import { StartupPreferencesControl } from './StartupSection';
import { WindowCloseBehaviorControl } from './WindowSection';

export function GeneralSection() {
  const t = useTranslate();
  return (
    <Section
      id="settings-general"
      title={t('settingsUi.general.title')}
      description={t('settingsUi.general.description')}
    >
      <div className="space-y-5">
        <div id="settings-language" className="space-y-2">
          <h3 className="text-sm font-medium">{t('settingsUi.general.language')}</h3>
          <LanguageSettings />
        </div>
        <div id="settings-startup" className="space-y-2 border-t border-border pt-4">
          <h3 className="text-sm font-medium">{t('settingsUi.general.startup')}</h3>
          <StartupPreferencesControl />
        </div>
        <div className="border-t border-border pt-4">
          <SoloPreferencesControl />
        </div>
        <div id="settings-window" className="border-t border-border pt-4">
          <WindowCloseBehaviorControl />
        </div>
        <div id="settings-birthdays" className="space-y-2 border-t border-border pt-4">
          <h3 className="text-sm font-medium">{t('settingsUi.general.birthdays')}</h3>
          <BirthdayReminderSettings />
        </div>
      </div>
    </Section>
  );
}
