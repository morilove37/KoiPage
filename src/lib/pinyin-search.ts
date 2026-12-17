/**
 * 拼音 / 假名搜索索引。
 *
 * 为什么单独拆一个文件：过滤函数每敲一个键都要对整库跑一遍，
 * 把「标题 → 全拼 + 首字母 + 假名罗马字」的换算结果缓存下来，
 * 每次输入就只剩字符串包含判断，不必反复调用分词库。
 */
/**
 * F2：`pinyin-pro`（~220KB 独立 chunk）不再静态进入主入口。
 * 浏览器里第一次遇到拉丁输入才动态 `import('pinyin-pro')`；在它加载完成前，
 * 汉字原样保留在索引里，退化为普通子串匹配（假名罗马字不依赖该库，照常工作）。
 * Node 测试环境则在模块求值时同步加载，保证纯函数 API 仍是同步语义。
 */
type PinyinFn = typeof import('pinyin-pro').pinyin;
declare const require: ((id: string) => unknown) | undefined;
type NodeRequire = (id: string) => unknown;

let pinyinFn: PinyinFn | null = null;
let pinyinLoading: Promise<void> | null = null;
let pinyinLoads = 0;
let pinyinRevision = 0;
const pinyinListeners = new Set<() => void>();

export function subscribePinyinReady(listener: () => void): () => void {
  pinyinListeners.add(listener);
  return () => {
    pinyinListeners.delete(listener);
  };
}

export function pinyinReadyVersion(): number {
  return pinyinRevision;
}

function loadPinyinSyncInNode(): PinyinFn | null {
  try {
    // esbuild 打包的 CJS 测试 bundle 直接提供同步 require。
    if (typeof require === 'function') {
      const loaded = require('pinyin-pro') as { pinyin?: PinyinFn };
      if (typeof loaded?.pinyin === 'function') return loaded.pinyin;
    }
  } catch {
    // 继续尝试 ESM 路径
  }
  try {
    const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown; cwd?: () => string } }).process;
    const moduleApi = proc?.getBuiltinModule?.('module') as { createRequire?: (file: string) => NodeRequire } | undefined;
    const requireFn = moduleApi?.createRequire;
    if (typeof requireFn === 'function') {
      const base = proc?.cwd ? `${proc.cwd()}/package.json` : import.meta.url;
      const loaded = requireFn(base)('pinyin-pro') as { pinyin?: PinyinFn };
      if (typeof loaded?.pinyin === 'function') return loaded.pinyin;
    }
  } catch {
    // 非 Node 或包不可用时保持未加载状态，等待动态 import。
  }
  return null;
}

/** 是否已加载拼音库（未加载时汉字查询降级为子串匹配）。 */
export function isPinyinReady(): boolean {
  return pinyinFn !== null;
}

/** 累计动态加载次数（测试用：确认只加载一次）。 */
export function pinyinLoadCount(): number {
  return pinyinLoads;
}

/**
 * 确保拼音库已加载。浏览器首次需要拼音时由查询路径自动调用；
 * 也可以提前调用预热。并发调用共享同一个 Promise，只加载一次。
 */
export function ensurePinyinLoaded(): Promise<void> {
  if (pinyinFn) return Promise.resolve();
  if (pinyinLoading) return pinyinLoading;
  pinyinLoads += 1;
  pinyinLoading = import('pinyin-pro')
    .then(module => {
      pinyinFn = module.pinyin;
      // 未加载期间建出的索引不含拼音，不能留在缓存里。
      resetSearchIndexCache();
      pinyinRevision += 1;
      for (const listener of pinyinListeners) listener();
    })
    .catch(error => {
      pinyinLoading = null;
      throw error;
    });
  return pinyinLoading;
}

/** 测试/诊断用：丢弃已加载的拼音库，回到降级态。 */
export function resetPinyinForTests(): void {
  pinyinFn = null;
  pinyinLoading = null;
  pinyinLoads = 0;
  pinyinRevision = 0;
  resetSearchIndexCache();
}

if (typeof window === 'undefined') {
  pinyinFn = loadPinyinSyncInNode();
}

