/**
 * Safe, zero-HTML Markdown + `||spoiler||` parser for game private notes.
 *
 * Outputs a typed AST rather than an HTML string so rendering never touches
 * `dangerouslySetInnerHTML`, and link URLs are restricted to `http://` / `https://`.
 */

export type NotesInline =
  | { type: 'text'; value: string }
  | { type: 'bold'; children: NotesInline[] }
  | { type: 'italic'; children: NotesInline[] }
  | { type: 'strike'; children: NotesInline[] }
  | { type: 'code'; value: string }
  | { type: 'spoiler'; children: NotesInline[] }
  | { type: 'link'; label: string; href: string };

export type NotesBlock =
  | { type: 'heading'; level: 1 | 2 | 3; inlines: NotesInline[] }
  | { type: 'paragraph'; inlines: NotesInline[] }
  | { type: 'ul'; items: Array<{ inlines: NotesInline[]; checked?: boolean }> }
  | { type: 'ol'; items: NotesInline[][] }
  | { type: 'blockquote'; lines: NotesInline[][] }
  | { type: 'code'; lang?: string; content: string }
  | { type: 'hr' };

const SAFE_URL_RE = /^https?:\/\/[^\s<>"']+$/i;

function isSafeHttpUrl(raw: string): boolean {
  return SAFE_URL_RE.test(raw.trim());
}

function pushText(out: NotesInline[], text: string) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.type === 'text') {
    last.value += text;
  } else {
    out.push({ type: 'text', value: text });
  }
}

