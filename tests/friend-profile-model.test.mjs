import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as model from '../src/features/friends/model.ts';

const profile={id:'friend-a',username:'alice',nickname:'Alice',avatar:0,friendCode:'CODE',online:false,game:null};
const first={profile,serverNow:1000,libraryShared:true,syncedAt:990,total:1,games:[{key:'one',title:'星空',rating:0,playTimeSeconds:3600}],pageSize:24,stats:{total:1,completed:0,playTimeSeconds:3600}};
const input={target:'friend-a',query:'',status:null,offset:0};
test('own profile uses private local play state while friends retain the public projection',()=>{
  const local={title:'本机作品',vndbId:null,bangumiId:null,startedAt:900};
  const publicGame={...local,title:'已停止的公开状态'};
  assert.deepEqual(model.profilePlaying({...first,self:true,selfGame:local}),local);
  assert.equal(model.profilePlaying({...first,self:true,selfGame:null,profile:{...profile,online:true,game:publicGame}}),null);
  assert.equal(model.profilePlaying({...first,self:false,selfGame:local}),null);
  assert.deepEqual(model.profilePlaying({...first,self:false,profile:{...profile,online:true,game:publicGame}}),publicGame);
  assert.deepEqual(model.profilePlaying({...first,self:true,profile:{...profile,online:true,game:publicGame}}),publicGame);
});
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};

test('history covers include later library pages without inheriting search or status filters',async()=>{
  const cover='data:image/jpeg;base64,/9j/2Q==';
  const calls=[];
  const games=await model.loadHistoryLibrary('friend-a',async input=>{
    calls.push(input);
    return {...first,self:false,viewerLibraryShared:true,total:2,pageSize:1,games:[input.offset===0
      ?{key:'other',title:'星空',vndbId:'v2',bangumiId:null,coverUrl:null}
      :{key:'later',title:'已改名',vndbId:'v1',bangumiId:null,coverUrl:cover}]};
  });
  assert.deepEqual(calls,[{...input,offset:0},{...input,offset:1}]);
  assert.equal(model.historyCoverSource({title:'星空',vndbId:'v1',bangumiId:null,sessions:[]},games),cover);
  assert.equal(model.historyCoverSource({title:'星空',vndbId:'v3',bangumiId:null,sessions:[]},games),null);
});

test('revoking library access during history cover pagination discards earlier covers',async()=>{
  const games=await model.loadHistoryLibrary('friend-a',async ({offset})=>({...first,
    self:false,viewerLibraryShared:offset===0,total:2,pageSize:1,games:[{key:String(offset)}],
  }));
  assert.deepEqual(games,[]);
});

test('leaving a profile while its cover request is pending prevents further pages and stale covers',async()=>{
  const pending=deferred();let active=true,calls=0;
  const request=model.loadHistoryLibrary('friend-a',()=>{calls++;return pending.promise;},()=>active);
  active=false;pending.resolve({...first,self:true,total:100,pageSize:1});
  assert.deepEqual(await request,[]);assert.equal(calls,1);
});

test('overlap collects comparable works from every authorized friend-library page',async()=>{
  const pages=[['a','b'],['c','d'],['e']];
  const requests=[];
  const games=await model.loadOverlapLibrary('friend-a',async request=>{
    requests.push(request);
    return {...first,self:false,viewerLibraryShared:true,total:5,pageSize:2,
      games:pages[request.offset/2].map(key=>({key,title:key,vndbId:`v${key}`,bangumiId:null})),
    };
  });
  assert.deepEqual(requests,[input,{...input,offset:2},{...input,offset:4}]);
  assert.deepEqual(games.map(({title,vndbId})=>[title,vndbId]),[['a','va'],['b','vb'],['c','vc'],['d','vd'],['e','ve']]);
});

test('overlap discards matches if sharing is revoked on a later page',async()=>{
  const matches=await model.loadOverlapLibrary('friend-a',async ({offset})=>({...first,
    self:false,viewerLibraryShared:offset===0,total:2,pageSize:1,games:[{key:String(offset)}],
  }));
  assert.equal(matches,null);
});

test('overlap declines own profiles even if a public library is returned',async()=>{
  const matches=await model.loadOverlapLibrary('friend-a',async()=>({...first,self:true,viewerLibraryShared:true}));
  assert.equal(matches,null);
});

test('overlap avoids reporting a total if the library is synced during pagination',async()=>{
  await assert.rejects(model.loadOverlapLibrary('friend-a',async ({offset})=>({...first,
    self:false,viewerLibraryShared:true,total:2,pageSize:1,syncedAt:first.syncedAt+offset,games:[{key:String(offset)}],
  })),/changed/i);
});