export interface SearchIndex {
  /** 全拼 / 罗马字 / 拉丁字母，连续无分隔；未识别的汉字原样保留，至少还能子串命中。 */
  plain: string;
  /** 逐字首字母，用来支持「lyzzr」这种缩写输入。 */
  initials: string;
}

export interface SearchIndexStats {
  /** 当前缓存条目数。 */
  size: number;
  /** 累计真正执行换算的次数，测试用它验证缓存生效。 */
  builds: number;
}

const indexCache = new Map<string, SearchIndex>();

/**
 * 缓存上限。galgame 库通常几千条，给足空间。
 *
 * 超了只淘汰最老的一批而不是整表清空：清空之后的下一次按键要把整库重新换算
 * 一遍（8000 条文本实测 25–50ms 同步阻塞，打字会卡）。淘汰一小批的代价是那一
 * 批下次重建，摊在后续按键上，不会一次性卡住。
 */
const CACHE_LIMIT = 4000;
const CACHE_EVICT_BATCH = 512;

let buildCount = 0;

const HIRAGANA_START = 0x30a1;
const HIRAGANA_END = 0x30f6;
const KATAKANA_TO_HIRAGANA_OFFSET = 0x60;

const KANA_CHAR = /^[\u3041-\u3096\u30a1-\u30f6]$/;
const LATIN_TOKEN = /^[a-z0-9]+$/;
const HAN_CHAR = /^\p{Script=Han}$/u;
const WHITESPACE = /\s/;

/**
 * 片假名整体下移 0x60 即对应平假名。
 * 这是「ピュア」能搜到「ぴゅあ」的唯一前提——两种写法必须落到同一个串上。
 */
export function normalizeKana(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    out += code >= HIRAGANA_START && code <= HIRAGANA_END
      ? String.fromCodePoint(code - KATAKANA_TO_HIRAGANA_OFFSET)
      : char;
  }
  return out;
}

/** 平假名到罗马字的最小映射：五十音主体 + 浊音半浊音，够 galgame 标题用。 */
const KANA_ROMAJI: Record<string, string> = {
  あ: 'a', い: 'i', う: 'u', え: 'e', お: 'o',
  か: 'ka', き: 'ki', く: 'ku', け: 'ke', こ: 'ko',
  さ: 'sa', し: 'shi', す: 'su', せ: 'se', そ: 'so',
  た: 'ta', ち: 'chi', つ: 'tsu', て: 'te', と: 'to',
  な: 'na', に: 'ni', ぬ: 'nu', ね: 'ne', の: 'no',
  は: 'ha', ひ: 'hi', ふ: 'fu', へ: 'he', ほ: 'ho',
  ま: 'ma', み: 'mi', む: 'mu', め: 'me', も: 'mo',
  や: 'ya', ゆ: 'yu', よ: 'yo',
  ら: 'ra', り: 'ri', る: 'ru', れ: 're', ろ: 'ro',
  わ: 'wa', ゐ: 'i', ゑ: 'e', を: 'o', ん: 'n', ゔ: 'vu',
  が: 'ga', ぎ: 'gi', ぐ: 'gu', げ: 'ge', ご: 'go',
  ざ: 'za', じ: 'ji', ず: 'zu', ぜ: 'ze', ぞ: 'zo',
  だ: 'da', ぢ: 'ji', づ: 'zu', で: 'de', ど: 'do',
  ば: 'ba', び: 'bi', ぶ: 'bu', べ: 'be', ぼ: 'bo',
  ぱ: 'pa', ぴ: 'pi', ぷ: 'pu', ぺ: 'pe', ぽ: 'po',
  ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o',
  ゃ: 'ya', ゅ: 'yu', ょ: 'yo', ゎ: 'wa',
};