export function parseInlines(input: string, depth = 0): NotesInline[] {
  if (!input) return [];
  if (depth > 8) return [{ type: 'text', value: input }];

  const out: NotesInline[] = [];
  let i = 0;

  while (i < input.length) {
    // Escaped character
    if (input[i] === '\\' && i + 1 < input.length) {
      pushText(out, input[i + 1]);
      i += 2;
      continue;
    }

    // Inline code `...`
    if (input[i] === '`') {
      const close = input.indexOf('`', i + 1);
      if (close > i + 1) {
        out.push({ type: 'code', value: input.slice(i + 1, close) });
        i = close + 1;
        continue;
      }
    }

    // Spoiler ||...||
    if (input.startsWith('||', i)) {
      const close = input.indexOf('||', i + 2);
      if (close > i + 2) {
        const inner = input.slice(i + 2, close);
        out.push({ type: 'spoiler', children: parseInlines(inner, depth + 1) });
        i = close + 2;
        continue;
      }
    }

    // Bold **...**
    if (input.startsWith('**', i)) {
      const close = input.indexOf('**', i + 2);
      if (close > i + 2) {
        const inner = input.slice(i + 2, close);
        out.push({ type: 'bold', children: parseInlines(inner, depth + 1) });
        i = close + 2;
        continue;
      }
    }

    // Strikethrough ~~...~~
    if (input.startsWith('~~', i)) {
      const close = input.indexOf('~~', i + 2);
      if (close > i + 2) {
        const inner = input.slice(i + 2, close);
        out.push({ type: 'strike', children: parseInlines(inner, depth + 1) });
        i = close + 2;
        continue;
      }
    }

    // Italic *...* (avoid matching ** or empty)
    if (input[i] === '*' && !input.startsWith('**', i)) {
      const close = input.indexOf('*', i + 1);
      if (close > i + 1) {
        const inner = input.slice(i + 1, close);
        out.push({ type: 'italic', children: parseInlines(inner, depth + 1) });
        i = close + 1;
        continue;
      }
    }

    // Link [label](url)
    if (input[i] === '[') {
      const closeBracket = input.indexOf(']', i + 1);
      if (closeBracket > i + 1 && input[closeBracket + 1] === '(') {
        const closeParen = input.indexOf(')', closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = input.slice(i + 1, closeBracket);
          const url = input.slice(closeBracket + 2, closeParen).trim();
          if (isSafeHttpUrl(url)) {
            out.push({ type: 'link', label, href: url });
          } else {
            pushText(out, input.slice(i, closeParen + 1));
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    pushText(out, input[i]);
    i += 1;
  }

  return out;
}

const HEADING_RE = /^(#{1,3})\s+(.+)$/;
const HR_RE = /^(?:---+|===+|\*\*\*+)\s*$/;
const UL_TASK_RE = /^[-*+]\s+\[([ xX])\]\s+(.*)$/;
const UL_RE = /^[-*+]\s+(.*)$/;
const OL_RE = /^\d+\.\s+(.*)$/;
const QUOTE_RE = /^>\s?(.*)$/;
const FENCE_RE = /^```(.*)$/;

export function parseNotesMarkdown(input: string): NotesBlock[] {
  const normalized = input.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];

  const lines = normalized.split('\n');
  const blocks: NotesBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fence = trimmed.match(FENCE_RE);
    if (fence) {
      const lang = fence[1].trim() || undefined;
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        body.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing ```
      blocks.push({ type: 'code', lang, content: body.join('\n') });
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Heading (# / ## / ###)
    const heading = trimmed.match(HEADING_RE);
    if (heading) {
      const level = heading[1].length as 1 | 2 | 3;
      blocks.push({ type: 'heading', level, inlines: parseInlines(heading[2].trim()) });
      i += 1;
      continue;
    }

    // Blockquote (> ...)
    if (QUOTE_RE.test(trimmed)) {
      const quoteLines: NotesInline[][] = [];
      while (i < lines.length) {
        const match = lines[i].trim().match(QUOTE_RE);
        if (!match) break;
        quoteLines.push(parseInlines(match[1]));
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // Unordered list (- / * / + or - [ ] / - [x])
    if (UL_RE.test(trimmed)) {
      const items: Array<{ inlines: NotesInline[]; checked?: boolean }> = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        const taskMatch = cur.match(UL_TASK_RE);
        if (taskMatch) {
          items.push({
            checked: taskMatch[1].toLowerCase() === 'x',
            inlines: parseInlines(taskMatch[2]),
          });
          i += 1;
          continue;
        }
        const ulMatch = cur.match(UL_RE);
        if (!ulMatch) break;
        items.push({ inlines: parseInlines(ulMatch[1]) });
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // Ordered list (1. ...)
    if (OL_RE.test(trimmed)) {
      const items: NotesInline[][] = [];
      while (i < lines.length) {
        const olMatch = lines[i].trim().match(OL_RE);
        if (!olMatch) break;
        items.push(parseInlines(olMatch[1]));
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // Paragraph (consume consecutive non-special lines)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (
        !curTrim ||
        FENCE_RE.test(curTrim) ||
        HR_RE.test(curTrim) ||
        HEADING_RE.test(curTrim) ||
        QUOTE_RE.test(curTrim) ||
        UL_RE.test(curTrim) ||
        OL_RE.test(curTrim)
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    blocks.push({ type: 'paragraph', inlines: parseInlines(paraLines.join('\n')) });
  }

  return blocks;
}

function inlineHasSpoiler(inlines: readonly NotesInline[]): boolean {
  for (const node of inlines) {
    if (node.type === 'spoiler') return true;
    if ('children' in node && inlineHasSpoiler(node.children)) return true;
  }
  return false;
}

export function hasSpoilers(blocks: readonly NotesBlock[]): boolean {
  for (const block of blocks) {
    switch (block.type) {
      case 'heading':
      case 'paragraph':
        if (inlineHasSpoiler(block.inlines)) return true;
        break;
      case 'ul':
        if (block.items.some((item) => inlineHasSpoiler(item.inlines))) return true;
        break;
      case 'ol':
        if (block.items.some((item) => inlineHasSpoiler(item))) return true;
        break;
      case 'blockquote':
        if (block.lines.some((line) => inlineHasSpoiler(line))) return true;
        break;
      case 'code':
      case 'hr':
        break;
    }
  }
  return false;
}
