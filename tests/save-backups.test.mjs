import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSaveBackupConfig, snapshotReason, formatSnapshotSize, saveSourceDirectory } from '../src/features/save-backups/model.ts';

test('automatic saves stay opt-in for missing or malformed configuration', () => {
  for (const value of [null, undefined, {}, { beforeLaunch: 'true', afterExit: 1, keepAutomatic: '5' }]) {
    assert.deepEqual(normalizeSaveBackupConfig(value), { beforeLaunch: false, afterExit: false, keepAutomatic: 10 });
  }
});

test('automatic retention is bounded and non-integral or non-finite values use the default', () => {
  assert.equal(normalizeSaveBackupConfig({ keepAutomatic: 0 }).keepAutomatic, 1);
  assert.equal(normalizeSaveBackupConfig({ keepAutomatic: 99 }).keepAutomatic, 50);
  for (const value of [NaN, Infinity, 2.5]) assert.equal(normalizeSaveBackupConfig({ keepAutomatic: value }).keepAutomatic, 10);
  assert.deepEqual(normalizeSaveBackupConfig({ beforeLaunch: true, afterExit: true, keepAutomatic: 7 }), { beforeLaunch: true, afterExit: true, keepAutomatic: 7 });
});

test('restore safety snapshots are distinguishable and unknown reasons remain visible', () => {
  assert.equal(snapshotReason('beforeRestore'), '恢复前安全备份');
  assert.equal(snapshotReason('manual'), '手动备份');
  assert.equal(snapshotReason('new-trigger'), 'new-trigger');
});

test('file sizes handle empty saves, unit boundaries and invalid data', () => {
  assert.equal(formatSnapshotSize(0), '0 B');
  assert.equal(formatSnapshotSize(1023), '1023 B');
  assert.equal(formatSnapshotSize(1024), '1.0 KB');
  assert.equal(formatSnapshotSize(1024 ** 3), '1.0 GB');
  assert.equal(formatSnapshotSize(-1), '大小未知');
});

test('opening the save source resolves folders and files to a directory', () => {
  // 已是目录：去掉尾部斜杠（盘符根除外），不误把版本号之类的点当成扩展名。
  assert.equal(saveSourceDirectory('E:\\Games\\Title\\savedata\\'), 'E:\\Games\\Title\\savedata');
  assert.equal(saveSourceDirectory('E:\\Games\\Title\\savedata'), 'E:\\Games\\Title\\savedata');
  assert.equal(saveSourceDirectory('E:\\Games\\v1.2\\save'), 'E:\\Games\\v1.2\\save');
  assert.equal(saveSourceDirectory('  E:/Games/Title/  '), 'E:/Games/Title');
  assert.equal(saveSourceDirectory('D:/'), 'D:\\');
  assert.equal(saveSourceDirectory('C:\\'), 'C:\\');
  // 指向文件：取其所在目录，盘符根保留分隔符，避免变成盘符相对路径。
  assert.equal(saveSourceDirectory('E:/Games/Title/save.dat'), 'E:/Games/Title');
  assert.equal(saveSourceDirectory('E:\\Games\\Title\\save\\data.sav'), 'E:\\Games\\Title\\save');
  assert.equal(saveSourceDirectory('E:\\Games\\save.dat'), 'E:\\Games');
  assert.equal(saveSourceDirectory('C:\\save.bin'), 'C:\\');
  assert.equal(saveSourceDirectory('C:/save.bin'), 'C:/');
  // 没有可打开的内容时返回空串，调用方据此禁用按钮。
  assert.equal(saveSourceDirectory(''), '');
  assert.equal(saveSourceDirectory('   '), '');
});