/** 拗音 / 外来音：不处理的话「ぴゅあ」会拆成 piyu+a，搜 pyua 就落空。 */
const KANA_DIGRAPHS: Record<string, string> = {
  きゃ: 'kya', きゅ: 'kyu', きょ: 'kyo',
  しゃ: 'sha', しゅ: 'shu', しょ: 'sho',
  ちゃ: 'cha', ちゅ: 'chu', ちょ: 'cho',
  にゃ: 'nya', にゅ: 'nyu', にょ: 'nyo',
  ひゃ: 'hya', ひゅ: 'hyu', ひょ: 'hyo',
  みゃ: 'mya', みゅ: 'myu', みょ: 'myo',
  りゃ: 'rya', りゅ: 'ryu', りょ: 'ryo',
  ぎゃ: 'gya', ぎゅ: 'gyu', ぎょ: 'gyo',
  じゃ: 'ja', じゅ: 'ju', じょ: 'jo',
  びゃ: 'bya', びゅ: 'byu', びょ: 'byo',
  ぴゃ: 'pya', ぴゅ: 'pyu', ぴょ: 'pyo',
  ふぁ: 'fa', ふぃ: 'fi', ふぇ: 'fe', ふぉ: 'fo',
  てぃ: 'ti', でぃ: 'di', うぃ: 'wi', うぇ: 'we', うぉ: 'wo',
};

/**
 * 假名转罗马字，按音节切分返回。
 *
 * 遇到促音把下一个音节的首字母叠一次，长音符直接丢掉——搜索不需要长度信息，
 * 留着反而挡住「こひ」这种输入。
 *
 * 拆成音节数组而不是直接拼串，是为了让首字母索引能逐音节取：`あさひな` 的缩写
 * 应该是 `asn` 而不是整段的 `a`，否则假名标题的缩写搜索永远只有首字母。
 */
export function toRomajiSyllables(text: string): string[] {
  const kana = normalizeKana(text).toLowerCase();
  const out: string[] = [];
  for (let i = 0; i < kana.length; i += 1) {
    const pair = kana.slice(i, i + 2);
    const digraph = KANA_DIGRAPHS[pair];
    if (digraph) {
      out.push(digraph);
      i += 1;
      continue;
    }
    const char = kana[i];
    if (char === 'っ') {
      const nextPair = kana.slice(i + 1, i + 3);
      const next = KANA_DIGRAPHS[nextPair] ?? KANA_ROMAJI[kana[i + 1] ?? ''];
      if (next) out.push(next.slice(0, 1));
      continue;
    }
    if (char === 'ー') continue;
    out.push(KANA_ROMAJI[char] ?? char);
  }
  return out;
}

export function toRomaji(text: string): string {
  return toRomajiSyllables(text).join('');
}

function buildIndex(text: string): SearchIndex {
  // 假名必须先按「连续假名串」整体转罗马字：交给分词库只会逐字拆开，
  // 拗音「ゅ」被单独处理就会变成 piyu+a，搜 pyua 直接落空。
  const segments: Array<{ kana: string } | { char: string }> = [];
  let run = '';
  for (const char of text) {
    if (KANA_CHAR.test(char)) {
      run += char;
      continue;
    }
    if (run) {
      segments.push({ kana: run });
      run = '';
    }
    segments.push({ char });
  }
  if (run) segments.push({ kana: run });

  let plain = '';
  let initials = '';
  const appendKana = (kana: string) => {
    const syllables = toRomajiSyllables(kana);
    plain += syllables.join('');
    // 逐音节取首字母：「あさひな」→ `asn`，整段只取一个 `a` 的话假名标题的
    // 缩写搜索永远搜不到。
    initials += syllables.map((syllable) => syllable.slice(0, 1)).join('');
  };

  if (pinyinFn) {
    // 连续汉字段合并成一次 pinyin 调用：`type: 'array'` 对每个汉字各返回
    // 一个音节，因此仍然逐字贡献首字母（「恋与制作人」→ 5 个音节、lyzzr），
    // 只是整库构建不再每字调用一次分词库。
    let hanRun = '';
    const flushHan = () => {
      if (!hanRun) return;
      const syllables = pinyinFn!(hanRun, { toneType: 'none', type: 'array', v: true }) as string[];
      for (const syllable of syllables) {
        const value = (syllable ?? '').toLowerCase();
        plain += value;
        initials += value.slice(0, 1);
      }
      hanRun = '';
    };
    for (const segment of segments) {
      if ('kana' in segment) {
        flushHan();
        appendKana(segment.kana);
        continue;
      }
      const char = segment.char;
      if (HAN_CHAR.test(char)) {
        hanRun += char;
        continue;
      }
      flushHan();
      if (WHITESPACE.test(char)) continue;
      const lowered = char.toLowerCase();
      if (LATIN_TOKEN.test(lowered)) {
        plain += lowered;
        initials += lowered;
      }
      // 标点、符号、括号一律不入索引，否则「恋-与」这类标题会被符号切断。
    }
    flushHan();
    return { plain, initials };
  }

  // 拼音库尚未加载完成：不调用任何同步换算，汉字原样留在索引里，查询退化为
  // 普通子串匹配（结果只是暂时缺少拼音命中，不会出错）；加载完成后缓存清空重建。
  for (const segment of segments) {
    if ('kana' in segment) {
      appendKana(segment.kana);
      continue;
    }
    const char = segment.char;
    if (WHITESPACE.test(char)) continue;
    const lowered = char.toLowerCase();
    if (LATIN_TOKEN.test(lowered)) {
      plain += lowered;
      initials += lowered;
      continue;
    }
    if (HAN_CHAR.test(char)) {
      plain += char;
      initials += char;
    }
  }
  return { plain, initials };
}

