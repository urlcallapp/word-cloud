// Offline Microsoft Windows/Linux/macOS alternative: set CHROME to an installed Chromium executable.
// Every document and request is served by this harness, including both mock Google iframe levels.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {setup} from './mock.mjs';
const env = setup({APP_SPREADSHEET_ID:''});
const origin = env.props.PAGES_ORIGIN;
const app = `${origin}/word-cloud/`;
const endpoint = 'https://script.google.com/macros/s/OFFLINE_TEST/exec';
const bridge = 'https://local-test-script.googleusercontent.com';
const root = new URL('../', import.meta.url);
const html = await readFile(new URL('apps-script/Bridge.html',root),'utf8');
const files = {
  'index.html':'text/html','display.html':'text/html','entry.html':'text/html','qr.js':'text/javascript','vendor/qrcode.mjs':'text/javascript', 'app.js':'text/javascript','export.js':'text/javascript','transport.js':'text/javascript','cloud.js':'text/javascript',
  'style.css':'text/css','favicon.svg':'image/svg+xml','preview.png':'image/png'
};
const profile = await mkdtemp(join(tmpdir(),'word-cloud-chrome-'));
const child = spawn(process.env.CHROME || 'google-chrome', ['--headless=new', '--no-sandbox', '--no-first-run', '--disable-background-networking', '--disable-site-isolation-trials', '--disable-features=IsolateOrigins,site-per-process', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], {stdio:['ignore','ignore','pipe']});
const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
const ws = await new Promise((resolve,reject)=>{
  let output='';
  const timer=setTimeout(()=>reject(Error('Chrome did not start: '+output)),8000);
  child.on('error',reject);
  child.stderr.on('data', d=>{output+=d;const m=output.match(/DevTools listening on (ws:\/\/\S+)/);if(m){clearTimeout(timer);resolve(m[1]);}});
});
const tabList = new Set();
async function page(w,h,mobile=false) {
  const r = await fetch(`http://${new URL(ws).host}/json/new?about:blank`,{method:'PUT'});
  const socket = new WebSocket((await r.json()).webSocketDebuggerUrl); tabList.add(socket);
  let seq=0, acceptDialog=true;
  const waiting=new Map(), errors=[];
  await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
  const call=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++seq;waiting.set(id,{resolve,reject});socket.send(JSON.stringify({id,method,params}));
  });
  socket.addEventListener('message', async e=>{
    const m=JSON.parse(e.data);
    if(m.id){const cb=waiting.get(m.id);waiting.delete(m.id);if(m.error)cb?.reject(Error(m.error.message));else cb?.resolve(m.result);return;}
    if(m.method==='Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if(m.method==='Page.javascriptDialogOpening') await call('Page.handleJavaScriptDialog',{accept:acceptDialog});
    if(m.method==='Fetch.requestPaused') {
      const {requestId,request}=m.params;
      const url=new URL(request.url);
      let data='Not found', mime='text/plain', status=404;
      try {
        if(url.origin===origin && url.pathname.startsWith('/word-cloud/')){
          const path=url.pathname.slice('/word-cloud/'.length)||'index.html';
          if(path==='config.js'){data=`export const SCRIPT_URL=${JSON.stringify(endpoint)};`;mime='text/javascript';status=200;}
          else if(Object.hasOwn(files,path)){mime=files[path];data=await readFile(new URL(path,root));status=200;}
        } else if(url.origin+url.pathname===endpoint) {
          assert.match(url.searchParams.get('nonce'),/^[a-f0-9]{32}$/);
          data=`<!doctype html><iframe src="${bridge}/inner?${url.searchParams}"></iframe>`;mime='text/html';status=200;
        } else if (url.origin===bridge && url.pathname==='/inner') {
          const nonce=url.searchParams.get('nonce');
          assert.match(nonce,/^[a-f0-9]{32}$/);
          const stub=`<script>const google={script:{run:{withSuccessHandler(ok){return {withFailureHandler(fail){return {cloudRequest(op,args){fetch('/rpc',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op,args})}).then(r=>r.json()).then(ok,fail)}}}}}}}};</script>`;
          data=html.replace('<?= origin ?>',origin).replace('<?= nonce ?>',nonce).replace('<script>',stub+'<script>');mime='text/html';status=200;
        } else if (url.origin===bridge && url.pathname==='/rpc' && request.method==='POST') {
          const {op,args}=JSON.parse(request.postData);
          data=JSON.stringify(env.call(op,args));mime='application/json';status=200;
        }
      } catch(err) { errors.push(err.message); }
      await call('Fetch.fulfillRequest',{requestId,responseCode:status,responseHeaders:[{name:'Content-Type',value:`${mime}${mime.startsWith('image/')?'':'; charset=utf-8'}`}],body:Buffer.from(data).toString('base64')});
    }
  });
  await call('Page.enable'); await call('Runtime.enable'); await call('Fetch.enable',{patterns:[{urlPattern:'*'}]});
  await call('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1,mobile});
  return {call,errors,setDialog(value){acceptDialog=value;}};
}
async function value(tab,exp){
  const r=await tab.call('Runtime.evaluate',{expression:exp,returnByValue:true,awaitPromise:true});
  if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
async function until(tab,exp){
  for(let i=0;i<220;i++){const v=await value(tab,exp);if(v)return v; if(tab.errors.length)throw Error(tab.errors.join('\n')); await pause(100);}
  throw Error('Timed out: '+exp+'; Status: '+await value(tab,'document.body.innerText'));
}
async function capture(tab,name){
  if(!process.env.SHOTS)return;
  await pause(350);
  const {data}=await tab.call('Page.captureScreenshot',{format:'png'});
  await writeFile(join(process.env.SHOTS,name),Buffer.from(data,'base64'));
}
async function checkQr(tab, expected){
  const actual=await value(tab,"document.querySelector('#entry-direct').href");
  const img=await value(tab,"document.querySelector('#qr-image').src");
  assert.equal(actual,expected); assert.match(img,/^data:image\/gif;base64,/);
  // Optional independent decode from the rendered viewport, not just the generated string.
  if(process.env.QR_DECODE_MODULES){
    const require=createRequire(join(process.env.QR_DECODE_MODULES,'package.json'));
    const decode=require('jsqr'), {PNG}=require('pngjs');
    const result=await tab.call('Page.captureScreenshot',{format:'png'});
    const png=PNG.sync.read(Buffer.from(result.data,'base64'));
    const qr=decode(Uint8ClampedArray.from(png.data),png.width,png.height);
    assert.equal(qr?.data,expected);
  }
  return img;
}
const pass='round pass 7', pass2='round pass 8', question='מה נותן לכם אנרגיה?', question2='מה משמח אתכם?';
async function createRoom(tab,prompt,password,wordLimit=3){
  await tab.call('Page.navigate',{url:app});
  await until(tab,"document.querySelector('#home:not([hidden])') !== null");
  await value(tab,`document.querySelector('#prompt').value=${JSON.stringify(prompt)};document.querySelector('#display-new').value=${JSON.stringify(password)};document.querySelector('#key').value=${JSON.stringify(env.props.HOST_KEY)};document.querySelector('#limit-new').value=${JSON.stringify(wordLimit)};document.querySelector('#create').requestSubmit()`);
  const room=await until(tab,"location.pathname.endsWith('/display.html') && location.hash.slice(1)");
  const entry=await until(tab,"document.querySelector('#stage:not([hidden])') && !document.querySelector('#qr-image').hidden && document.querySelector('#entry-direct').href");
  return {room,entry};
}
function fill(form, field, input){return `document.querySelector(${JSON.stringify(field)}).value=${JSON.stringify(input)};document.querySelector(${JSON.stringify(form)}).requestSubmit()`;}
try {
  const stage=await page(1280,820);
  const first=await createRoom(stage,question,pass);
  assert.match(first.entry,/\/entry\.html\?session=[a-f0-9]{24}$/);
  assert.notEqual(first.room,new URL(first.entry).searchParams.get('session'));
  const firstQr=await checkQr(stage,first.entry);
  const second=await createRoom(stage,question2,pass2);
  assert.notEqual(second.room,first.room); assert.notEqual(second.entry,first.entry);
  assert.notEqual(await checkQr(stage,second.entry),firstQr);
  await stage.call('Page.addScriptToEvaluateOnNewDocument',{source:`window.gateEverVisible=false; new MutationObserver(()=>{const e=document.querySelector('#gate'); if(e && !e.hidden) window.gateEverVisible=true;}).observe(document,{subtree:true,attributes:true,childList:true});`});
  await stage.call('Page.navigate',{url:app});
  await until(stage,"document.querySelectorAll('#recent-list a').length === 2");
  assert.equal(await value(stage,"document.querySelector('#recent-list').textContent.includes('מה משמח אתכם?')"),true);
  await value(stage,"Array.from(document.querySelectorAll('#recent-list a'))[1].click()");
  await until(stage,`document.querySelector('#stage:not([hidden])') && document.querySelector('#question-stage').textContent===${JSON.stringify(question)}`);
  assert.equal(await value(stage,'window.gateEverVisible'),false);
  const manager=await page(1100,900);
  await manager.call('Page.addScriptToEvaluateOnNewDocument',{source:`if(location.origin===${JSON.stringify(origin)}) localStorage.removeItem('word-cloud:rounds');`});
  await manager.call('Page.navigate',{url:`${app}?manage=1`});
  await until(manager,"document.querySelector('#manage-sessions').open && document.querySelector('#recent').hidden");
  await value(manager,fill('#list-sessions','#list-key','f'.repeat(48)));
  await until(manager,"document.querySelector('#status').textContent === 'מפתח המנחה לא מתאים.'");
  assert.equal(await value(manager,"document.querySelector('#all-sessions-list').children.length"),0);
  await value(manager,fill('#list-sessions','#list-key',env.props.HOST_KEY));
  await until(manager,"!document.querySelector('#all-sessions-list').hidden && document.querySelector('#all-sessions-list').children.length===2");
  assert.equal(await value(manager,"document.querySelector('#list-key').value"),'');
  await capture(manager,'word-cloud-all-sessions.png');
  await value(manager,`[...document.querySelectorAll('#all-sessions-list a')].find(e=>e.hash==='#'+${JSON.stringify(first.room)}).click()`);
  await until(manager,"document.querySelector('#gate:not([hidden])') !== null");
  const viewer=await page(1100,820);
  await viewer.call('Page.navigate',{url:`${app}display.html#${first.room}`});
  await until(viewer,"document.querySelector('#gate:not([hidden])') !== null");
  assert.equal(await value(viewer,"document.querySelector('#stage').hidden && !document.querySelector('#qr-image').src"),true);
  await capture(viewer,'word-cloud-v2-gate.png');
  await value(viewer,fill('#unlock','#password','bad password'));
  await until(viewer,"document.querySelector('#status').textContent === 'סיסמת התצוגה לא מתאימה.'");
  await value(viewer,`window.loadGateFlash=false; new MutationObserver(()=>{if(!document.querySelector('#display-loading').hidden && !document.querySelector('#gate').hidden) window.loadGateFlash=true;}).observe(document.querySelector('main'),{subtree:true,attributes:true});`);
  await value(viewer,fill('#unlock','#password',pass));
  await until(viewer,"document.querySelector('#stage:not([hidden])') !== null");
  assert.equal(await value(viewer,'window.loadGateFlash'),false);
  await value(viewer,"document.querySelector('#open-management').click()");
  await until(viewer,"document.querySelector('#management').open && !document.querySelector('#management-gate').hidden && document.querySelector('#management-controls').hidden");
  await capture(viewer,'word-cloud-management-auth.png');
  await value(viewer,fill('#management-gate','#management-key','f'.repeat(48)));
  await until(viewer,"document.querySelector('#management-status').textContent === 'מפתח המנחה לא מתאים.'");
  await value(viewer,fill('#management-gate','#management-key',env.props.HOST_KEY));
  await until(viewer,"!document.querySelector('#management-controls').hidden");
  await value(viewer,"document.querySelector('#logout-management').click()");
  await until(viewer,"!document.querySelector('#management-gate').hidden && document.querySelector('#management-controls').hidden");
  await value(viewer,"document.querySelector('#close-management').click()");
  const audience=await page(390,844,true);
  await audience.call('Page.navigate',{url:first.entry});
  await until(audience,"document.querySelector('#vote:not([hidden])') !== null");
  await capture(audience,'word-cloud-v2-audience.png');
  await value(audience,fill('#vote','#word','קפה קר'));
  await until(audience,"document.querySelector('#thanks:not([hidden])') !== null && document.querySelector('#word-label').textContent==='המילה השנייה שלכם'");
  await audience.call('Page.reload');
  await until(audience,"document.querySelector('#vote:not([hidden])') && document.querySelector('#word-label').textContent==='המילה השנייה שלכם'");
  await capture(audience,'word-cloud-three-second.png');
  await value(audience,fill('#vote','#word','קפה קר'));
  await until(audience,"document.querySelector('#word-label').textContent==='המילה השלישית שלכם'");
  await value(audience,fill('#vote','#word','music'));
  await until(audience,"document.querySelector('#vote[hidden]') && document.querySelector('#thanks')?.textContent.includes('שלוש')");
  await capture(audience,'word-cloud-three-complete.png');
  await audience.call('Page.reload');
  await until(audience,"document.querySelector('#vote[hidden]') && document.querySelector('#thanks')?.textContent.includes('שלוש')");
  await audience.call('Page.navigate',{url:second.entry});
  await until(audience,`document.querySelector('#vote:not([hidden])') && document.querySelector('#question-audience').textContent===${JSON.stringify(question2)}`);
  await value(audience,fill('#vote','#word','Coffee'));
  await until(audience,"document.querySelector('#thanks:not([hidden])') !== null");
  const grant=env.call('unlock',{room:first.room,password:pass}).grant;
  const grant2=env.call('unlock',{room:second.room,password:pass2}).grant;
  assert.deepEqual(env.call('read',{room:second.room,grant:grant2}).words,[{word:'coffee',count:1}]);
  await until(stage,"document.querySelector('#count').textContent === '3 תגובות' && !!document.querySelector('.cloud-word')");
  await until(viewer,"document.querySelector('#count').textContent === '3 תגובות'");
  assert.equal(await value(stage,"getComputedStyle([...document.querySelectorAll('.cloud-word')].find(x=>x.textContent==='קפה קר')).direction"),'rtl');
  await value(stage,"document.querySelector('#open-management').click()");
  await until(stage,"document.querySelector('#management').open && !document.querySelector('#management-controls').hidden");
  await capture(stage,'word-cloud-v2-moderation.png');
  await value(stage,`window.exportBlob=null; const oldCreate=URL.createObjectURL; URL.createObjectURL=(blob)=>{window.exportBlob=blob;return oldCreate(blob);}; document.querySelector('#export-words').click();`);
  await until(stage,'!!window.exportBlob');
  const csv=await value(stage,`window.exportBlob.arrayBuffer().then(buf=>new TextDecoder('utf-8',{ignoreBOM:true}).decode(buf))`);
  assert.equal(csv,'\uFEFF"מילה","מספר הופעות"\r\n"קפה קר","2"\r\n"music","1"\r\n');
  stage.setDialog(false);
  await value(stage,"setTimeout(()=>document.querySelector('#moderate-words button').click(),0)");
  await pause(450);
  assert.equal(env.call('read',{room:first.room,grant}).total,3);
  stage.setDialog(true);
  await value(stage,"setTimeout(()=>document.querySelector('#moderate-words button').click(),0)");
  await until(stage,"document.querySelector('#status').textContent === 'המילה נמחקה מהענן.'");
  await until(viewer,"document.querySelector('#count').textContent === 'תגובה אחת'");
  assert.equal(env.call('read',{room:first.room,grant}).total,1);
  assert.equal(env.call('read',{room:second.room,grant:grant2}).total,1);
  await value(stage,"setTimeout(()=>document.querySelector('#close-room').click(),0)");
  await until(stage,"document.querySelector('#cloud-state').textContent === 'הסבב נסגר'");
  assert.equal(env.call('read',{room:first.room,grant}).closed,true);
  // Delete a closed session via its host-only management panel, cancel before committing.
  await value(stage,"document.querySelector('#delete-room').click()");
  await until(stage,"document.querySelector('#delete-confirm').open && document.activeElement.id==='cancel-delete'");
  await capture(stage,'word-cloud-delete-confirm.png');
  await value(stage,"document.querySelector('#cancel-delete').click()");
  assert.equal(env.call('read',{room:first.room,grant}).total,1);
  await value(stage,"document.querySelector('#delete-room').click(); document.querySelector('#confirm-delete').click()");
  await until(stage,"!document.querySelector('#unavailable').hidden && document.querySelector('#status').textContent.includes('נמחקו')");
  await until(viewer,"!document.querySelector('#unavailable').hidden && document.querySelector('#cloud').children.length===0");
  await audience.call('Page.navigate',{url:first.entry});
  await until(audience,"document.querySelector('#vote')?.hidden && document.querySelector('#status').textContent.includes('הקישור לא פעיל')");
  assert.equal(env.call('read',{room:second.room,grant:grant2}).total,1);
  await manager.call('Page.navigate',{url:`${app}?manage=1`});
  await until(manager,"document.querySelector('#all-sessions-list:not([hidden])') && document.querySelector('#all-sessions-list').children.length===1");
  assert.equal(await value(manager,`document.querySelector('#all-sessions-list a').hash`),'#'+second.room);
  await capture(manager,'word-cloud-delete-list.png');
  await value(manager,"document.querySelector('#all-sessions-list button').click(); document.querySelector('#confirm-delete').click()");
  await until(manager,"!document.querySelector('#all-sessions-empty').hidden && !document.querySelector('#delete-confirm').open");
  assert.equal(env.call('read',{room:second.room,grant:grant2}).code,'ROOM');
  const custom=await createRoom(stage,'מבחן מכסה',pass,1);
  await audience.call('Page.navigate',{url:custom.entry});
  await until(audience,"document.querySelector('#vote:not([hidden])') && document.querySelector('#word-hint').textContent.includes('מכסה לסבב: 1')");
  await value(audience,fill('#vote','#word','ראשון'));
  await until(audience,"document.querySelector('#vote[hidden]') && document.querySelector('#thanks').textContent.includes('1 מתוך 1')");
  await value(stage,"document.querySelector('#open-management').click()");
  await until(stage,"!document.querySelector('#management-controls').hidden && document.querySelector('#limit-edit').value==='1'");
  await capture(stage,'word-cloud-host-limit.png');
  await value(stage,fill('#limit-management','#limit-edit','4'));
  await until(stage,"document.querySelector('#management-status').textContent.includes('מכסת המילים עודכנה')");
  await value(audience,"document.querySelector('#check-word-limit').click()");
  await until(audience,"document.querySelector('#vote:not([hidden])') && document.querySelector('#word-label').textContent.includes('השנייה') && document.querySelector('#word-hint').textContent.includes('מכסה לסבב: 4')");
  await capture(audience,'word-cloud-entry-limit.png');
  for(const [n,word] of [[2,'שני'],[3,'שלישי'],[4,'רביעי']]) {
    await value(audience,fill('#vote','#word',word));
    await until(audience,`document.querySelector('#thanks').textContent.includes('${n} מתוך 4')`);
  }
  assert.equal(await value(audience,"document.querySelector('#vote').hidden"),true);
  const demo=await page(1440,920);
  await demo.call('Page.navigate',{url:`${app}display.html?demo=1`});
  assert.equal(await until(demo,"document.querySelectorAll('.cloud-word').length"),13);
  function checkWords() {
    const cloud = document.querySelector('#cloud').getBoundingClientRect();
    const nodes=[...document.querySelectorAll('.cloud-word')];
    const boxes=nodes.map(n=>n.getBoundingClientRect());
    return nodes.length===13 && boxes.every((a,i)=>a.left>=cloud.left && a.right<=cloud.right && a.top>=cloud.top && a.bottom<=cloud.bottom && boxes.every((b,j)=>i>=j || a.right<=b.left || b.right<=a.left || a.bottom<=b.top || b.bottom<=a.top));
  }
  assert.equal(await value(demo,`(${checkWords})()`),true);
  assert.equal(await value(demo,"getComputedStyle([...document.querySelectorAll('.cloud-word')].find(n=>n.textContent==='Coffee')).direction"),'ltr');
  await capture(demo,'word-cloud-v2-stage.png');
  await demo.call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await pause(350);
  assert.equal(await value(demo,`(${checkWords})() && document.documentElement.scrollWidth === window.innerWidth`),true);
  await capture(demo,'word-cloud-v2-stage-mobile.png');
  const dense=await page(280,850,true);
  const denseId='e'.repeat(24), denseJoin='f'.repeat(24);
  const auth=env.call('create',{key:env.props.HOST_KEY,room:denseId,join:denseJoin,prompt:'מבחן צפיפות',password:pass}).grant;
  assert.equal(auth.length,64);
  for(let i=0;i<24;i++) assert.equal(env.call('vote',{room:denseJoin,voter:i.toString(16).padStart(24,'0'),word:'w'.repeat(26)+i.toString().padStart(2,'0')}).ok,true);
  await dense.call('Page.navigate',{url:`${app}display.html#${denseId}`});
  await until(dense,"document.querySelector('#gate:not([hidden])') !== null");
  await value(dense,fill('#unlock','#password',pass));
  await until(dense,"document.querySelectorAll('.cloud-word').length>0");
  assert.equal(await value(dense,"document.querySelectorAll('.cloud-word').length>6"),true);
  function denseBounds(){const c=document.querySelector('.cloud-card').getBoundingClientRect();return [...document.querySelectorAll('.cloud-word')].every(n=>{const r=n.getBoundingClientRect();return r.left>=c.left && r.right<=c.right && r.top>=c.top && r.bottom<=c.bottom && n.scrollWidth<=n.clientWidth+1;});}
  assert.equal(await value(dense,`(${denseBounds})() && document.documentElement.scrollWidth===window.innerWidth`),true);
  function singleScreen(){const w=window.innerWidth,h=window.innerHeight; const sels=['#question-stage','.cloud-card','#qr-image'];return sels.every(id=>{const g=document.querySelector(id).getBoundingClientRect();return g.width>0 && g.height>0 && g.left>=0&&g.right<=w+.2&&g.top>=0&&g.bottom<=h+.2;}) && document.documentElement.scrollHeight <=h && document.documentElement.scrollWidth<=w;}
  assert.equal(await value(dense,`(${singleScreen})()`),true);
  await capture(dense,'word-cloud-dense-fit.png');
  assert.equal(await value(demo,`(${singleScreen})()`),true);
  for(const [width,height] of [[320,480],[280,390],[700,350],[1440,900]]){
    await demo.call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:true});
    await pause(220);
    assert.equal(await value(demo,`(${singleScreen})()`),true,`whole stage fits ${width}×${height}`);
  }
  await demo.call('Emulation.setDeviceMetricsOverride',{width:320,height:480,deviceScaleFactor:1,mobile:true});
  await pause(250);
  const feel=await value(demo,`(()=>{const nodes=[...document.querySelectorAll('.cloud-word')];return {family:getComputedStyle(nodes[0]).fontFamily===getComputedStyle(document.querySelector('#question-stage')).fontFamily,colors:new Set(nodes.map(n=>getComputedStyle(n).color)).size,words:nodes.length,motion:getComputedStyle(nodes[0]).animationName}})()`);
  assert.equal(feel.family,true);assert.equal(feel.colors,feel.words);assert.equal(feel.motion,'word-drift');
  await capture(demo,'word-cloud-fit-320x480.png');
  await demo.call('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  assert.equal(await value(demo,"getComputedStyle(document.querySelector('.cloud-word')).animationName"),'none');
  assert.deepEqual([...stage.errors,...audience.errors,...viewer.errors,...demo.errors,...manager.errors,...dense.errors],[]);
  console.log('PASS: nested mock Google bridge, two QR/entry routes and session switch, signed-out gate, wrong/correct password, three mobile submissions, reload persistence and session reset, live updates, deletion cancel/confirm and cross-viewer removal, close, per-session cap and live host changes, complete session deletion and invalidated links, global host-only session list, no password flash on authenticated navigation, protected CSV export, and desktop/mobile RTL/LTR and dense-fit layout.' + (process.env.QR_DECODE_MODULES ? ' Both QR codes decoded from viewport pixels to the exact session entry URLs.' : ''));
} finally {
  for(const tab of tabList)tab.close();
  child.kill();
  await pause(250);
  await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:100});
}
