import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../package.json', import.meta.url));
const viteRequire = createRequire(require.resolve('vite/package.json'));
const { build } = viteRequire('esbuild');

const compiled = await build({
  absWorkingDir: root,
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  stdin: {
    contents: "export * from './src/features/detail/notes-markdown';",
    resolveDir: root,
    loader: 'ts',
  },
});

const loaded = { exports: {} };
new Function('module', 'exports', 'require', compiled.outputFiles[0].text)(loaded, loaded.exports, require);
const { hasSpoilers, parseNotesMarkdown, parseInlines } = loaded.exports;

test('empty or whitespace input returns empty blocks', () => {
  assert.deepEqual(parseNotesMarkdown(''), []);
  assert.deepEqual(parseNotesMarkdown('   \n  \n '), []);
});

test('parses headings, lists, task items, blockquotes, hr, and fenced code', () => {
  const md = [
    '# 通关记录',
    '## 支线备忘',
    '',
    '> 注意先走学妹线',
    '',
    '- [x] 真结局',
    '- [ ] 隐藏 CG',
    '',
    '1. 第一章选左',
    '2. 第二章存个档',
    '',
    '---',
    '```txt',
    'save_03.dat',
    '```',
  ].join('\n');

  const blocks = parseNotesMarkdown(md);
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[0].level, 1);
  assert.equal(blocks[1].type, 'heading');
  assert.equal(blocks[1].level, 2);
  assert.equal(blocks[2].type, 'blockquote');
  assert.equal(blocks[3].type, 'ul');
  assert.equal(blocks[3].items[0].checked, true);
  assert.equal(blocks[3].items[1].checked, false);
  assert.equal(blocks[4].type, 'ol');
  assert.equal(blocks[4].items.length, 2);
  assert.equal(blocks[5].type, 'hr');
  assert.equal(blocks[6].type, 'code');
  assert.equal(blocks[6].content, 'save_03.dat');
});

test('parses bold, italic, strike, inline code, and multiple spoilers', () => {
  const inlines = parseInlines('**重点** *斜体* ~~划掉~~ `flag` ||黑幕1|| 和 ||**黑幕2**||');
  assert.equal(inlines.filter((n) => n.type === 'bold').length, 1);
  assert.equal(inlines.filter((n) => n.type === 'italic').length, 1);
  assert.equal(inlines.filter((n) => n.type === 'strike').length, 1);
  assert.equal(inlines.filter((n) => n.type === 'code').length, 1);
  const spoilers = inlines.filter((n) => n.type === 'spoiler');
  assert.equal(spoilers.length, 2);
  assert.equal(spoilers[1].children[0].type, 'bold');
});

test('allows https links and rejects javascript: links', () => {
  const safe = parseInlines('[官网](https://example.com/game)');
  assert.deepEqual(safe, [{ type: 'link', label: '官网', href: 'https://example.com/game' }]);

  const unsafe = parseInlines('[点我](javascript:alert(1))');
  assert.equal(unsafe.some((n) => n.type === 'link'), false);
});

test('hasSpoilers detects nested spoilers inside lists and quotes', () => {
  assert.equal(hasSpoilers(parseNotesMarkdown('普通备忘')), false);
  assert.equal(hasSpoilers(parseNotesMarkdown('- 路线A：||其实是反派||')), true);
  assert.equal(hasSpoilers(parseNotesMarkdown('> ||结局反转||')), true);
});
