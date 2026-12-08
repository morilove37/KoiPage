import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { createPortal } from "react-dom";

import { GLASS_CLASS } from "@/lib/theme";
import { useTranslate } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * Multi-select dropdown, the sibling of {@link Select}.
 *
 * WHY A SEPARATE FILE
 * `select.tsx` is a single-choice listbox: its trigger renders one selected
 * label and picking a row commits the value and closes the panel. Squeezing a
 * `values: string[]` mode into it would mean every caller of the existing
 * component pays for a branch it never uses, and the "close on commit" rule
 * (right for single choice) is wrong here — a user ticking 4 statuses must not
 * be forced to reopen the panel between each one. So this component copies the
 * parts that make the two look identical (trigger skin, frosted panel, portal,
 * flip) and keeps the multi-select behaviour local.
 *
 * WHAT DIFFERS FROM `Select`
 *   - rows toggle instead of committing, and the panel stays open;
 *   - the leading row clears the whole selection (empty array = "all");
 *   - the trigger summarises the selection instead of showing one label.
 *
 * Deliberately NOT shared with `select.tsx` as extracted primitives: that file
 * is load-bearing for every dropdown in the app and the task that added this
 * one asked for it to stay untouched.
 */

export interface MultiSelectOption {
  value: string;
  label: ReactNode;
  disabled?: boolean;
  /**
   * Secondary text pinned to the right of the row (a game count, a shortcut).
   * Kept separate from `label` so the trigger summary and the search box only
   * ever see the real name.
   */
  hint?: string;
}

export interface MultiSelectProps {
  /** Caption above the trigger, matching `LabeledSelect`. */
  label: string;
  values: string[];
  onValuesChange: (values: string[]) => void;
  options: ReadonlyArray<MultiSelectOption>;
  className?: string;
  /** Leading "全部××" row; picking it clears the selection. */
  allLabel?: string;
  /**
   * Show a filter box inside the panel.
   *
   * Status and developer lists are short enough to scan; tag lists are not, and
   * scrolling forty tags to find 纯爱 is the difference between the filter being
   * used and being ignored. Opt-in so the existing callers keep their layout.
   */
  searchable?: boolean;
}

const EDGE_MARGIN = 8;
const PANEL_OFFSET = 10;

function labelText(label: ReactNode): string {
  return typeof label === "string" || typeof label === "number"
    ? String(label)
    : "";
}