/** 取（并缓存）一段文本的搜索索引。纯函数语义：同样的入参永远给同样的结果。 */
export function searchIndex(text: string): SearchIndex {
  const cached = indexCache.get(text);
  if (cached) return cached;
  const built = buildIndex(text);
  if (indexCache.size >= CACHE_LIMIT) {
    // Map 的迭代顺序就是插入顺序，从头部删即最老的一批（FIFO）。
    let drop = Math.min(CACHE_EVICT_BATCH, indexCache.size);
    for (const key of indexCache.keys()) {
      indexCache.delete(key);
      drop -= 1;
      if (drop <= 0) break;
    }
  }
  indexCache.set(text, built);
  buildCount += 1;
  return built;
}

/** 缓存与换算统计，测试用来验证「同一个串只换算一次」。 */
export function searchIndexStats(): SearchIndexStats {
  return { size: indexCache.size, builds: buildCount };
}

/** 清空缓存。测试之间互不干扰，也方便将来做「重建索引」。 */
export function resetSearchIndexCache(): void {
  indexCache.clear();
  buildCount = 0;
}

function normalizeNeedle(needle: string): string {
  return normalizeKana(needle).toLowerCase().replace(/\s+/g, '');
}

export function matchesSearch(index: SearchIndex, needle: string): boolean {
  const normalized = normalizeNeedle(needle);
  if (!normalized) return true;
  if (index.plain.includes(normalized) || index.initials.includes(normalized)) return true;
  const romaji = toRomaji(normalized);
  if (romaji === normalized) return false;
  return index.plain.includes(romaji) || index.initials.includes(romaji);
}

/**
 * 只有纯拉丁输入才值得算拼音：中文/假名输入时原串子串匹配就够准，
 * 白算一遍整库的拼音只会让每次按键卡顿。
 */
export function isLatinNeedle(needle: string): boolean {
  const trimmed = needle.trim().toLowerCase();
  return trimmed.length > 0 && /^[a-z0-9 ]+$/.test(trimmed);
}

/**
 * 输入里含假名。
 *
 * 假名不能走纯子串：标题写的是片假名「ピュア」，用户敲的是平假名「ぴゅあ」，
 * 两种写法在原始串里互不包含，必须先归一到同一个形式才比得上。
 */
export function isKanaNeedle(needle: string): boolean {
  return /[\u3041-\u3096\u30a1-\u30f6]/.test(needle);
}

/**
 * 是否值得再走一遍索引匹配。
 *
 * 拉丁输入要拼音（「ry」「liao」搜「恋」），假名输入要罗马字归一；
 * 中文输入一律返回 false —— 那种情况下原串子串命中已经足够准，
 * 每敲一个字都对全库重算拼音是纯粹的浪费。
 */
export function needsSearchIndex(needle: string): boolean {
  return isLatinNeedle(needle) || isKanaNeedle(needle);
}

/** 组合入口：既非拉丁也非假名就直接放弃，交给调用方的原串匹配。 */
export function matchesPinyinSearch(text: string, needle: string): boolean {
  if (!needsSearchIndex(needle)) return false;
  if (typeof window !== 'undefined' && !pinyinFn && isLatinNeedle(needle)) {
    void ensurePinyinLoaded().catch(() => {});
  }
  return matchesSearch(searchIndex(text), needle);
}
