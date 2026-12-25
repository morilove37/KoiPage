import { useMemo } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { useStatusLabel } from "@/features/i18n/status-label";
import { useTranslate } from "@/lib/i18n";
import { GAME_STATUSES } from "@/types/game";

export interface GlobalShortcutsDialogProps {
  open: boolean;
  onClose: () => void;
}

type ShortcutRow = readonly [keys: string, description: string];

function ShortcutSection({ title, rows }: { title: string; rows: readonly ShortcutRow[] }) {
  return (
    <section className="space-y-2">
      <h3 className="text-xs font-semibold tracking-wide text-muted-foreground">{title}</h3>
      <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-1.5 text-sm">
        {rows.map(([keys, description]) => (
          <div key={`${title}:${keys}`} className="contents">
            <dt className="justify-self-end whitespace-nowrap rounded-md border border-border bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] leading-tight text-foreground">
              {keys}
            </dt>
            <dd className="text-muted-foreground">{description}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/**
 * Shell-wide keyboard shortcuts cheatsheet reachable via `?` from anywhere
 * (as well as the sidebar footer button, command palette, and library menu).
 */
export function GlobalShortcutsDialog({ open, onClose }: GlobalShortcutsDialogProps) {
  const t = useTranslate();
  const statusLabelOf = useStatusLabel();

  const sections = useMemo(() => {
    const globalRows: ShortcutRow[] = [
      ["Alt + K", t("shortcuts.openPalette")],
      ["Alt + 1 – 9", t("shortcuts.switchSidebarPage")],
      ["Alt + B", t("shortcuts.toggleSidebar")],
      ["Alt + M", t("shortcuts.toggleSafeMode")],
      ["F11", t("shortcuts.toggleFullscreen")],
      ["?", t("shortcuts.showCheatsheet")],
    ];
    const libraryRows: ShortcutRow[] = [
      ["← / →", t("libraryDialogs.previousNextGame")],
      ["↑ / ↓", t("libraryDialogs.previousNextRowPreviousNextGame")],
      ["Page Up / Page Down", t("libraryDialogs.backForwardTenGames")],
      ["Home / End", t("libraryDialogs.firstLastGame")],
      ["Enter", t("libraryDialogs.openDetails")],
      [t("shortcuts.doubleClickLaunch"), t("shortcuts.doubleClickLaunchDesc")],
      ["/", t("libraryDialogs.focusSearch")],
      ["Shift + F", t("libraryDialogs.toggleFilters")],
      ["L", t("libraryDialogs.launchWithSavedProfile")],
      ["F", t("libraryDialogs.toggleFavorite")],
      ["X", t("libraryDialogs.selectThisGameAndEnterMulti")],
      ["Alt / Cmd + A", t("libraryDialogs.selectAllFilteredGamesInMulti")],
      ["1 – 6", t("libraryDialogs.setStatusTo", { count: GAME_STATUSES.map((status) => statusLabelOf(status)).join(" / ") })],
      ["Esc", t("libraryDialogs.exitMultiSelectOrClearKeyboard")],
    ];
    const paletteRows: ShortcutRow[] = [
      ["↑ / ↓ / Home / End", t("shortcuts.paletteNavigate")],
      ["Enter", t("shortcuts.paletteRun")],
      ["Shift + Enter", t("shortcuts.paletteShiftEnter")],
      ["Esc", t("shortcuts.paletteClose")],
    ];
    return [
      { title: t("shortcuts.sectionGlobal"), rows: globalRows },
      { title: t("shortcuts.sectionLibrary"), rows: libraryRows },
      { title: t("shortcuts.sectionPalette"), rows: paletteRows },
    ];
  }, [t, statusLabelOf]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("shortcuts.title")}
      description={t("shortcuts.description")}
      className="max-w-lg"
      footer={
        <Button type="button" variant="outline" onClick={onClose}>
          {t("common.close")}
        </Button>
      }
    >
      <div className="space-y-5">
        {sections.map((section) => (
          <ShortcutSection key={section.title} title={section.title} rows={section.rows} />
        ))}
      </div>
    </Dialog>
  );
}

export default GlobalShortcutsDialog;
