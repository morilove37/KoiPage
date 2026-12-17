export interface MetadataIdLookup {
  vndbId?: string;
  twodfanId?: string;
}

export interface ParsedIdResult {
  id: string | null;
  error: string | null;
}

export interface ExistingIdMatch {
  title: string;
  reasons: string[];
}

function stripPositiveDigits(digits: string): string | null {
  if (!/^\d+$/.test(digits)) return null;
  const normalized = digits.replace(/^0+/, '');
  return normalized.length > 0 ? normalized : null;
}

function parseUrlSafe(raw: string): URL | null {
  try {
    return new URL(raw.includes('://') ? raw : `https://${raw}`);
  } catch {
    return null;
  }
}

function isTwodfanInputHint(trimmed: string): boolean {
  return /^(?:(?:https?:\/\/)?(?:www\.)?2dfan\.com\/|(?:2dfan|twodfan)[:\s])/i.test(trimmed);
}

function isVndbInputHint(trimmed: string): boolean {
  return /^(?:(?:https?:\/\/)?(?:www\.)?vndb\.org\/|vndb[:\s]|v\d+$)/i.test(trimmed);
}

/**
 * Parse a user-entered VNDB ID or URL (`v17`, `17`, `vndb:v17`, `https://vndb.org/v17`)
 * into canonical `v17` format.
 */
export function parseVndbId(raw: string): ParsedIdResult {
  const trimmed = raw.trim();
  if (!trimmed) return { id: null, error: null };
  if (isTwodfanInputHint(trimmed)) {
    return { id: null, error: '这是 2DFan 链接或 ID，请填写到 2DFan ID 栏。' };
  }

  const value = trimmed.replace(/^vndb(?::\s*|\s+)/i, '').trim();
  if (!value) {
    return { id: null, error: 'VNDB 条目 ID 无效，请输入如 v17、17 或 https://vndb.org/v17。' };
  }

  if (/vndb\.org\//i.test(value)) {
    const url = parseUrlSafe(value);
    if (
      !url ||
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.username !== '' ||
      url.password !== '' ||
      (url.hostname.toLowerCase() !== 'vndb.org' && url.hostname.toLowerCase() !== 'www.vndb.org')
    ) {
      return { id: null, error: 'VNDB 链接无效，请使用如 https://vndb.org/v17 的作品页地址。' };
    }
    const first = url.pathname.split('/').filter(Boolean)[0] ?? '';
    const match = /^v(\d+)$/i.exec(first);
    const digits = match ? stripPositiveDigits(match[1]) : null;
    if (!digits) {
      return { id: null, error: 'VNDB 链接需指向具体作品页（如 https://vndb.org/v17）。' };
    }
    return { id: `v${digits}`, error: null };
  }

  if (value.includes('://') || value.includes('/')) {
    return { id: null, error: 'VNDB 条目 ID 无效，请输入如 v17、17 或 https://vndb.org/v17。' };
  }

  const match = /^v?(\d+)$/i.exec(value);
  const digits = match ? stripPositiveDigits(match[1]) : null;
  if (!digits) {
    return { id: null, error: 'VNDB 条目 ID 无效，请输入如 v17、17 或 https://vndb.org/v17。' };
  }
  return { id: `v${digits}`, error: null };
}

/**
 * Parse a user-entered 2DFan ID or URL (`21`, `2dfan:21`, `https://2dfan.com/subjects/21`)
 * into canonical positive integer string format.
 */
export function parseTwodfanId(raw: string): ParsedIdResult {
  const trimmed = raw.trim();
  if (!trimmed) return { id: null, error: null };
  if (isVndbInputHint(trimmed)) {
    return { id: null, error: '这是 VNDB 链接或 ID，请填写到 VNDB ID 栏。' };
  }

  const value = trimmed.replace(/^(?:2dfan|twodfan)(?::\s*|\s+)/i, '').trim();
  if (!value) {
    return { id: null, error: '2DFan 条目 ID 必须为正整数（如 21 或 https://2dfan.com/subjects/21）。' };
  }

  if (/2dfan\.com\//i.test(value)) {
    const url = parseUrlSafe(value);
    if (
      !url ||
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.username !== '' ||
      url.password !== '' ||
      (url.hostname.toLowerCase() !== '2dfan.com' && url.hostname.toLowerCase() !== 'www.2dfan.com')
    ) {
      return { id: null, error: '2DFan 链接无效，请使用如 https://2dfan.com/subjects/21 的作品页地址。' };
    }
    const segments = url.pathname.split('/').filter(Boolean);
    const digits = segments[0] === 'subjects' && segments[1] ? stripPositiveDigits(segments[1]) : null;
    if (!digits) {
      return { id: null, error: '2DFan 链接需指向具体条目页（如 https://2dfan.com/subjects/21）。' };
    }
    return { id: digits, error: null };
  }

  if (value.includes('://') || value.includes('/')) {
    return { id: null, error: '2DFan 条目 ID 必须为正整数（如 21 或 https://2dfan.com/subjects/21）。' };
  }

  const digits = stripPositiveDigits(value);
  if (!digits) {
    return { id: null, error: '2DFan 条目 ID 必须为正整数（如 21 或 https://2dfan.com/subjects/21）。' };
  }
  return { id: digits, error: null };
}

