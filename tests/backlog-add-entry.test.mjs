import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backlogAddAction, gameContextActions } from '../src/features/library/context-menu.ts';
import { filterQueueCandidates, queueCandidates } from '../src/features/backlog/model.ts';

const game = (id, patch = {}) => ({ id, title: `游戏 ${id}`, favorite: 0, status: 'unplayed',
  installPath: 'E:\\Games\\Title', exePath: 'E:\\Games\\Title\\game.exe', savePath: 'E:\\Saves', ...patch });
const ready = { loaded: true, archived: false, process: 'idle', busy: false };

test('队列动作在单部与多选下给出对应文案并落在 queue 分组', () => {
  const single = gameContextActions([game(1)], ready).find(a => a.id === 'backlog:add');
  assert.equal(single.label, '加入待玩队列');
  assert.equal(single.group, 'queue');
  assert.equal(single.disabled, false);
  assert.equal(single.hint, undefined);

  const many = gameContextActions([game(1), game(2), game(3)], ready).find(a => a.id === 'backlog:add');
  assert.equal(many.label, '把选中的 3 部加入待玩');
  assert.equal(many.group, 'queue');
  assert.equal(many.disabled, false);
});

test('已在队列中的游戏不能再加，并给出原因', () => {
  const actions = gameContextActions([game(7)], { ...ready, queuedIds: new Set([7]) });
  const action = actions.find(a => a.id === 'backlog:add');
  assert.equal(action.disabled, true);
  assert.equal(action.hint, '已在待玩队列中');
});

test('多选里只有一部分在队列时仍然可以点，靠后端幂等兜住重复', () => {
  const action = backlogAddAction([game(1), game(2)], { ...ready, queuedIds: new Set([1]) });
  assert.equal(action.disabled, false);
  assert.equal(action.hint, undefined);
  // 全部都在队列里才禁用。
  assert.equal(backlogAddAction([game(1), game(2)], { ...ready, queuedIds: new Set([1, 2]) }).disabled, true);
});

test('缺少队列信息时按都不在队列处理，不影响其它动作', () => {
  const action = backlogAddAction([game(1)], ready);
  assert.equal(action.disabled, false);
  assert.equal(gameContextActions([game(1)], ready).filter(a => a.group === 'queue').length, 1);
});

test('写入进行中时队列动作也禁用', () => {
  assert.equal(backlogAddAction([game(1)], { ...ready, busy: true }).disabled, true);
  assert.equal(backlogAddAction([game(1), game(2)], { ...ready, busy: true }).disabled, true);
});

test('空选择不产生队列动作', () => {
  assert.deepEqual(gameContextActions([], ready), []);
});

test('候选过滤排除已在队列的条目并保持库里的顺序', () => {
  const library = [game(1), game(2), game(3)];
  assert.deepEqual(queueCandidates(library, [{ id: 2 }]).map(g => g.id), [1, 3]);
  assert.deepEqual(queueCandidates(library, []).map(g => g.id), [1, 2, 3]);
});

test('候选搜索命中标题、原名与开发商，空关键词表示不过滤', () => {
  const library = [
    { id: 1, title: 'Summer Pockets', originalTitle: 'サマーポケッツ', developer: 'Key' },
    { id: 2, title: 'Clannad', originalTitle: null, developer: 'Key' },
    { id: 3, title: 'Steins;Gate', originalTitle: null, developer: 'Nitroplus' },
  ];
  assert.deepEqual(filterQueueCandidates(library, [], '').map(g => g.id), [1, 2, 3]);
  assert.deepEqual(filterQueueCandidates(library, [], '  ').map(g => g.id), [1, 2, 3]);
  assert.deepEqual(filterQueueCandidates(library, [], 'pockets').map(g => g.id), [1]);
  assert.deepEqual(filterQueueCandidates(library, [], 'サマー').map(g => g.id), [1]);
  assert.deepEqual(filterQueueCandidates(library, [], 'key').map(g => g.id), [1, 2]);
  // 已排队的条目即使命中关键词也不再出现在候选里。
  assert.deepEqual(filterQueueCandidates(library, [{ id: 2 }], 'key').map(g => g.id), [1]);
  assert.deepEqual(filterQueueCandidates(library, [], '没有这部').map(g => g.id), []);
});