test('overlap rejects incomplete scans even if the last sync timestamp did not change',async()=>{
  for(const changed of [
    {total:1,games:[]},
    {total:2,games:[{key:'first'}]},
  ]){
    await assert.rejects(model.loadOverlapLibrary('friend-a',async ({offset})=>({
      ...first,self:false,viewerLibraryShared:true,total:2,pageSize:1,games:[{key:'first'}],
      ...(offset===0?{}:changed),
    })),/changed/i);
  }
});

test('sharing the library requires a separate explicit boolean opt-in',()=>{
  assert.equal(model.normalizePrivacy({shareGame:true}).shareLibrary,false);
  assert.equal(model.normalizePrivacy({shareLibrary:'true'}).shareLibrary,false);
  assert.equal(model.normalizePrivacy({shareLibrary:true}).shareLibrary,true);
  assert.equal(model.normalizePrivacy({shareHistory:'true'}).shareHistory,false);
  assert.equal(model.normalizePrivacy({shareHistory:true}).shareHistory,true);
});
test('consecutive history sessions with the same title collapse into one timeline card',()=>{
  const sessions=[
    {key:'a',title:'星空',vndbId:'v1',bangumiId:null,startedAt:'2026-11-01T10:00:00Z',endedAt:'2026-11-01T11:00:00Z',durationSeconds:3600},
    {key:'b',title:'星空',vndbId:'v1',bangumiId:null,startedAt:'2026-11-02T10:00:00Z',endedAt:null,durationSeconds:600},
    {key:'c',title:'月光',vndbId:null,bangumiId:'b1',startedAt:'2026-11-03T10:00:00Z',endedAt:'2026-11-03T11:00:00Z',durationSeconds:3600},
    {key:'d',title:'星空',vndbId:'v1',bangumiId:null,startedAt:'2026-11-04T10:00:00Z',endedAt:'2026-11-04T11:00:00Z',durationSeconds:1800},
  ];
  const groups=model.groupHistory(sessions);
  assert.deepEqual(groups.map(group=>[group.title,group.sessions.length]),[['星空',2],['月光',1],['星空',1]]);
  assert.equal(groups[0].vndbId,'v1');
  assert.deepEqual(model.groupHistory([]),[]);
});

test('profile request completed after account/route reset cannot repopulate private data',async()=>{
  const pending=deferred(),changes=[];
  const controller=model.createProfileController({load:()=>pending.promise,onChange:v=>changes.push(v),onError:()=>{},now:()=>10000});
  const request=controller.refresh(input);controller.reset();pending.resolve(first);await request;
  assert.equal(changes.at(-1),null);
  assert.equal(changes.some(v=>v?.games?.length),false);
});

test('older search response cannot overwrite a newer profile page',async()=>{
  const earlier=deferred(),later=deferred(),changes=[];
  const controller=model.createProfileController({load:filter=>filter.query==='星'?earlier.promise:later.promise,onChange:v=>changes.push(v),onError:()=>{},now:()=>10000});
  const a=controller.refresh({...input,query:'星'});
  const b=controller.refresh({...input,query:'月'});
  later.resolve({...first,games:[{key:'two',title:'月光',rating:null,playTimeSeconds:0}]});await b;
  earlier.resolve(first);await a;
  assert.equal(changes.at(-1).games[0].title,'月光');
});

test('revocation and network failure both remove the last successfully read library',async()=>{
  for(const message of ['FRIENDS_UNAVAILABLE','FRIENDS_NETWORK: offline']){
    let failure=false;const changes=[],errors=[];
    const controller=model.createProfileController({load:async()=>{if(failure)throw Error(message);return first;},onChange:v=>changes.push(v),onError:e=>errors.push(e),now:()=>10000});
    await controller.refresh(input);assert.equal(changes.at(-1).games[0].rating,0);
    failure=true;await controller.refresh(input);
    assert.equal(changes.at(-1),null);assert.equal(errors.length,1);
  }
});

test('changing profile filters clears the previous page before the new request completes',async()=>{
  const pending=deferred();let calls=0;const changes=[];
  const controller=model.createProfileController({load:()=>++calls===1?Promise.resolve(first):pending.promise,onChange:v=>changes.push(v),onError:()=>{},now:()=>10000});
  await controller.refresh(input);const request=controller.refresh({...input,offset:24});
  assert.equal(changes.at(-1),null);
  pending.resolve({...first,total:25,games:[]});await request;
  assert.deepEqual(changes.at(-1).games,[]);
});

test('friend library cover accepts only bounded JPEG thumbnails, never local paths or remote URLs',()=>{
  assert.equal(model.libraryCoverSource('data:image/jpeg;base64,/9j/2Q=='),'data:image/jpeg;base64,/9j/2Q==');
  for(const value of ['C:\\private\\cover.png','https://example.com/track.jpg','data:image/svg+xml;base64,abc','data:image/jpeg;base64,%%%',`data:image/jpeg;base64,${'a'.repeat(12288)}`,null])assert.equal(model.libraryCoverSource(value),null);
});