interface InlineTokenHit {
  provider: 'vndb' | '2dfan';
  id: string;
  unambiguous: boolean;
}

function parseInlineToken(token: string): InlineTokenHit | null {
  if (/^(?:https?:\/\/)?(?:www\.)?vndb\.org\//i.test(token)) {
    const parsed = parseVndbId(token);
    return parsed.id ? { provider: 'vndb', id: parsed.id, unambiguous: true } : null;
  }
  if (/^vndb:v?\d+$/i.test(token)) {
    const parsed = parseVndbId(token);
    return parsed.id ? { provider: 'vndb', id: parsed.id, unambiguous: true } : null;
  }
  if (/^v\d+$/i.test(token)) {
    const parsed = parseVndbId(token);
    return parsed.id ? { provider: 'vndb', id: parsed.id, unambiguous: false } : null;
  }
  if (/^(?:https?:\/\/)?(?:www\.)?2dfan\.com\//i.test(token)) {
    const parsed = parseTwodfanId(token);
    return parsed.id ? { provider: '2dfan', id: parsed.id, unambiguous: true } : null;
  }
  if (/^(?:2dfan|twodfan):\d+$/i.test(token)) {
    const parsed = parseTwodfanId(token);
    return parsed.id ? { provider: '2dfan', id: parsed.id, unambiguous: true } : null;
  }
  return null;
}

function classifyInlineInput(raw: string): { ids: MetadataIdLookup; unambiguous: boolean } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const normalized = trimmed.replace(/\b(vndb|2dfan|twodfan):\s+/gi, '$1:');
  const tokens = normalized.split(/[\s,，;；]+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > 2) return null;

  let vndbId: string | undefined;
  let twodfanId: string | undefined;
  let unambiguous = true;

  for (const token of tokens) {
    const hit = parseInlineToken(token);
    if (!hit) return null;
    if (!hit.unambiguous) unambiguous = false;
    if (hit.provider === 'vndb') {
      if (vndbId !== undefined) return null;
      vndbId = hit.id;
    } else {
      if (twodfanId !== undefined) return null;
      twodfanId = hit.id;
    }
  }

  if (!vndbId && !twodfanId) return null;
  const ids: MetadataIdLookup = {};
  if (vndbId) ids.vndbId = vndbId;
  if (twodfanId) ids.twodfanId = twodfanId;
  return { ids, unambiguous };
}

/**
 * Recognise one or two VNDB/2DFan tokens in a single-line input (URLs, `vndb:`/`2dfan:` prefixes, or `v17`).
 * Bare integers like `428` are intentionally ignored so numeric game titles still search normally.
 */
export function detectInlineIds(raw: string): MetadataIdLookup | null {
  return classifyInlineInput(raw)?.ids ?? null;
}

/**
 * True only when every token is an unambiguous URL or explicit `vndb:`/`2dfan:`/`twodfan:` prefix.
 * Excludes bare `v17` so searching a title like `V10` still goes to title search unless the user clicks the hint.
 */
export function isUnambiguousInlineIdQuery(raw: string): boolean {
  return classifyInlineInput(raw)?.unambiguous ?? false;
}

export function formatIdLookupLabel(ids: MetadataIdLookup): string {
  const parts: string[] = [];
  if (ids.vndbId) parts.push(`VNDB ${ids.vndbId}`);
  if (ids.twodfanId) parts.push(`2DFan ${ids.twodfanId}`);
  return parts.join(' · ');
}

export function findExistingIdMatches(
  ids: MetadataIdLookup,
  existingGames: ReadonlyArray<{ title: string; vndbId?: string | null; twodfanId?: string | null }>,
): ExistingIdMatch[] {
  const targetVndb = ids.vndbId ? parseVndbId(ids.vndbId).id : null;
  const targetTwodfan = ids.twodfanId ? parseTwodfanId(ids.twodfanId).id : null;
  if (!targetVndb && !targetTwodfan) return [];

  const matches: ExistingIdMatch[] = [];
  for (const game of existingGames) {
    const reasons: string[] = [];
    if (targetVndb && game.vndbId && parseVndbId(game.vndbId).id === targetVndb) {
      reasons.push(`VNDB ${targetVndb}`);
    }
    if (targetTwodfan && game.twodfanId && parseTwodfanId(game.twodfanId).id === targetTwodfan) {
      reasons.push(`2DFan ${targetTwodfan}`);
    }
    if (reasons.length > 0) {
      matches.push({ title: game.title, reasons });
    }
  }
  return matches;
}
