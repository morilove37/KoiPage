import type { SVGProps } from "react";
import { cn } from "@/lib/utils";

export type GeometryIconName = "mail" | "search" | "assistant" | "home" | "library" | "folder" | "tools" | "tags" | "friends" | "settings" | "clock" | "play" | "pause" | "music" | "image" | "skip-prev" | "skip-next" | "repeat" | "volume" | "check" | "bookmark" | "calendar" | "chart" | "stop" | "history" | "cake" | "heart" | "arrow-left" | "arrow-up" | "close";

/** Small geometric glyphs share the text color and a consistent 24px grid. */
export function GeometryIcon({ name, className, ...props }: SVGProps<SVGSVGElement> & { name: GeometryIconName }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" className={cn("size-[18px] shrink-0", className)} {...props}>
      {name === "mail" ? <><rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 7 8 6 8-6"/></> : null}
      {name === "search" ? <><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></> : null}
      {name === "arrow-left" ? <path d="m10 5-7 7 7 7M3 12h18" /> : null}
      {name === "close" ? <path d="m6 6 12 12M6 18 18 6" /> : null}
      {name === "assistant" ? <><path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5Z" /><path d="M20 3v4M18 5h4" /></> : null}
      {name === "friends" ? <><circle cx="9" cy="8" r="3"/><path d="M3 21v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6M17 14a5 5 0 0 1 4 5v2"/></> : null}
      {name === "folder" ? <><path d="M3 7V5a2 2 0 0 1 2-2h5l3 4h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /><path d="M3 7h10" /></> : null}
      {name === "cake" ? <><path d="M4 12h16v9H4ZM3 21h18M8 12V9h8v3M12 9V6" /><path d="M4 15c2 3 4-2 6 0s4-2 6 0 3 1 4 0M12 5c-2-1-1-3 0-4 1 1 2 3 0 4Z" /></> : null}
      {name === "home" ? <><path d="m3.5 10 8.5-7 8.5 7v10h-17Z" /><path d="M9 20v-7h6v7" /><path d="m12 3 8.5 7h-17Z" fill="currentColor" opacity=".14" stroke="none" /></> : null}
      {name === "library" ? <><rect x="3" y="4" width="5" height="16" rx="1" /><rect x="10" y="4" width="4" height="16" rx="1" /><path d="m16 5 4-1 3 15-4 1Z" /><path d="M4.5 8h2M11 15h2" /><path d="M3 16h5v4H3Z" fill="currentColor" opacity=".14" stroke="none" /></> : null}
      {name === "tools" ? <><path d="M14.5 4.5a4.5 4.5 0 0 0-5.7 5.7L4 15v5h5l4.8-4.8a4.5 4.5 0 0 0 5.7-5.7l-3 3-2.5-2.5Z" /><path d="M4 16h4v4H4Z" fill="currentColor" opacity=".14" stroke="none" /></> : null}
      {name === "tags" ? <><path d="M3 4h8l10 10-8 8L3 12Z" /><circle cx="7.5" cy="8.5" r="1.5" /><path d="m14 6 8 8" opacity=".45" /></> : null}
      {name === "settings" ? <><path d="m12 2.5 8.2 4.75v9.5L12 21.5l-8.2-4.75v-9.5Z" /><circle cx="12" cy="12" r="4" /><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" /></> : null}
      {name === "clock" ? <><circle cx="12" cy="12" r="9" /><path d="M12 6.5V12l3.5 2" /><path d="M12 3a9 9 0 0 1 9 9h-9Z" fill="currentColor" opacity=".12" stroke="none" /></> : null}
      {name === "play" ? <><path d="m8 4 12 8-12 8Z" /><path d="m8 4 12 8-12 8Z" fill="currentColor" opacity=".14" stroke="none" /><path d="M4 5v14" opacity=".5" /></> : null}
      {name === "pause" ? <><path d="M8 5v14M16 5v14" strokeWidth="3" /></> : null}
      {name === "music" ? <><path d="M10 17V5l11-2v12M10 8l11-2" /><ellipse cx="7" cy="17.5" rx="3" ry="2.5" /><ellipse cx="18" cy="15.5" rx="3" ry="2.5" /></> : null}
      {name === "image" ? <><rect x="3" y="5" width="18" height="14" rx="2.5" /><circle cx="8.5" cy="10" r="1.5" /><path d="m21 15-4.5-4.5-5.5 5.5-2.5-2.5L3 18" /><path d="m21 15-4.5-4.5-5.5 5.5-2.5-2.5L3 18v1h18Z" fill="currentColor" opacity=".14" stroke="none" /></> : null}
      {name === "skip-prev" ? <><path d="M5 5v14m14-14L8 12l11 7Z" /></> : null}
      {name === "skip-next" ? <><path d="M19 5v14M5 5l11 7-11 7Z" /></> : null}
      {name === "repeat" ? <path d="m17 2 4 4-4 4m4-4H7a4 4 0 0 0-4 4m4 12-4-4 4-4m-4 4h14a4 4 0 0 0 4-4" /> : null}
      {name === "volume" ? <path d="M4 9h4l5-4v14l-5-4H4Zm12-1a6 6 0 0 1 0 8m2-11a10 10 0 0 1 0 14" /> : null}
      {name === "check" ? <><path d="m12 2 10 10-10 10L2 12Z" /><path d="m8 12 3 3 5-6" /></> : null}
      {name === "bookmark" ? <><path d="M6 3h12v18l-6-4-6 4Z" /><path d="M9 7h6M9 10h4" /><path d="M6 3h12v4H6Z" fill="currentColor" opacity=".14" stroke="none" /></> : null}
      {name === "calendar" ? <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M7 3v4M17 3v4M3 10h18M7 14h2M15 14h2M7 17h2" /></> : null}
      {name === "chart" ? <><path d="M3 3v18h18" /><rect x="6" y="12" width="3" height="6" rx=".5" /><rect x="12" y="8" width="3" height="10" rx=".5" /><rect x="18" y="4" width="3" height="14" rx=".5" /></> : null}
      {name === "stop" ? <><rect x="4" y="4" width="16" height="16" rx="4" /><rect x="9" y="9" width="6" height="6" rx=".5" fill="currentColor" stroke="none" /></> : null}
      {name === "history" ? <><path d="M4 8a9 9 0 1 1-1 8M3 3v6h6" /><path d="M12 7v5l3 2" /></> : null}
      {name === "heart" ? <><path d="M12 20.5S3.5 15.2 3.5 9.4A4.9 4.9 0 0 1 12 6.2a4.9 4.9 0 0 1 8.5 3.2c0 5.8-8.5 11.1-8.5 11.1Z" /><path d="M12 20.5S3.5 15.2 3.5 9.4A4.9 4.9 0 0 1 12 6.2a4.9 4.9 0 0 1 8.5 3.2c0 5.8-8.5 11.1-8.5 11.1Z" fill="currentColor" opacity=".16" stroke="none" /></> : null}
    </svg>
  );
}
