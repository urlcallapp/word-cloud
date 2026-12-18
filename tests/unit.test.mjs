import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './mock.mjs';
import { bridgeOrigin, connect, scriptEndpoint } from '../transport.js';
import { qrImage } from '../qr.js';
const room = 'c'.repeat(24), join='d'.repeat(24), key='a'.repeat(48), voter='e'.repeat(24), prompt='מה נותן לכם אנרגיה?', password='example pass';
const args={room, join, key, password, prompt};
const code=(env,op,input)=>env.call(op,input).code;
const hexId=n=>n.toString(16).padStart(24,'0');
const vote=(env,word,id=voter,target=join)=>env.call('vote',{room:target,voter:id,word});

const host = env => env.call('manageUnlock',{key}).manager;

test('requires host key, uses distinct IDs and idempotent creation, stores no plaintext credential', () => {
  const env=setup();
  assert.equal(code(env,'create',{...args,key:'d'.repeat(48)}),'HOST');
  assert.equal(code(env,'create',{...args,join:room}),'INVALID');
  assert.equal(code(env,'create',{...args,prompt:'\u202Efoo'}),'PROMPT');
  assert.equal(code(env,'create',{...args,password:'12'}),'PASSWORD_FORMAT');
  const created=env.call('create',args);
  assert.match(created.grant,/^[a-f0-9]{64}$/);
  assert.equal(created.words,undefined);
  assert.equal(env.writes(),1);
  assert.equal(env.flushes(),1);
  assert.equal(env.call('create',args).grant,created.grant);
  assert.equal(code(env,'create',{...args,password:'another pass'}),'INVALID');
  assert.equal(env.writes(),1);
  for(const secret of [created.grant,password,key]) assert.ok(!JSON.stringify(env.rows).includes(secret));
});
test('entry can submit but cannot obtain display ID, counts or words; display enforces password', () => {
  const env=setup(); const {grant}=env.call('create',args);
  assert.deepEqual(env.call('join',{room:join}),{ok:true,prompt,wordLimit:3,closed:false,full:false});
  assert.equal(code(env,'join',{room}),'ROOM');
  assert.equal(code(env,'read',{room}),'AUTH');
  assert.equal(code(env,'read',{room:join,grant}),'ROOM');
  assert.equal(code(env,'read',{room,grant:'f'.repeat(64)}),'AUTH');
  assert.equal(code(env,'unlock',{room:join,password}),'ROOM');
  assert.equal(code(env,'unlock',{room,password:'wrong pass'}),'AUTH');
  assert.equal(env.call('unlock',{room,password}).grant,grant);
  assert.equal(env.call('read',{room,grant}).ok,true);
});
test('five failed password attempts trigger a per-session minute limit', () => {
  const env=setup(); env.call('create',args);
  for(let i=0;i<5;i++) assert.equal(code(env,'unlock',{room,password:'bad pass'}),'AUTH');
  assert.equal(code(env,'unlock',{room,password}),'AUTH_RATE');
  env.fastForward(60000);
  assert.equal(env.call('unlock',{room,password}).ok,true);
});
test('single anonymous submission + idempotent retry, aggregates Hebrew and English', () => {
  const env=setup(); const {grant}=env.call('create',args);
  assert.equal(vote(env,'  קפה קר  ').ok,true);
  assert.equal(vote(env,'  קפה קר  ').ok,true);
  assert.equal(vote(env,'tea').code,'ALREADY');
  for(const [i,word] of ['Coffee','COFFEE','קפה קר','ספורט'].entries()) assert.equal(vote(env,word,hexId(i)).ok,true);
  const data=env.call('read',{room,grant});
  assert.equal(data.total,5);
  assert.deepEqual(Object.fromEntries(data.words.map(x=>[x.word,x.count])),{'קפה קר':2,coffee:2,'ספורט':1});
  assert.ok(!JSON.stringify(env.rows).includes(voter));
});
test('moderation needs an authorized display, removes matching votes and blocks recurrence in that session', () => {
  const env=setup(); const {grant}=env.call('create',args);
  vote(env,'coffee'); vote(env,'Coffee',hexId(1)); vote(env,'מוזיקה',hexId(2));
  assert.equal(code(env,'remove',{room,word:'coffee'}),'MANAGER_AUTH');
  assert.equal(code(env,'remove',{room:join,word:'coffee',grant,manager:host(env)}),'ROOM');
  assert.equal(code(env,'remove',{room,word:'coffee',grant:'f'.repeat(64),manager:host(env)}),'AUTH');
  const response=env.call('remove',{room,word:'COFFEE',grant,manager:host(env)});
  assert.equal(response.total,1); assert.deepEqual(response.words,[{word:'מוזיקה',count:1}]);
  assert.ok(!JSON.stringify(env.rows).includes('coffee'));
  assert.equal(vote(env,'coffee',hexId(3)).code,'REMOVED');
  assert.equal(vote(env,'Tea').code,'ALREADY');
  assert.equal(env.call('remove',{room,word:'coffee',grant,manager:host(env)}).total,1);
});
test('starts fully isolated rounds with separate entry, credentials and cloud', () => {
  const env=setup(); const {grant}=env.call('create',args);
  const next={...args,room:hexId(2),join:hexId(12),password:'another pass',prompt:'Another session?'};
  const grant2=env.call('create',next).grant;
  assert.notEqual(grant,grant2);
  assert.equal(code(env,'create',{...next,room:hexId(3)}),'INVALID');
  assert.equal(code(env,'read',{room:next.room,grant}),'AUTH');
  assert.equal(code(env,'unlock',{room:next.room,password}),'AUTH');
  vote(env,'coffee'); env.call('remove',{room,grant,word:'coffee',manager:host(env)});
  assert.equal(env.call('join',{room:next.join}).prompt,'Another session?');
  assert.equal(vote(env,'coffee',voter,next.join).ok,true);
  assert.deepEqual(env.call('read',{room:next.room,grant:grant2}).words,[{word:'coffee',count:1}]);
  assert.deepEqual(env.call('read',{room,grant}).words,[]);
});
test('restricts word characters, uses formula-free storage, ignores unknown operations', () => {
  const env=setup(); env.call('create',{...args,prompt:'=example'});
  for(const word of ['=SUM(1,2)','<x>','one\ntwo','foo\tbar','🙂','-first','a'.repeat(29),'https://example.com','abc\u202e','a\u200b']) assert.equal(vote(env,word).code,'WORD',word);
  for(const op of ['rooms_','write_','toString','debug']) assert.equal(code(env,op,{room}),'INVALID');
  assert.equal(code(env,'join',{room:[room]}),'INVALID');
  assert.equal(code(env,'vote',null),'INVALID');
  assert.equal(env.writes(),1);
  assert.ok(env.rows[1][0].startsWith('r_'));
  assert.ok(env.rows[1][1].startsWith('{'));
});
test('close needs display grant, is idempotent, and stops submissions', () => {
  const env=setup(); const {grant}=env.call('create',args);
  vote(env,'מוזיקה');
  assert.equal(code(env,'close',{room,grant:'c'.repeat(64),manager:host(env)}),'AUTH');
  assert.equal(env.call('close',{room,grant,manager:host(env)}).closed,true);
  assert.equal(env.call('close',{room,grant,manager:host(env)}).ok,true);
  assert.equal(env.call('read',{room,grant}).words[0].word,'מוזיקה');
  assert.equal(vote(env,'other',hexId(1)).code,'CLOSED');
  assert.equal(env.writes(),3);
});
test('caps 200 submissions, 16 sessions, and lets expired slots be reused', () => {
  const env=setup();
  for(let i=0;i<16;i++) assert.equal(env.call('create',{...args,room:hexId(i),join:hexId(i+100)}).ok,true);
  assert.equal(code(env,'create',args),'ROOM_LIMIT');
  for(let i=0;i<200;i++) assert.equal(vote(env,`word ${i}`,hexId(i),hexId(100)).ok,true);
  const access=env.call('unlock',{room:hexId(0),password}).grant;
  assert.equal(env.call('read',{room:hexId(0),grant:access}).full,true);
  assert.equal(vote(env,'extra',hexId(200),hexId(100)).code,'FULL');
  for(let i=0;i<200;i++) assert.equal(env.call('remove',{room:hexId(0),grant:access,word:`word ${i}`,manager:host(env)}).ok,true);
  assert.ok(env.rows[1][1].length < 50000);
  env.fastForward(24*3600000);
  assert.equal(code(env,'join',{room:hexId(100)}),'ROOM');
  assert.equal(env.call('create',args).ok,true);
});
test('reports setup/busy without writes and allows only expected framing/deployment URLs', () => {
  const env=setup(); env.setLock(false);
  assert.equal(code(env,'create',args),'BUSY'); assert.equal(env.writes(),0);
  assert.equal(code(setup({APP_SPREADSHEET_ID:''}),'join',{room}),'SETUP');
  const nonce='0'.repeat(32);
  assert.equal(env.context.doGet({parameter:{nonce:'fake'}}),'Word Cloud bridge');
  assert.equal(env.context.doGet({parameter:{nonce}}).origin,'https://owner.github.io');
  assert.equal(env.context.doGet({parameter:{nonce}}).mode,'ALLOWALL');
  assert.equal(setup({PAGES_ORIGIN:'https://owner.github.io.bad.example'}).context.doGet({parameter:{nonce}}),'Word Cloud bridge');
  assert.equal(scriptEndpoint('https://script.google.com/macros/s/EXAMPLE_ABC-def/exec').origin,'https://script.google.com');
  for(const url of ['https://script.google.com/macros/s/EXAMPLE/dev','https://script.google.com.example/macros/s/abc/exec','https://script.google.com/macros/s/id/exec?a=b','https://x@script.google.com/macros/s/id/exec']) assert.throws(() => scriptEndpoint(url));
  for(const origin of ['https://script.google.com','https://script.googleusercontent.com','https://example-script.googleusercontent.com']) assert.ok(bridgeOrigin(origin));
  for(const origin of ['null','http://script.google.com','https://not-script.googleusercontent.com.evil','https://script.google.com/path','https://script.google.com:81']) assert.ok(!bridgeOrigin(origin));
});
test('isolated entry URLs encode to distinct offline QR images', () => {
  const first=qrImage('https://owner.github.io/word-cloud/entry.html?session='+join);
  const second=qrImage('https://owner.github.io/word-cloud/entry.html?session='+room);
  assert.match(first,/^data:image\/gif;base64,[a-zA-Z0-9+/=]+$/); assert.notEqual(first,second);
});

