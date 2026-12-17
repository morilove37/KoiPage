import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../package.json', import.meta.url));
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild');

// 补丁在线下载 store 的整条流程放在模块级：组件卸载后任务仍在跑。
// 这里用可手动控制的假后端（invoke + 进度事件）驱动真实的 download-store.ts。
const compiled = await build({
  absWorkingDir: root,
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  stdin: {
    contents: `
      export * from './src/features/patches/download-store';
    `,
    resolveDir: root,
    loader: 'ts',
  },
  plugins: [
    {
      name: 'stub-api',
      setup(builder) {
        builder.onResolve({ filter: /^\.\/api$/ }, () => ({ path: 'stub-api', namespace: 'stub' }));
        builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: `
            const api = () => globalThis.__patchApi;
            export const onPatchDownloadProgress = (handler) => api().onProgress(handler);
            export const patchDownload = (...args) => api().download(...args);
            export const patchDownloadCancel = (id) => api().cancel(id);
          `,
          loader: 'js',
        }));
      },
    },
  ],
});
const mod = { exports: {} };
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(require, mod, mod.exports);
const { usePatchDownloadStore, resetPatchDownloadStoreForTests } = mod.exports;

const flush = async () => { await new Promise(setImmediate); await new Promise(setImmediate); };
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const CANDIDATE = {
  id: 'cand-1',
  provider: 'vndb',
  title: '简体中文汉化补丁',
  category: 'translation',
  directDownloadUrl: 'https://example.invalid/patch.zip',
  url: 'https://example.invalid/release',
  expectedSha256: 'abc123',
};

function installFakeApi() {
  const downloads = [];
  const cancelled = [];
  let progressHandler = null;
  globalThis.__patchApi = {
    onProgress(handler) { progressHandler = handler; return Promise.resolve(() => {}); },
    download(id, url, sha256, filename) {
      const task = { id, url, sha256, filename, ...deferred() };
      downloads.push(task);
      return task.promise;
    },
    cancel(id) { cancelled.push(id); return Promise.resolve(); },
  };
  return {
    downloads,
    cancelled,
    emitProgress: (payload) => progressHandler?.(payload),
    hasListener: () => progressHandler !== null,
  };
}

test.beforeEach(() => { resetPatchDownloadStoreForTests(); });

test('进度事件按 downloadId 过滤，旧任务或陌生任务的事件不能改写当前进度', async () => {
  const api = installFakeApi();
  resetPatchDownloadStoreForTests();
  const store = usePatchDownloadStore;
  const first = store.getState().start(1, CANDIDATE);
  assert.equal(api.hasListener(), true);
  const taskId = store.getState().active.progress.downloadId;

  api.emitProgress({ downloadId: 'someone-else', downloaded: 999, total: 1000 });
  assert.deepEqual(store.getState().active.progress, { downloadId: taskId, downloaded: 0, total: 0 });

  api.emitProgress({ downloadId: taskId, downloaded: 512, total: 1024 });
  assert.deepEqual(store.getState().active.progress, { downloadId: taskId, downloaded: 512, total: 1024 });

  // 模拟面板卸载：store 是模块级的，进度与任务不随组件消失。
  await flush();
  assert.equal(store.getState().active.progress.downloadId, taskId);
  assert.equal(store.getState().active.progress.downloaded, 512);

  api.downloads[0].resolve({ filePath: 'E:/downloads/patch.zip', fileName: 'patch.zip', bytes: 1024, sha256: 'abc' });
  await first;
  assert.equal(store.getState().active, null);
  assert.deepEqual(store.getState().completed, {
    gameId: 1,
    title: CANDIDATE.title,
    source: 'vndb',
    sourceUrl: CANDIDATE.url,
    filePath: 'E:/downloads/patch.zip',
  });
});

test('同一时间只允许一个下载；下载完成后 takeCompleted 只交付一次且只交给对应游戏', async () => {
  const api = installFakeApi();
  const store = usePatchDownloadStore;
  const first = store.getState().start(1, CANDIDATE);
  const second = store.getState().start(2, { ...CANDIDATE, id: 'cand-2', url: undefined, provider: 'custom:abc' });
  assert.equal(api.downloads.length, 1);
  assert.equal(store.getState().active.gameId, 1);

  api.downloads[0].resolve({ filePath: 'E:/downloads/a.zip' });
  await first;
  await second;
  assert.equal(api.downloads.length, 1);

  // 别的游戏来取不会拿走属于游戏 1 的结果。
  assert.equal(store.getState().takeCompleted(2), null);
  assert.equal(store.getState().completed.gameId, 1);
  const taken = store.getState().takeCompleted(1);
  assert.equal(taken.filePath, 'E:/downloads/a.zip');
  assert.equal(store.getState().completed, null);
  assert.equal(store.getState().takeCompleted(1), null);

  // 自定义源在结果里归一成 'custom'。
  const custom = store.getState().start(3, { ...CANDIDATE, id: 'cand-3', provider: 'custom:community', url: null, directDownloadUrl: 'https://example.invalid/c.zip' });
  assert.equal(api.downloads.length, 2);
  api.downloads[1].resolve({ filePath: 'E:/downloads/c.zip' });
  await custom;
  assert.equal(store.getState().completed.source, 'custom');
  assert.equal(store.getState().completed.sourceUrl, 'https://example.invalid/c.zip');
});

test('取消后立即清空任务，后端随后成功或失败的尾包都不会交付结果或报错', async () => {
  const api = installFakeApi();
  const store = usePatchDownloadStore;
  const first = store.getState().start(1, CANDIDATE);
  const taskId = store.getState().active.progress.downloadId;
  await store.getState().cancel();
  assert.deepEqual(api.cancelled, [taskId]);
  assert.equal(store.getState().active, null);

  api.emitProgress({ downloadId: taskId, downloaded: 10, total: 100 });
  assert.equal(store.getState().active, null);

  api.downloads[0].resolve({ filePath: 'E:/downloads/late.zip' });
  await first;
  assert.equal(store.getState().completed, null);
  assert.equal(store.getState().error, null);

  // 新任务可以立刻开始，且不会被上一个任务尾包干扰。
  const second = store.getState().start(1, CANDIDATE);
  const secondId = store.getState().active.progress.downloadId;
  assert.notEqual(secondId, taskId);
  api.downloads[1].reject(new Error('下载源断开'));
  await second;
  assert.equal(store.getState().active, null);
  assert.equal(store.getState().error.gameId, 1);
  assert.equal(store.getState().error.message, '下载源断开');
  assert.match(store.getState().error.title, /汉化补丁/);
  store.getState().dismissError();
  assert.equal(store.getState().error, null);
});

test('没有直链的候选不会创建任务；取消失败也照常复位', async () => {
  const api = installFakeApi();
  const store = usePatchDownloadStore;
  await store.getState().start(1, { ...CANDIDATE, directDownloadUrl: null });
  assert.equal(api.downloads.length, 0);
  assert.equal(store.getState().active, null);

  const first = store.getState().start(1, CANDIDATE);
  api.cancel = () => Promise.reject(new Error('backend gone'));
  await store.getState().cancel();
  assert.equal(store.getState().active, null);
  api.downloads[0].resolve({ filePath: 'E:/downloads/late.zip' });
  await first;
  assert.equal(store.getState().completed, null);
  await tick(5);
});
