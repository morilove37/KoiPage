import type { CSSProperties, RefObject } from "react";

import { cn } from "@/lib/utils";

interface SectionNavProps<Id extends string> {
  navRef: RefObject<HTMLElement>;
  label: string;
  items: ReadonlyArray<{ id: Id; label: string }>;
  activeId: Id;
  onSelect: (id: Id) => void;
}

export function SectionNav<Id extends string>({ navRef, label, items, activeId, onSelect }: SectionNavProps<Id>) {
  const index = items.findIndex(item => item.id === activeId);
  return (
    <nav ref={navRef} aria-label={label} className={cn("section-nav", index < 0 && "after:hidden")} style={{ "--section-index": index } as CSSProperties}>
      {items.map(({ id, label: text }) => (
        <a key={id} href={`#${id}`} aria-current={activeId === id ? "location" : undefined}
          onClick={event => { event.preventDefault(); onSelect(id); }}
          className={cn(
            "flex min-w-0 items-center rounded-lg px-3 text-sm font-medium transition-colors",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            activeId === id ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}>
          {text}
        </a>
      ))}
    </nav>
  );
}