test('only an authorized host creates the private app-owned Sheet, once', () => {
  const env=setup({APP_SPREADSHEET_ID:'',SPREADSHEET_ID:'oldPrivateWorkbook'});
  assert.equal(code(env,'join',{room:join}),'SETUP');
  assert.equal(code(env,'create',{...args,key:'z'.repeat(48)}),'HOST');
  assert.equal(env.writes(),0);
  assert.equal(env.call('create',args).ok,true);
  assert.equal(env.props.APP_SPREADSHEET_ID,'testSheetIdentifier');
  assert.equal(env.props.SPREADSHEET_ID,undefined);
  assert.deepEqual(env.rows[0],['Room ID','Room data']);
  assert.equal(env.writes(),2);
  assert.equal(env.call('create',args).ok,true);
  assert.equal(env.writes(),2);
});


test('correlates the real Google response after a WebKit WindowProxy identity change', async () => {
  const origin = 'https://test-script.googleusercontent.com';
  let receive, frame, outgoing;
  globalThis.window = {addEventListener: (_, fn) => receive = fn, removeEventListener() {}};
  globalThis.document = {createElement: () => ({remove() {}}), body: {append: node => frame = node}};
  try {
    const api = connect('https://script.google.com/macros/s/TEST/exec');
    const nonce = new URL(frame.src).searchParams.get('nonce');
    const ask = {postMessage: (data, o) => { assert.equal(o, origin); outgoing = data; }};
    receive({source:ask, origin, data:{type:'cloud:ready',nonce}});
    const result = api.request('join',{room:join});
    await Promise.resolve();
    assert.equal(outgoing.op,'join');
    const valid = {type:'cloud:response',nonce,id:outgoing.id,result:{ok:true,prompt:'Ready'}};
    const changedProxy = {};
    assert.notEqual(changedProxy, ask);
    for(const attempt of [
      {source:changedProxy,origin:'https://attacker.example',data:valid},
      {source:changedProxy,origin,data:{...valid,nonce:'wrong'}},
      {source:changedProxy,origin,data:{...valid,id:'unknown'}},
      {source:null,origin,data:valid}
    ]) receive({...attempt,data:{...attempt.data,result:{ok:false}}});
    receive({source:changedProxy,origin,data:valid});
    assert.deepEqual(await result,{ok:true,prompt:'Ready'});
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
});

test('permits three sequential words per tab per session and counts each separately', () => {
  const env=setup(); const {grant}=env.call('create',args);
  const submit=(slot,word)=>env.call('vote',{room:join,voter,word,slot});
  assert.equal(env.call('join',{room:join,voter}).used,0);
  assert.equal(submit(2,'coffee').code,'SLOT');
  assert.equal(submit(1,'מוזיקה').used,1);
  assert.equal(submit(1,'מוזיקה').used,1); // Same-slot retry is idempotent.
  assert.equal(submit(1,'tea').code,'ALREADY');
  assert.equal(submit(2,'coffee').used,2);
  assert.equal(submit(3,'Coffee').used,3);
  assert.equal(submit(4,'extra').code,'PARTICIPANT_LIMIT');
  assert.equal(env.call('join',{room:join,voter}).used,3);
  assert.equal(env.call('join',{room:join,voter:hexId(99)}).used,0);
  assert.deepEqual(env.call('read',{room,grant}).words,[{word:'coffee',count:2},{word:'מוזיקה',count:1}]);
  assert.equal(env.writes(),4);
});

test('pre-update responses occupy slot one and moderated words still use an allowance', () => {
  const env=setup(); const {grant}=env.call('create',args);
  assert.equal(vote(env,'old word').used,1); // A cached client doesn't include a slot number.
  env.call('remove',{room,word:'old word',grant,manager:host(env)});
  assert.equal(env.call('join',{room:join,voter}).used,1);
  assert.equal(env.call('vote',{room:join,slot:2,voter,word:'new words'}).used,2);
  assert.equal(env.call('vote',{room:join,slot:3,voter,word:'a'.repeat(29)}).code,'WORD');
  assert.equal(env.call('vote',{room:join,slot:3,voter,word:'a'.repeat(28)}).used,3);
  assert.equal(env.call('vote',{room:join,slot:4,voter,word:'extra'}).code,'PARTICIPANT_LIMIT');
});

test('only the host key lists all unexpired session links; it returns no audience IDs or grants', () => {
  const env=setup(); assert.equal(env.call('sessions',{manager:host(env)}).sessions.length,0);
  assert.equal(env.call('sessions',{}).code,'MANAGER_AUTH');
  assert.equal(env.call('manageUnlock',{key:'f'.repeat(48)}).code,'HOST');
  const {grant}=env.call('create',args);
  const next={...args,room:hexId(10),join:hexId(11),prompt:'Second device session'};
  env.call('create',next);
  env.call('close',{room,grant,manager:host(env)});
  const result=env.call('sessions',{manager:host(env)});
  assert.deepEqual(result.sessions.map(r=>[r.id,r.prompt,r.closed]),[[next.room,next.prompt,false],[room,prompt,true]]);
  assert.deepEqual(Object.keys(result.sessions[0]).sort(),['closed','expires','id','prompt']);
  env.fastForward(24*3600000);
  assert.deepEqual(env.call('sessions',{manager:host(env)}).sessions,[]);
});

test('CSV export preserves Hebrew counts and escapes commas, quotes and formulas', async () => {
  const {wordsCsv}=await import('../export.js');
  assert.equal(wordsCsv([{word:'קפה',count:2},{word:'a,b"c',count:3},{word:'=1+1',count:1}]),
    '\uFEFF"מילה","מספר הופעות"\r\n"קפה","2"\r\n"a,b""c","3"\r\n"\'=1+1","1"\r\n');
});


test('management key unlocks a short-lived grant; a display password alone cannot export or mutate', () => {
  const env=setup(); const created=env.call('create',args);
  const display=env.call('unlock',{room,password});
  assert.equal(display.manager,undefined);
  assert.equal(env.call('read',{room,grant:display.grant}).ok,true);
  for(const op of ['remove','close','export']) assert.equal(env.call(op,{room,grant:display.grant,word:'coffee'}).code,'MANAGER_AUTH');
  assert.equal(env.call('export',{room,manager:created.manager}).code,'AUTH');
  assert.equal(env.call('export',{room,grant:display.grant,manager:created.manager}).ok,true);
  assert.equal(env.call('manageCheck',{manager:created.manager.slice(0,-1)+'x'}).code,'MANAGER_AUTH');
  env.fastForward(3600000);
  assert.equal(env.call('manageCheck',{manager:created.manager}).code,'MANAGER_AUTH');
  assert.equal(env.call('read',{room,grant:display.grant}).ok,true);
});


test('host-only session deletion clears the row and all responses, invalidates both links and leaves neighbors alone', () => {
  const env = setup();
  const {grant} = env.call('create', args);
  const neighbor = {...args, room:hexId(33), join:hexId(34), prompt:'Neighbor'};
  const otherGrant = env.call('create', neighbor).grant;
  assert.equal(vote(env,'erasable').ok,true);
  assert.equal(vote(env,'untouched',voter,neighbor.join).ok,true);
  const stale = host(env);
  env.fastForward(3600001);
  for (const payload of [{room,grant},{room,manager:key},{room,manager:stale}]) {
    assert.equal(code(env,'deleteSession',payload),'MANAGER_AUTH');
  }
  assert.equal(env.call('read',{room,grant}).total,1);
  const manager = host(env);
  env.setLock(false);
  assert.equal(code(env,'deleteSession',{room,manager}),'BUSY');
  env.setLock(true);
  assert.deepEqual(env.call('deleteSession',{room,manager}),{ok:true});
  const clearedWriteCount = env.writes();
  assert.deepEqual(env.call('deleteSession',{room,manager}),{ok:true});
  assert.equal(env.writes(),clearedWriteCount);
  assert.deepEqual(env.rows[1],['','']);
  assert.equal(JSON.stringify(env.rows).includes('erasable'),false);
  assert.deepEqual(env.call('sessions',{manager}).sessions.map(x=>x.id),[neighbor.room]);
  for(const [op,payload] of [['read',{room,grant}],['unlock',{room,password}],['export',{room,grant,manager}],['join',{room:join}]]) {
    assert.equal(code(env,op,payload),'ROOM');
  }
  assert.equal(vote(env,'afterwards').code,'ROOM');
  assert.deepEqual(env.call('read',{room:neighbor.room,grant:otherGrant}).words,[{word:'untouched',count:1}]);
  assert.equal(env.call('create',{...args,room:hexId(35),join:hexId(36)}).ok,true);
  assert.equal(env.rows[1][0],'r_'+hexId(35));
});


test('display polls share the cache and observe writes and deletions without waiting for the cache TTL', () => {
  const env = setup();
  const {grant} = env.call('create', args);
  env.fastForward(31000);
  const before = env.reads();
  for (let i = 0; i < 20; i++) assert.equal(env.call('read',{room,grant}).total,0);
  assert.equal(env.reads(),before+1);
  assert.equal(code(env,'read',{room,grant:'f'.repeat(64)}),'AUTH');
  assert.equal(vote(env,'fresh').used,1);
  const updated = env.reads();
  assert.equal(env.call('read',{room,grant}).total,1);
  assert.equal(env.reads(),updated);
  assert.equal(env.call('deleteSession',{room,manager:host(env)}).ok,true);
  assert.equal(code(env,'read',{room,grant}),'ROOM');
});

test('the host can create and update a per-room word limit with legacy default 3', () => {
  const env = setup();
  for (const wordLimit of [0,201,1.5,'2',null]) assert.equal(code(env,'create',{...args,wordLimit}),'LIMIT');
  const {grant} = env.call('create', {...args,wordLimit:2});
  assert.equal(env.call('join',{room:join,voter}).wordLimit,2);
  const send = (slot,word) => env.call('vote',{room:join,voter,slot,word});
  assert.equal(send(1,'one').used,1);
  assert.equal(send(2,'two').used,2);
  assert.equal(send(3,'three').code,'PARTICIPANT_LIMIT');
  assert.equal(code(env,'setWordLimit',{room,grant,wordLimit:4}),'MANAGER_AUTH');
  const manager = host(env);
  assert.equal(code(env,'setWordLimit',{room,manager,wordLimit:4}),'AUTH');
  const edit = wordLimit => env.call('setWordLimit',{room,manager,grant,wordLimit});
  assert.equal(edit(1).total,2);
  assert.equal(env.call('read',{room,grant}).wordLimit,1);
  assert.equal(send(2,'two').ok,true); // Idempotent retry even when the old slot exceeds the current cap.
  assert.equal(send(3,'three').code,'PARTICIPANT_LIMIT');
  assert.equal(edit(4).wordLimit,4);
  assert.equal(send(3,'three').used,3);
  assert.equal(send(4,'four').used,4);
  assert.equal(send(5,'five').code,'PARTICIPANT_LIMIT');
  const legacyRoom=hexId(5), legacyJoin=hexId(6);
  env.call('create',{...args,room:legacyRoom,join:legacyJoin});
  const legacy=JSON.parse(env.rows[2][1]); delete legacy.wordLimit; env.rows[2][1]=JSON.stringify(legacy);
  assert.equal(env.call('join',{room:legacyJoin}).wordLimit,3);
});
