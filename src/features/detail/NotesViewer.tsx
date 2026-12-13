import { useTranslate, currentTranslate } from "@/lib/i18n";
import { Fragment, useMemo, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { hasSpoilers, parseNotesMarkdown } from './notes-markdown';
import type { NotesBlock, NotesInline } from './notes-markdown';

export interface NotesViewerProps {
  content: string;
  className?: string;
}

function renderInlines(
  nodes: readonly NotesInline[],
  revealAll: boolean,
  revealedKeys: ReadonlySet<string>,
  onToggleSpoiler: (key: string) => void,
  keyPrefix: string,
) {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (node.type) {
      case 'text':
        return <Fragment key={key}>{node.value}</Fragment>;
      case 'bold':
        return <strong key={key} className="font-semibold">{renderInlines(node.children, revealAll, revealedKeys, onToggleSpoiler, key)}</strong>;
      case 'italic':
        return <em key={key} className="italic">{renderInlines(node.children, revealAll, revealedKeys, onToggleSpoiler, key)}</em>;
      case 'strike':
        return <del key={key} className="line-through opacity-75">{renderInlines(node.children, revealAll, revealedKeys, onToggleSpoiler, key)}</del>;
      case 'code':
        return (
          <code key={key} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[12px]">
            {node.value}
          </code>
        );
      case 'link':
        return (
          <a
            key={key}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => {
              if (!isTauri()) return;
              event.preventDefault();
              void openUrl(node.href).catch(() => {});
            }}
            className="text-primary underline underline-offset-4 hover:opacity-80"
          >
            {node.label}
          </a>
        );
      case 'spoiler': {
        const revealed = revealAll || revealedKeys.has(key);
        return (
          <button
            key={key}
            type="button"
            aria-pressed={revealed}
            title={revealed ? currentTranslate("notesViewer.clickToHideSpoiler") : currentTranslate("notesViewer.clickToRevealSpoiler")}
            onClick={() => onToggleSpoiler(key)}
            className={cn(
              'inline rounded px-1.5 py-0.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              revealed
                ? 'bg-primary/10 text-foreground'
                : 'select-none bg-foreground/85 text-transparent hover:bg-foreground/75',
            )}
          >
            {renderInlines(node.children, revealAll, revealedKeys, onToggleSpoiler, key)}
          </button>
        );
      }
    }
  });
}

function renderBlock(
  block: NotesBlock,
  index: number,
  revealAll: boolean,
  revealedKeys: ReadonlySet<string>,
  onToggleSpoiler: (key: string) => void,
) {
  const key = `b${index}`;
  switch (block.type) {
    case 'heading': {
      const children = renderInlines(block.inlines, revealAll, revealedKeys, onToggleSpoiler, key);
      if (block.level === 1) return <h3 key={key} className="text-base font-semibold tracking-tight">{children}</h3>;
      if (block.level === 2) return <h4 key={key} className="text-sm font-semibold tracking-tight">{children}</h4>;
      return <h5 key={key} className="text-sm font-medium text-muted-foreground">{children}</h5>;
    }
    case 'paragraph':
      return (
        <p key={key} className="whitespace-pre-wrap break-words text-sm leading-6">
          {renderInlines(block.inlines, revealAll, revealedKeys, onToggleSpoiler, key)}
        </p>
      );
    case 'ul':
      return (
        <ul key={key} className="space-y-1 pl-5 text-sm leading-6 list-disc">
          {block.items.map((item, itemIdx) => (
            <li key={`${key}-li-${itemIdx}`} className={cn(item.checked !== undefined && 'list-none -ml-4 flex items-start gap-2')}>
              {item.checked !== undefined ? (
                <input
                  type="checkbox"
                  readOnly
                  checked={item.checked}
                  tabIndex={-1}
                  aria-hidden="true"
                  className="mt-1.5 size-3.5 shrink-0 accent-primary"
                />
              ) : null}
              <span className={cn('min-w-0 break-words', item.checked && 'line-through text-muted-foreground')}>
                {renderInlines(item.inlines, revealAll, revealedKeys, onToggleSpoiler, `${key}-li-${itemIdx}`)}
              </span>
            </li>
          ))}
        </ul>
      );
    case 'ol':
      return (
        <ol key={key} className="space-y-1 pl-5 text-sm leading-6 list-decimal">
          {block.items.map((item, itemIdx) => (
            <li key={`${key}-ol-${itemIdx}`} className="break-words">
              {renderInlines(item, revealAll, revealedKeys, onToggleSpoiler, `${key}-ol-${itemIdx}`)}
            </li>
          ))}
        </ol>
      );
    case 'blockquote':
      return (
        <blockquote key={key} className="space-y-1 border-l-2 border-primary/50 pl-3 text-sm leading-6 text-muted-foreground">
          {block.lines.map((line, lineIdx) => (
            <p key={`${key}-q-${lineIdx}`} className="break-words">
              {renderInlines(line, revealAll, revealedKeys, onToggleSpoiler, `${key}-q-${lineIdx}`)}
            </p>
          ))}
        </blockquote>
      );
    case 'code':
      return (
        <pre key={key} className="overflow-x-auto rounded-lg border border-border bg-muted/50 p-3 font-mono text-xs leading-5">
          <code>{block.content}</code>
        </pre>
      );
    case 'hr':
      return <hr key={key} className="border-border" />;
  }
}

export function NotesViewer({ content, className }: NotesViewerProps) {
  const t = useTranslate();
  const blocks = useMemo(() => parseNotesMarkdown(content), [content]);
  const containsSpoilers = useMemo(() => hasSpoilers(blocks), [blocks]);
  const [revealAll, setRevealAll] = useState(false);
  const [revealedKeys, setRevealedKeys] = useState<Set<string>>(() => new Set());

  const toggleSpoiler = (key: string) => {
    if (revealAll) {
      setRevealAll(false);
      return;
    }
    setRevealedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  if (blocks.length === 0) {
    return <p className="text-xs text-muted-foreground">{t("notesViewer.noNotesYet")}</p>;
  }

  return (
    <div className={cn('space-y-2.5', className)}>
      {containsSpoilers ? (
        <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-2 text-xs text-muted-foreground">
          <span>{t("notesViewer.clickAMaskedSectionToReveal")}</span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs"
            onClick={() => {
              setRevealAll((current) => !current);
              setRevealedKeys(new Set());
            }}
          >
            {revealAll ? t("notesViewer.hideAllSpoilers") : t("notesViewer.showAllSpoilers")}
          </Button>
        </div>
      ) : null}
      <div className="space-y-2.5">
        {blocks.map((block, index) => renderBlock(block, index, revealAll, revealedKeys, toggleSpoiler))}
      </div>
    </div>
  );
}