function scrollParent(node: HTMLElement | null): HTMLElement | null {
  let current = node?.parentElement ?? null;
  while (current) {
    const overflowY = getComputedStyle(current).overflowY;
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

/**
 * Whether 液态玻璃 is active.
 *
 * The panel lives in a portal, so the `[.glass_&]:` ancestor variants stop
 * matching and the wrapper has to re-declare the class — which must only happen
 * while glass is really selected, or every theme renders the frosted pane.
 */
function useGlassTheme(): boolean {
  const [glass, setGlass] = useState(
    () => typeof document !== "undefined" && document.documentElement.classList.contains(GLASS_CLASS),
  );

  useLayoutEffect(() => {
    const read = () => document.documentElement.classList.contains(GLASS_CLASS);
    setGlass(read());
    const root = document.documentElement;
    const observer = new MutationObserver(() => setGlass(read()));
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onScheme = () => setGlass(read());
    media.addEventListener("change", onScheme);
    return () => {
      observer.disconnect();
      media.removeEventListener("change", onScheme);
    };
  }, []);

  return glass;
}

export function MultiSelect({
  label,
  values,
  onValuesChange,
  options,
  className,
  allLabel,
  searchable = false,
}: MultiSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // 触发器摘要和面板空态是组件自身的文案，所以在这里取 t()；行标签仍由调用方传入。
  const t = useTranslate();
  const [activeIndex, setActiveIndex] = useState(0);
  const [flipUp, setFlipUp] = useState(false);
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined);
  const [anchor, setAnchor] = useState<{
    left: number;
    width: number;
    top: number;
    bottom: number;
  } | null>(null);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setPortalTarget(document.body);
  }, []);

  const glass = useGlassTheme();
  const frosted = glass && open;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const id = useId();
  const listId = `${id}-list`;
  const labelId = `${id}-label`;
  const optionId = (index: number) => `${listId}-option-${index}`;

  // Memoised, not rebuilt per render: `openMenu` below depends on it, and a fresh
  // Set every render would make that useCallback change on every render too.
  const selected = useMemo(() => new Set(values), [values]);
  /**
   * Rows the panel actually renders.
   *
   * Filtering here (instead of inside the render map) keeps every index-based
   * path — keyboard navigation, `aria-activedescendant`, `toggle` — pointing at
   * the same row the user sees. `selected` and `values` stay unfiltered: a tag
   * ticked before typing must keep showing as ticked, and unticking it must
   * still work even while it is filtered out of view.
   */
  const visibleOptions = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return options;
    return options.filter((option) => labelText(option.label).toLowerCase().includes(needle));
  }, [options, query]);
  /** Rows are the "全部" entry (index 0 when `allLabel` is set) plus options. */
  const allRow = allLabel !== undefined ? 0 : -1;
  const firstOptionIndex = allLabel !== undefined ? 1 : 0;
  const rowCount = visibleOptions.length + firstOptionIndex;

  /**
   * Summary in the trigger.
   *
   * One value fits its label, but the filter bar only gives this control a few
   * characters (`w-32`): joining two or more Chinese labels would be clipped by
   * `truncate` into something like "未开始、游玩…", which reads worse than the
   * count it replaces. So anything past a single value collapses to "已选 N 项".
   */
  const summary = (() => {
    if (values.length === 0) return allLabel ?? "";
    if (values.length === 1) {
      const only = options.find((option) => option.value === values[0]);
      const label = only ? labelText(only.label) : "";
      // A value with no matching option (a developer that vanished from the
      // library) still counts, so the trigger never claims "no selection".
      return label || t("ui.selectedOne");
    }
    return t("ui.selectedCount", { count: values.length });
  })();

  const measureSpace = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    setAnchor({ left: rect.left, width: rect.width, top: rect.top, bottom: rect.bottom });

    const scroller = scrollParent(trigger);
    const bounds = scroller ? scroller.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
    const below = bounds.bottom - rect.bottom - EDGE_MARGIN;
    const above = rect.top - bounds.top - EDGE_MARGIN;
    const estimated = rowCount * 32 + 12 + (searchable ? 44 : 0);
    const shouldFlip = below < Math.min(estimated, 220) && above > below;
    setFlipUp(shouldFlip);
    setMaxHeight(Math.max(120, shouldFlip ? above : below));
  }, [rowCount, searchable]);

  const measureSpaceRef = useRef(measureSpace);
  measureSpaceRef.current = measureSpace;

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  const openMenu = useCallback(() => {
    // Start on the first checked row so keyboard users land where their
    // selection is, not always on "全部".
    const firstChecked = visibleOptions.findIndex((option) => selected.has(option.value));
    setActiveIndex(firstChecked >= 0 ? firstChecked + firstOptionIndex : 0);
    // A stale query from last time would hide rows the user expects to see.
    setQuery("");
    setOpen(true);
  }, [firstOptionIndex, visibleOptions, selected]);

  /** Toggle one row without closing: multi-select needs the panel to stay put. */
  const toggle = useCallback(
    (index: number) => {
      if (index === allRow) {
        onValuesChange([]);
        return;
      }
      const option = visibleOptions[index - firstOptionIndex];
      if (!option || option.disabled) return;
      const next = new Set(values);
      if (next.has(option.value)) next.delete(option.value);
      else next.add(option.value);
      onValuesChange([...next]);
    },
    [allRow, firstOptionIndex, onValuesChange, visibleOptions, values],
  );

  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => measureSpaceRef.current();
    measure();
    window.addEventListener("resize", measure);
    // Capture phase: the page scrolls inside `main`, which does not bubble.
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    optionRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  /** With a search box the caret belongs in it: typing is the common gesture. */
  useEffect(() => {
    if (!open || !searchable) return;
    searchRef.current?.focus({ preventScroll: true });
  }, [open, searchable]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const node = event.target as Node | null;
      if (!node) return;
      if (rootRef.current?.contains(node) || menuRef.current?.contains(node)) return;
      closeMenu();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [open, closeMenu]);

  /**
   * Keyboard handling shared by the trigger and the search box.
   *
   * `allowToggle` is false for the search box because Space there is a literal
   * space in the query; Arrow/Home/End/Enter/Escape/Tab behave identically in
   * both places so a keyboard user never has to move focus to navigate.
   */
  const handleKey = (event: KeyboardEvent<HTMLElement>, allowToggle: boolean) => {
    const key = event.key;
    if (!open) {
      if (key === "ArrowDown" || key === "ArrowUp" || key === "Enter" || (allowToggle && key === " ")) {
        event.preventDefault();
        openMenu();
      }
      return;
    }
    switch (key) {
      case "ArrowDown":
        event.preventDefault();
        setActiveIndex((current) => (rowCount === 0 ? 0 : (current + 1) % rowCount));
        return;
      case "ArrowUp":
        event.preventDefault();
        setActiveIndex((current) => (rowCount === 0 ? 0 : (current - 1 + rowCount) % rowCount));
        return;
      case "Home":
        event.preventDefault();
        setActiveIndex(0);
        return;
      case "End":
        event.preventDefault();
        setActiveIndex(Math.max(0, rowCount - 1));
        return;
      case "Enter":
        event.preventDefault();
        toggle(activeIndex);
        return;
      case " ":
        if (!allowToggle) return;
        event.preventDefault();
        toggle(activeIndex);
        return;
      case "Escape":
        event.preventDefault();
        closeMenu(true);
        return;
      case "Tab":
        closeMenu();
        return;
      default:
        break;
    }
  };

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => handleKey(event, true);
  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => handleKey(event, false);

  const renderRow = (
    index: number,
    rowLabel: ReactNode,
    checked: boolean,
    disabled = false,
    hint?: string,
  ) => (
    <button
      key={index}
      ref={(node) => {
        optionRefs.current[index] = node;
      }}
      id={optionId(index)}
      type="button"
      role="option"
      aria-selected={checked}
      disabled={disabled}
      tabIndex={-1}
      // Keep focus on the trigger: keyboard handling stays in one place and the
      // row being toggled cannot unmount under the pointer.
      onMouseDown={(event) => event.preventDefault()}
      onMouseEnter={() => setActiveIndex(index)}
      onClick={() => toggle(index)}
      className={cn(
        "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors duration-120",
        "text-foreground",
        index === activeIndex && "bg-accent text-accent-foreground",
        checked && "font-medium",
        disabled && "cursor-not-allowed opacity-50",
      )}
    >
      <span className="w-3.5 shrink-0 text-xs text-primary">{checked ? "✓" : ""}</span>
      <span className="min-w-0 flex-1 truncate">{rowLabel}</span>
      {hint ? (
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{hint}</span>
      ) : null}
    </button>
  );

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <span id={labelId} className="text-xs font-medium text-muted-foreground">
        {label}
      </span>
      <div
        ref={rootRef}
        className="relative"
        data-multi-select-open={open ? "true" : "false"}
        onBlur={(event) => {
          const next = event.relatedTarget as Node | null;
          // Focus moving into the portal (the search box lives there) is still
          // "inside" the control, even though it left this DOM subtree.
          if (next && (rootRef.current?.contains(next) || menuRef.current?.contains(next))) return;
          closeMenu();
        }}
      >
        <button
          ref={triggerRef}
          type="button"
          aria-labelledby={`${labelId} ${id}-value`}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open ? optionId(activeIndex) : undefined}
          onClick={() => (open ? closeMenu() : openMenu())}
          onKeyDown={onTriggerKeyDown}
          className={cn(
            "flex w-full cursor-pointer items-center gap-2 rounded-md border border-border bg-background text-left",
            "text-foreground outline-none",
            "transition-[border-color,box-shadow,background-color] duration-160 ease-smooth",
            "focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30",
            "[.glass_&]:bg-[hsl(var(--glass-soft))] [.glass_&]:backdrop-blur-sm",
            "h-9 px-3 text-sm",
          )}
        >
          <span
            id={`${id}-value`}
            className={cn("min-w-0 flex-1 truncate", values.length === 0 && "text-muted-foreground")}
          >
            {summary}
          </span>
          <svg
            aria-hidden="true"
            viewBox="0 0 20 20"
            className={cn(
              "size-3.5 shrink-0 opacity-70 transition-transform duration-160 ease-smooth",
              open && "rotate-180",
            )}
          >
            <path
              d="M5.5 8l4.5 4.5L14.5 8"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>

        {open && portalTarget && anchor
          ? createPortal(
              <div className={cn("contents", frosted && "glass")}>
                <div
                  ref={menuRef}
                  style={{
                    left: Math.max(
                      EDGE_MARGIN,
                      Math.min(anchor.left, window.innerWidth - anchor.width - EDGE_MARGIN),
                    ),
                    width: anchor.width,
                    top: flipUp ? undefined : anchor.bottom + PANEL_OFFSET,
                    bottom: flipUp ? window.innerHeight - anchor.top + PANEL_OFFSET : undefined,
                    maxHeight,
                  }}
                  className={cn(
                    "fixed z-[60] overflow-y-auto overscroll-contain border border-border p-1",
                    "text-card-foreground",
                    frosted ? "rounded-xl" : "rounded-md",
                    frosted
                      ? "bg-[hsl(var(--glass-strong))] backdrop-blur-2xl backdrop-saturate-150"
                      : "bg-card shadow-xl",
                    frosted &&
                      "[.glass_&]:border-[hsl(var(--glass-border))] [.glass_&]:[box-shadow:inset_0_1px_0_0_hsl(var(--glass-highlight)),0_18px_44px_-16px_var(--glass-shadow)]",
                    "animate-fade-in",
                  )}
                >
                  {/* The search box sits outside the listbox role: a listbox may
                      only own options, and this input is a control of its own. */}
                  {searchable ? (
                    <input
                      ref={searchRef}
                      type="text"
                      value={query}
                      onChange={(event) => {
                        setQuery(event.target.value);
                        // Keep the highlighted row valid for the shorter list.
                        setActiveIndex(firstOptionIndex);
                      }}
                      onKeyDown={onSearchKeyDown}
                      placeholder={t("ui.searchLabel", { label })}
                      aria-label={t("ui.searchLabel", { label })}
                      aria-controls={listId}
                      aria-activedescendant={optionId(activeIndex)}
                      className="mb-1 h-8 w-full rounded-md border border-border bg-background px-2 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 [.glass_&]:bg-[hsl(var(--glass-soft))]"
                    />
                  ) : null}
                  <div id={listId} role="listbox" aria-multiselectable="true" aria-labelledby={labelId}>
                    {allLabel !== undefined
                      ? renderRow(0, allLabel, values.length === 0)
                      : null}
                    {visibleOptions.map((option, offset) =>
                      renderRow(
                        offset + firstOptionIndex,
                        option.label,
                        selected.has(option.value),
                        option.disabled,
                        option.hint,
                      ),
                    )}
                    {visibleOptions.length === 0 ? (
                      <p className="px-2.5 py-1.5 text-xs text-muted-foreground">
                        {query.trim() ? t("ui.noMatch") : t("ui.noOptions")}
                      </p>
                    ) : null}
                  </div>
                </div>
              </div>,
              portalTarget,
            )
          : null}
      </div>
    </div>
  );
}

export default MultiSelect;
