import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { GeometryIcon } from "@/components/ui/geometry-icon";
import { useAnnouncementStore } from "@/features/announcements/store";
import { useBirthdayReminderStore } from "@/features/birthdays/reminder-store";
import { settingsGet, settingsSet } from "@/lib/db";
import { useTranslate } from "@/lib/i18n";
import { useUpdateStore } from "@/lib/updater";
import { HOME_DRAG_TIP_SEEN_KEY, isHomeDragTipSeen, shouldShowHomeDragTip } from "./drag-tip";

const SHOW_DELAY_MS = 350;
const MODAL_SELECTOR = '[aria-modal="true"]';

/**
 * Process-level guard so React StrictMode replays or quick route changes never
 * show or persist the one-time tip twice in the same session.
 */
let claimedInSession = false;

interface HomeDragTipProps {
  /** True when at least one swappable group on Home has 2+ visible cards. */
  hasDraggableCards: boolean;
  /** True while Home itself has a local modal/dialog open. */
  localBlocked: boolean;
  /** Incremented when the user starts dragging a card so the tip gets out of the way. */
  dragSignal: number;
}

export function HomeDragTip({ hasDraggableCards, localBlocked, dragSignal }: HomeDragTipProps) {
  const t = useTranslate();
  const [seen, setSeen] = useState<boolean | null>(() => (claimedInSession ? true : null));
  const [visible, setVisible] = useState(false);
  const lastDragSignal = useRef(dragSignal);

  const announcementBusy = useAnnouncementStore(s => s.loading || s.queue.length > 0 || s.manual !== null);
  const hasUpdated = useAnnouncementStore(s => Boolean(s.preferences?.updateNoticeVersion));
  const birthdayOpen = useBirthdayReminderStore(s => s.activeDate !== null);
  const updating = useUpdateStore(s => s.startupPending || s.status === "checking" || s.dialogOpen);
  const blocked = announcementBusy || updating || birthdayOpen || localBlocked;

  useEffect(() => {
    if (claimedInSession) return;
    let alive = true;
    settingsGet(HOME_DRAG_TIP_SEEN_KEY)
      .then(value => {
        if (!alive) return;
        const alreadySeen = isHomeDragTipSeen(value);
        if (alreadySeen) claimedInSession = true;
        setSeen(alreadySeen);
      })
      .catch(() => {
        // Leave `seen` as `null` when storage cannot be read so we never nag repeatedly.
      });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (visible || claimedInSession) return;
    if (!shouldShowHomeDragTip({ seen, hasUpdated, blocked, hasDraggableCards })) return;
    const timer = window.setTimeout(() => {
      if (claimedInSession || document.visibilityState !== "visible") return;
      if (document.querySelector(MODAL_SELECTOR)) return;
      // Claim and persist as soon as the tip is presented so it appears strictly
      // once across all future version updates, even if the user closes the app.
      claimedInSession = true;
      setSeen(true);
      setVisible(true);
      void settingsSet(HOME_DRAG_TIP_SEEN_KEY, "1").catch(() => {});
    }, SHOW_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [visible, seen, hasUpdated, blocked, hasDraggableCards]);

  useEffect(() => {
    if (dragSignal === lastDragSignal.current) return;
    lastDragSignal.current = dragSignal;
    if (visible) setVisible(false);
  }, [visible, dragSignal]);

  if (!visible) return null;

  return (
    <aside
      role="status"
      aria-live="polite"
      data-home-drag-tip
      className="home-drag-tip"
    >
      <span className="home-drag-tip-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" className="size-4" fill="currentColor">
          <circle cx="9" cy="6" r="1.6" />
          <circle cx="15" cy="6" r="1.6" />
          <circle cx="9" cy="12" r="1.6" />
          <circle cx="15" cy="12" r="1.6" />
          <circle cx="9" cy="18" r="1.6" />
          <circle cx="15" cy="18" r="1.6" />
        </svg>
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-start justify-between gap-2">
          <h2 className="text-sm font-semibold leading-snug text-foreground">
            {t("home.dragTipTitle")}
          </h2>
          <button
            type="button"
            aria-label={t("home.dragTipClose")}
            className="home-drag-tip-close"
            onClick={() => setVisible(false)}
          >
            <GeometryIcon name="close" className="size-3.5" />
          </button>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("home.dragTipBody")}
        </p>
        <div className="pt-1">
          <Button size="sm" variant="outline" onClick={() => setVisible(false)}>
            {t("home.dragTipDismiss")}
          </Button>
        </div>
      </div>
    </aside>
  );
}
