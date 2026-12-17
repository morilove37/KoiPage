/**
 * 轻量、安全的 Markdown → HTML 渲染，只覆盖 AI 回复常用的语法子集。
 *
 * 所有原始文本先做 HTML 转义，再套用有限的几种行内格式；链接只允许
 * http/https/mailto，因此模型输出里的 `<script>`、`<img onerror>`、
 * `javascript:` 链接都只会变成可见文字。纯函数、零依赖，便于单测。
 */

const ESCAPES: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, char => ESCAPES[char] ?? char);
}

/** 仅放行三种安全协议；其余（javascript:、data:、vbscript: 等）一律拒绝。 */
export function isSafeLink(raw: string): boolean {
  const url = raw.trim();
  if (!url || /\s/.test(url)) return false;
  for (let index = 0; index < url.length; index += 1) if (url.charCodeAt(index) < 0x20) return false;
  return /^https?:\/\/[^\s]+$/i.test(url) || /^mailto:[^\s]+$/i.test(url);
}

/** 行内格式：代码、链接、加粗、删除线、斜体。输入必须已经过 HTML 转义。 */
function inline(escaped: string): string {
  const stash: string[] = [];
  // 私用区哨兵，不会出现在模型回复的正常文本里，也避开了控制字符。
  const open = '\uE000';
  const close = '\uE001';
  const keep = (html: string) => {
    stash.push(html);
    return `${open}${stash.length - 1}${close}`;
  };
  let text = escaped.replace(/`([^`\n]+)`/g, (_match, code: string) => keep(`<code>${code}</code>`));
  text = text.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (match, label: string, href: string) => {
    // href 已经转义；恢复 &amp; 等实体只用于协议判断，属性里仍用转义后的值。
    const raw = href.replace(/&amp;/g, '&');
    return isSafeLink(raw)
      ? keep(`<a href="${href}" target="_blank" rel="noopener noreferrer nofollow">${label}</a>`)
      : match;
  });
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  return text.replace(new RegExp(`${open}(\\d+)${close}`, 'g'), (_match, index: string) => stash[Number(index)] ?? '');
}

const HEADING = /^(#{1,6})\s+(.*)$/;
const FENCE = /^\s*```\s*([A-Za-z0-9+#._-]*)\s*$/;
const UNORDERED = /^\s*[-*+]\s+(.*)$/;
const ORDERED = /^\s*\d+[.)]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;

function isBlockStart(line: string): boolean {
  return FENCE.test(line) || HEADING.test(line) || UNORDERED.test(line) || ORDERED.test(line)
    || QUOTE.test(line) || RULE.test(line);
}

export function renderMarkdown(source: string): string {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index += 1; continue; }

    const fence = FENCE.exec(line);
    if (fence) {
      const language = fence[1] ? ` class="language-${escapeHtml(fence[1])}"` : '';
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
        code.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1; // 跳过收尾围栏；流式输出未闭合时也照常收尾
      out.push(`<pre><code${language}>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min(heading[1].length + 2, 6);
      out.push(`<h${level}>${inline(escapeHtml(heading[2].trim()))}</h${level}>`);
      index += 1;
      continue;
    }

    if (RULE.test(line)) {
      out.push('<hr/>');
      index += 1;
      continue;
    }

    if (UNORDERED.test(line) || ORDERED.test(line)) {
      const ordered = !UNORDERED.test(line);
      const pattern = ordered ? ORDERED : UNORDERED;
      const items: string[] = [];
      while (index < lines.length && pattern.test(lines[index])) {
        const match = pattern.exec(lines[index])!;
        items.push(`<li>${inline(escapeHtml(match[1]))}</li>`);
        index += 1;
      }
      out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
      continue;
    }

    if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && QUOTE.test(lines[index])) {
        quoted.push(inline(escapeHtml(QUOTE.exec(lines[index])![1])));
        index += 1;
      }
      out.push(`<blockquote><p>${quoted.join('<br/>')}</p></blockquote>`);
      continue;
    }

    const paragraph: string[] = [];
    while (index < lines.length && lines[index].trim() && !isBlockStart(lines[index])) {
      paragraph.push(inline(escapeHtml(lines[index])));
      index += 1;
    }
    out.push(`<p>${paragraph.join('<br/>')}</p>`);
  }
  return out.join('');
}
