// i18n: 页面标题、五张工具卡片的标题与说明、解压结果提示与「扫描导入」按钮、
// 「功能介绍」开关标签已接入 i18n；仍保留中文的是各工具子组件内部（ArchiveImportPanel /
// LocaleToolSection / MagpieToolSection / DownloaderToolSection）以及解压文件夹名等用户数据。
import { useEffect, useId, useState } from "react";
import { useNavigate } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { preloadedScanRoots, scanRootsList, settingsGet, settingsSet } from "@/lib/db";
import { useLocaleStore, useTranslate } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ArchiveImportPanel } from "@/features/scan/ArchiveImportPanel";
import { setPendingScanRoots } from "@/features/scan/pendingScan";
import { LocaleToolSection } from "./LocaleToolSection";
import { MagpieFeatureIntro } from "./MagpieFeatureIntro";
import { MagpieToolSection } from "./MagpieToolSection";
import { LunaToolSection } from "./LunaToolSection";
import { DownloaderToolSection } from "./DownloaderToolSection";
import { ToolsSectionNav } from "./ToolsSectionNav";

/** Settings key remembering whether the Magpie feature intro is expanded. */
const FEATURE_INTRO_KEY = "magpie_feature_intro_open";

function isEnabled(value: string | null): boolean {
  return ["1", "true", "yes", "on"].includes(value?.trim().toLowerCase() ?? "");
}

/** 与设置页的分区卡片保持同一套外观（含液态玻璃主题）。 */
function ToolCard({
  id,
  title,
  description,
  action,
  children,
}: {
  /** Anchor target for the section navigation. */
  id?: string;
  title: string;
  description: string;
  /** Optional control pinned to the right of the heading. */
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      className={cn(
        "rounded-lg border border-border bg-card p-5",
        "[.glass_&]:rounded-xl [.glass_&]:bg-[hsl(var(--glass))]",
        "[.glass_&]:backdrop-blur-glass [.glass_&]:backdrop-saturate-150",
        "[.glass_&]:shadow-[inset_0_1px_0_0_hsl(var(--glass-highlight)),0_12px_36px_-14px_var(--glass-shadow)]",
      )}
    >
      <header className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={headingId} className="text-base font-semibold">{title}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        </div>
        {action ? <div className="shrink-0 pt-0.5">{action}</div> : null}
      </header>
      {children}
    </section>
  );
}

/** Small labelled switch used to fold the feature introduction away. */
function FeatureIntroToggle({
  label,
  checked,
  disabled,
  onToggle,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  const labelId = useId();
  return (
    <div className="flex items-center gap-2">
      <span id={labelId} className="text-xs text-muted-foreground">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        disabled={disabled}
        onClick={onToggle}
        className={cn(
          "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors",
          "disabled:cursor-not-allowed disabled:opacity-50",
          checked ? "bg-primary" : "bg-muted-foreground/40",
        )}
      >
        <span className={cn(
          "inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform",
          checked ? "translate-x-[18px]" : "translate-x-1",
        )} />
      </button>
    </div>
  );
}

export default function ToolsPage() {
  const t = useTranslate();
  // 中文用顿号、英文用逗号，所以列表连接符跟着当前语言走，而不是写死「、」。
  const locale = useLocaleStore(state => state.locale);
  const navigate = useNavigate();
  const [introOpen, setIntroOpen] = useState(false);
  const [introLoaded, setIntroLoaded] = useState(false);
  // First scan root is the default extraction folder; the panel lets a batch
  // override it.
  const [scanRoots, setScanRoots] = useState(() => preloadedScanRoots()?.map(root => root.path) ?? []);
  const [extractedRoots, setExtractedRoots] = useState<string[]>([]);

  useEffect(() => {
    let alive = true;
    scanRootsList()
      .then((roots) => {
        if (alive) setScanRoots(roots.map((root) => root.path));
      })
      .catch(() => {
        // Without a scan root the panel asks the user to choose a folder.
      });
    return () => {
      alive = false;
    };
  }, []);

  function addExtractedRoots(roots: string[]) {
    setExtractedRoots((previous) => [...new Set([...previous, ...roots])]);
  }

  function scanExtracted() {
    if (extractedRoots.length === 0) return;
    setPendingScanRoots(extractedRoots);
    navigate("/library");
  }

  useEffect(() => {
    let alive = true;
    settingsGet(FEATURE_INTRO_KEY)
      .then((value) => {
        if (!alive) return;
        setIntroOpen(isEnabled(value));
      })
      .catch(() => {
        // A missing database only means the switch starts collapsed.
      })
      .finally(() => {
        if (alive) setIntroLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  async function toggleIntro() {
    const next = !introOpen;
    setIntroOpen(next); // optimistic, so the panel reacts in the same frame
    try {
      await settingsSet(FEATURE_INTRO_KEY, next ? "1" : "0");
    } catch {
      setIntroOpen(!next); // keep the UI honest when persisting fails
    }
  }

  return (
    <div data-tools-page className="flex max-w-7xl items-start gap-6 p-6">
      <aside className="sticky top-6 z-10 max-h-[calc(100dvh-6rem)] w-36 shrink-0 overflow-y-auto">
        <ToolsSectionNav />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col gap-4">
        <header className="page-header section-page-header -mt-6 -mb-2 pt-6 pb-2">
          <h1 className="text-xl font-semibold">{t('page.tools.title')}</h1>
        </header>

        <ToolCard
          id="tools-archive"
          title={t('tools.unzip')}
          description={t('tools.unzipDescription')}
        >
          <ArchiveImportPanel
            defaultDestination={scanRoots[0] ?? ""}
            onBusyChange={() => {}}
            onExtracted={addExtractedRoots}
          />
          {extractedRoots.length > 0 ? (
            <div className="mt-4 border-t border-border pt-4">
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t('tools.extracted', {
                  count: extractedRoots.length,
                  names: extractedRoots.map((root) => root.split(/[\\/]/).pop() ?? root).join(locale === 'en' ? ', ' : '、'),
                })}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {t('tools.extractedHint')}
              </p>
              <Button className="mt-2" onClick={scanExtracted}>
                {t('tools.scanImported')}
              </Button>
            </div>
          ) : null}
        </ToolCard>

        <ToolCard
          id="tools-downloader"
          title={t('tools.download')}
          description={t('tools.downloadDescription')}
        >
          <DownloaderToolSection
            onImportDownloaded={(filePath) => navigate("/library", { state: { scanPaths: [filePath] } })}
          />
        </ToolCard>

        <ToolCard
          id="tools-locale"
          title={t('tools.localeEmulator')}
          description={t('tools.localeDescription')}
        >
          <LocaleToolSection />
        </ToolCard>

        <ToolCard
          id="tools-luna"
          title={t('tools.translate')}
          description={t('tools.translateDescription')}
        >
          <LunaToolSection />
        </ToolCard>

        <ToolCard
          id="tools-magpie"
          title={t('tools.windowScale')}
          description={t('tools.windowScaleDescription')}
          action={<FeatureIntroToggle label={t('tools.featureIntro')} checked={introOpen} disabled={!introLoaded} onToggle={() => void toggleIntro()} />}
        >
          <MagpieToolSection />
          {introOpen ? (
            <div className="mt-4 border-t border-border pt-4">
              <MagpieFeatureIntro />
            </div>
          ) : null}
        </ToolCard>
      </div>
    </div>
  );
}
