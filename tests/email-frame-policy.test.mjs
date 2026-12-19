import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('desktop CSP restricts embedded frames to the official email verification page',()=>{
  const config=JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json',import.meta.url),'utf8'));
  const frames=config.app.security.csp.split(';').map(rule=>rule.trim().split(/\s+/))
    .filter(([name])=>name==='frame-src');
  assert.deepEqual(frames,[['frame-src','https://api.koipage.xyz/email-verification']]);
});
