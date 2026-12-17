import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HIDDEN_GAMES_SAVE_DELAY_MS, createHiddenGamesSaver, sameHiddenGames, toggleHiddenGame } from '../src/features/friends/privacy-draft.ts';
import { LIVE_ELAPSED_INTERVAL_MS } from '../src/features/friends/timing.ts';

const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function fakeTimers(){
  let next=1;const pending=new Map();
  return{
    pending,
    timers:{
      setTimeout(task,ms){const id=next++;pending.set(id,{task,ms});return id;},
      clearTimeout(id){pending.delete(id);},
    },
    fire(){const entries=[...pending];pending.clear();for(const [,entry] of entries)entry.task();},
  };
}

test('hidden game toggle is optimistic, immutable and idempotent',()=>{
  const start=Object.freeze([2,5]);
  assert.deepEqual(toggleHiddenGame(start,7,true),[2,5,7]);
  assert.deepEqual(toggleHiddenGame(start,2,false),[5]);
  assert.deepEqual(toggleHiddenGame(start,2,true),[2,5]);
  assert.deepEqual(toggleHiddenGame(start,9,false),[2,5]);
  assert.deepEqual(start,[2,5]);
  assert.equal(sameHiddenGames([2,5],[5,2]),true);
  assert.equal(sameHiddenGames([2,5],[2]),false);
  assert.equal(sameHiddenGames([2,5],[2,6]),false);
});

test('hidden game edits are debounced and only the last selection is saved',async()=>{
  const clock=fakeTimers(),saved=[];
  const saver=createHiddenGamesSaver({save:async ids=>{saved.push(ids);},timers:clock.timers});
  saver.change([2]);
  saver.change([2,5]);
  saver.change([2,5,7]);
  assert.equal(clock.pending.size,1);
  assert.equal([...clock.pending.values()][0].ms,HIDDEN_GAMES_SAVE_DELAY_MS);
  assert.equal(HIDDEN_GAMES_SAVE_DELAY_MS,500);
  assert.deepEqual(saved,[]);
  clock.fire();
  await tick();
  assert.deepEqual(saved,[[2,5,7]]);
});

test('a newer selection made during an in-flight save waits for it and is saved next',async()=>{
  const clock=fakeTimers(),pending=[],saved=[];
  const saver=createHiddenGamesSaver({save:ids=>{saved.push(ids);const d=deferred();pending.push(d);return d.promise;},timers:clock.timers});
  saver.change([1]);clock.fire();
  await tick();
  assert.deepEqual(saved,[[1]]);
  saver.change([1,2]);clock.fire();
  await tick();
  assert.deepEqual(saved,[[1]],'second save must wait for the first to settle');
  pending[0].resolve();await tick();
  assert.equal(saved.length,2);
  assert.deepEqual(saved[1],[1,2]);
  // A further edit made while [1,2] is in flight is queued after it.
  saver.change([3]);clock.fire();
  await tick();
  assert.equal(saved.length,2,'queued edit must not overlap the in-flight save');
  pending[1].resolve();await tick();
  assert.deepEqual(saved,[[1],[1,2],[3]]);
  pending[2].resolve();await tick();
});

test('flush saves a pending selection immediately and reports success once',async()=>{
  const clock=fakeTimers(),saved=[],done=[];
  const saver=createHiddenGamesSaver({save:async ids=>{saved.push(ids);},onSaved:ids=>done.push(ids),timers:clock.timers});
  saver.change([4]);
  await saver.flush();
  assert.deepEqual(saved,[[4]]);
  assert.deepEqual(done,[[4]]);
  assert.equal(clock.pending.size,0);
  clock.fire();await tick();
  assert.deepEqual(saved,[[4]],'cleared timer must not save twice');
  await saver.flush();
  assert.deepEqual(saved,[[4]]);
});

test('disposed saver ignores late responses and pending edits',async()=>{
  const clock=fakeTimers(),d=deferred(),saved=[],done=[],errors=[];
  const saver=createHiddenGamesSaver({save:ids=>{saved.push(ids);return d.promise;},onSaved:ids=>done.push(ids),onError:e=>errors.push(e),timers:clock.timers});
  saver.change([9]);clock.fire();
  saver.change([9,10]);saver.dispose();
  d.resolve();await tick();
  clock.fire();await tick();
  assert.deepEqual(saved,[[9]]);
  assert.deepEqual(done,[]);
  assert.deepEqual(errors,[]);
});

test('a failed save reports the error with its selection and the next edit still saves',async()=>{
  const clock=fakeTimers(),saved=[],failures=[];
  let fail=true;
  const saver=createHiddenGamesSaver({save:async ids=>{saved.push(ids);if(fail)throw new Error('FRIENDS_NETWORK: offline');},onError:(error,ids)=>failures.push([String(error),ids]),timers:clock.timers});
  saver.change([1]);clock.fire();await tick();
  assert.equal(failures.length,1);
  assert.deepEqual(failures[0][1],[1]);
  assert.match(failures[0][0],/FRIENDS_NETWORK/);
  fail=false;
  saver.change([1,3]);clock.fire();await tick();
  assert.deepEqual(saved,[[1],[1,3]]);
  assert.equal(failures.length,1);
});

test('live elapsed clock runs at 30 seconds, not once a second',()=>{
  assert.equal(LIVE_ELAPSED_INTERVAL_MS,30_000);
  assert.ok(LIVE_ELAPSED_INTERVAL_MS>=30_000&&LIVE_ELAPSED_INTERVAL_MS<=60_000);
});
