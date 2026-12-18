import { SCRIPT_URL } from './config.js';
import { connect, randomHex, scriptEndpoint } from './transport.js?v=20261218-4';
import { paintCloud } from './cloud.js?v=20261218-4';
import { wordsCsv } from './export.js?v=20261218-4';
import { qrImage } from './qr.js';

const SAMPLE = {
  ok: true, prompt: 'מה נותן לכם אנרגיה?', total: 105, full: false, closed: false,
  words: Object.entries({ 'מוזיקה': 24, Coffee: 18, 'טיול': 12, 'חברים': 11, 'שמש': 8, Sleep: 7, 'ים': 6, 'ספורט': 5, 'שוקולד': 4, 'משפחה': 3, 'זמן שקט': 3, Books: 2, 'קפה קר': 2 }).map(([word,count]) => ({word,count}))
};
const errors = {
  CONNECT: 'לא הצלחנו להתחבר. בדקו את החיבור ונסו שוב.',
  SETUP: 'החיבור לענן עדיין לא הוגדר.', ERROR: 'משהו השתבש. נסו שוב.',
  ROOM: 'הקישור לא פעיל או שפג תוקפו. בקשו קישור חדש מהמנחה.',
  HOST: 'מפתח המנחה לא מתאים.', MANAGER_AUTH: 'נדרש מפתח מנחה כדי לנהל את הסבב.', PROMPT: 'כתבו שאלה עד 80 תווים.',
  AUTH: 'סיסמת התצוגה לא מתאימה.', AUTH_RATE: 'יותר מדי ניסיונות. חכו דקה ונסו שוב.',
  PASSWORD_FORMAT: 'סיסמת התצוגה צריכה להכיל בין 6 ל־64 תווים.',
  WORD: 'כתבו עד 28 תווים, באותיות או מספרים.', REMOVED: 'המילה הזאת לא זמינה בסבב. אפשר לבחור מילה אחרת.',
  ALREADY: 'התשובה הקודמת כבר נקלטה.', SLOT: 'אפשר לשלוח תשובה אחת בכל פעם.',
  PARTICIPANT_LIMIT: 'כבר שלחתם את כל 3 המילים לסבב הזה.', BUSY: 'יש עומס רגעי. נסו שוב בעוד כמה שניות.',
  FULL: 'הסבב הגיע למספר התשובות המרבי.', CLOSED: 'הסבב נסגר.',
  ROOM_LIMIT: 'אין מקום לסבב חדש כרגע. נסו שוב מאוחר יותר.'
};
const $ = id => document.getElementById(id);
const demo = new URLSearchParams(location.search).get('demo') === '1';
const room = $('audience') ? (new URLSearchParams(location.search).get('session') || '') : location.hash.slice(1);
const validRoom = /^[a-f0-9]{24}$/.test(room);
const storage = {
  get(name) { try { return sessionStorage.getItem(`word-cloud:${name}`); } catch { return null; } },
  set(name, val) { try { sessionStorage.setItem(`word-cloud:${name}`, val); } catch { /* This tab still works. */ } }
};
let api, grant, manager = storage.get('manager'), managerReady = false, snapshot, words = [], paintKey = '', poll, statusKind, createAttempt, audienceVoter, audienceUsed = 0, sending = false, mutating = false, pollEpoch = 0;
function show(view) {
  for (const id of ['home', 'audience', 'gate', 'display-loading', 'stage']) { if ($(id)) $(id).hidden = id !== view; }
  document.body.classList.toggle('presentation-mode', view === 'stage');
}
function status(message, kind = '') {
  statusKind = kind;
  $('status').textContent = message || '';
  $('status').hidden = !message || Boolean($('management')?.open);
  if ($('management-status')) {
    $('management-status').textContent = message || '';
    $('management-status').hidden = !message || !$('management').open;
  }
}
function explain(err) { return errors[err?.message] || errors.ERROR; }
async function request(op, args) {
  if (!SCRIPT_URL) throw Error('SETUP');
  if (!api) api = connect(SCRIPT_URL);
  try { await api.ready; } catch (e) { api = undefined; throw e; }
  const result = await api.request(op, args);
  if (!result || result.ok !== true) throw Error(result?.code || 'ERROR');
  return result;
}
function enabled() { try { return !!scriptEndpoint(SCRIPT_URL); } catch { return false; } }
const wordLabels = ['המילה הראשונה שלכם', 'המילה השנייה שלכם', 'המילה השלישית שלכם'];
const progressLabels = ['', '✓ מילה אחת נשלחה. נשארו שתיים.', '✓ שתי מילים נשלחו. נשארה אחת.', '✓ שלוש המילים שלכם נשלחו.'];
function voterId() {
  if (!audienceVoter) audienceVoter = storage.get(`voter:${room}`);
  if (!/^[a-f0-9]{24}$/.test(audienceVoter || '')) audienceVoter = randomHex(12);
  storage.set(`voter:${room}`, audienceVoter);
  return audienceVoter;
}
function renderAudience(data) {
  if (Number.isInteger(data.used) && data.used >= 0) audienceUsed = Math.min(3, data.used);
  const stopped = data.closed || data.full;
  $('vote').hidden = audienceUsed >= 3 || stopped;
  $('word-label').textContent = wordLabels[Math.min(audienceUsed, 2)];
  $('thanks').hidden = audienceUsed === 0;
  $('thanks').textContent = demo ? (audienceUsed === 3 ? '✓ כך נראה הסיום. לא נשמרו מילים.' : `✓ הדגמה: ${audienceUsed} מתוך 3. אפשר להמשיך.`) :
    (stopped && audienceUsed > 0 && audienceUsed < 3 ? `✓ מספר מילים שנשלחו: ${audienceUsed}.` : progressLabels[audienceUsed]);
  status(stopped ? errors[data.closed ? 'CLOSED' : 'FULL'] : '');
}
async function join() {
  $('retry-join').hidden = true;
  status();
  try {
    const data = await request('join', { room, voter: voterId() });
    $('question-audience').textContent = data.prompt;
    renderAudience(data);
  } catch (err) {
    $('question-audience').textContent = 'לא ניתן לפתוח את הסבב';
    $('vote').hidden = true;
    status(explain(err));
    $('retry-join').hidden = ['ROOM', 'SETUP'].includes(err?.message);
  }
}
function entryUrl(joinId) {
  const link = new URL('./entry.html', location.href);
  if (demo) link.search = 'demo=1';
  else link.searchParams.set('session', joinId);
  return link.href;
}
function showInvite(joinId) {
  const url = entryUrl(joinId);
  if ($('share-link').value === url && !$('qr-image').hidden) return;
  $('share-link').value = url;
  $('entry-direct').href = url;
  $('qr-image').src = qrImage(url);
  $('qr-image').hidden = false;
}
function savedRounds() {
  try {
    const items = JSON.parse(localStorage.getItem('word-cloud:rounds') || '[]');
    return Array.isArray(items) ? items.filter(x => x && /^[a-f0-9]{24}$/.test(x.id) && typeof x.title === 'string' && x.expires > Date.now()).slice(0, 16) : [];
  } catch { return []; }
}
function rememberRound(id, title) {
  try {
    const items = [{id, title, expires:Date.now() + 24 * 3600000}, ...savedRounds().filter(x => x.id !== id)];
    localStorage.setItem('word-cloud:rounds', JSON.stringify(items.slice(0,16)));
  } catch { /* Direct session links still work. */ }
}
function showRounds() {
  const rounds = savedRounds();
  $('recent').hidden = rounds.length === 0;
  const items = rounds.map(({id,title}) => {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = `./display.html#${id}`;
    a.dir = 'auto';
    a.textContent = title;
    li.append(a);
    return li;
  });
  $('recent-list').replaceChildren(...items);
}
function render() {
  if (!$('stage') || $('stage').hidden || !snapshot) return;
  const drawn = paintCloud($('cloud'), $('accessible-words'), words, room || 'sample');
  $('cloud-limit').hidden = drawn === undefined || drawn >= words.length;
  $('cloud-limit').textContent = drawn < words.length ? `מוצגות ${drawn} מתוך ${words.length} מילים, לפי שכיחות.` : '';
}
function moderationView() {
  $('moderate').hidden = demo || !managerReady;
  if (!managerReady) return;
  $('export-words').disabled = words.length === 0;
  const list = $('moderate-words');
  const existing = new Map(Array.from(list.children).map(li => [li.dataset.word, li]));
  for(const [i, {word,count}] of words.entries()) {
    let li = existing.get(word);
    if (!li) {
      li = document.createElement('li');
      li.dataset.word = word;
      const label = document.createElement('span');
      const term = document.createElement('bdi');
      term.textContent = word;
      const frequency = document.createElement('span');
      label.append(term, frequency);
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'danger'; button.textContent = 'מחיקה';
      button.setAttribute('aria-label', `מחיקת המילה ${word}`);
      button.addEventListener('click', () => {
        if (confirm(`למחוק את המילה ״${word}״ מהענן? הפעולה תסיר את כל התשובות עם המילה הזאת.`)) void change('remove', {word}, 'המילה נמחקה מהענן.');
      });
      li.append(label, button);
    }
    li.querySelector('bdi').nextElementSibling.textContent = ` (${count})`;
    if (list.children[i] !== li) list.insertBefore(li, list.children[i] || null);
    existing.delete(word);
  }
  for (const li of existing.values()) li.remove();
}
function update(data) {
  snapshot = data;
  words = data.words;
  $('question-stage').textContent = data.prompt;
  $('count').textContent = data.total === 1 ? 'תגובה אחת' : `${data.total} תגובות`;
  $('cloud-state').textContent = demo ? 'נתוני דוגמה' : data.closed ? 'הסבב נסגר' : data.full ? 'הסבב מלא' : 'סבב פתוח';
  $('empty-cloud').hidden = !!words.length;
  $('close-room').hidden = demo || data.closed;
  $('open-management').hidden = demo;
  if (demo || data.join) showInvite(data.join);
  const key = JSON.stringify(words);
  if (key !== paintKey) { paintKey = key; render(); if(!demo) moderationView(); }
}
async function refresh() {
  clearTimeout(poll);
  if (mutating) return;
  const epoch = pollEpoch;
  try {
    const data = await request('read', { room, grant });
    if (epoch !== pollEpoch) return;
    show('stage');
    $('display-link').value = location.href;
    $('display-row').hidden = false;
    update(data);
    if (statusKind === 'poll') status();
    return scheduleRead();
  } catch (err) {
    if (epoch !== pollEpoch) return;
    if (err?.message === 'AUTH') { grant = ''; storage.set(`display:${room}`, ''); show('gate'); return status(); }
    if (err?.message === 'ROOM') { show('gate'); $('unlock').hidden = true; }
    status(snapshot && err?.message !== 'ROOM' ? 'הענן לא התעדכן. מנסה שוב.' : explain(err), 'poll');
    if (!['ROOM', 'SETUP'].includes(err?.message)) scheduleRead();
  }
}
function scheduleRead() {
  // Keep signed-in displays of a closed round in sync if the host moderates afterward.
  poll = setTimeout(refresh, document.hidden || snapshot?.closed ? 14000 : 4000 + Math.random() * 1000);
}
async function change(op, extra, success) {
  if (!grant || !managerReady || mutating) return;
  mutating = true;
  pollEpoch++;
  clearTimeout(poll);
  try { const data = await request(op, {room, grant, manager, ...extra}); update(data); status(success); }
  catch(err) { if(err?.message==='MANAGER_AUTH') lockManagement(); status(explain(err)); }
  finally { mutating = false; scheduleRead(); }
}
$('list-sessions')?.addEventListener('submit', async e => {
  e.preventDefault();
  const input = $('list-key');
  const key = input.value.trim().toLowerCase();
  const button = e.currentTarget.querySelector('button');
  $('all-sessions-list').hidden = true;
  $('all-sessions-empty').hidden = true;
  $('all-sessions-list').replaceChildren();
  if (!/^[a-f0-9]{48}$/.test(key)) { status(errors.HOST); return; }
  button.disabled = true;
  status('טוען את הסבבים…');
  try {
    const login = await request('manageUnlock', {key});
    saveManager(login.manager);
    const data = await request('sessions', {manager});
    input.value = '';
    const items = data.sessions.map(({id,prompt,closed}) => {
      const li = document.createElement('li');
      const link = document.createElement('a');
      link.href = `./display.html#${id}`;
      const title = document.createElement('bdi'); title.textContent = prompt;
      const state = document.createElement('span'); state.className = 'session-state'; state.textContent = closed ? 'סגור' : 'פתוח';
      link.append(title,state); li.append(link);
      return li;
    });
    $('all-sessions-list').replaceChildren(...items);
    $('all-sessions-list').hidden = !items.length;
    $('all-sessions-empty').hidden = !!items.length;
    status();
  } catch(err) { status(explain(err)); }
  finally { button.disabled = false; }
});
$('create')?.addEventListener('submit', async e => {
  e.preventDefault();
  const button = e.currentTarget.querySelector('button');
  const prompt = $('prompt').value.trim();
  const password = $('display-new').value;
  const key = $('key').value.trim().toLowerCase();
  if (!/^[a-f0-9]{48}$/.test(key)) { status(errors.HOST); return; }
  createAttempt = createAttempt?.prompt === prompt && createAttempt?.password === password ? createAttempt : { room: randomHex(12), join: randomHex(12), prompt, password };
  button.disabled = true;
  status('פותח את הסבב…');
  try {
    const data = await request('create', { ...createAttempt, key });
    storage.set(`display:${createAttempt.room}`, data.grant);
    if (data.manager) saveManager(data.manager);
    rememberRound(createAttempt.room, prompt);
    $('key').value = '';
    $('display-new').value = '';
    const link = new URL('./display.html', location.href);
    link.hash = createAttempt.room;
    location.assign(link);
  } catch (err) { status(explain(err)); } finally { button.disabled = false; }
});
$('unlock')?.addEventListener('submit', async e => {
  e.preventDefault();
  const button = e.currentTarget.querySelector('button');
  button.disabled = true;
  status('בודק סיסמה…');
  try {
    const data = await request('unlock', { room, password: $('password').value });
    grant = data.grant;
    storage.set(`display:${room}`, grant);
    $('password').value = '';
    status();
    show('display-loading');
    await refresh();
  } catch (err) { status(explain(err)); } finally { button.disabled = false; }
});
$('vote')?.addEventListener('submit', async e => {
  e.preventDefault();
  if (sending || audienceUsed >= 3) return;
  const button = e.currentTarget.querySelector('button');
  const input = $('word');
  const word = input.value.trim();
  if (!word) { status(errors.WORD); return; }
  const slot = audienceUsed + 1;
  if (demo) { renderAudience({used:slot}); input.value = ''; return; }
  button.disabled = true;
  sending = true;
  status('שולח…');
  try {
    const data = await request('vote', { room, voter: voterId(), word, slot });
    renderAudience({...data, used: Number.isInteger(data.used) ? data.used : slot});
    input.value = '';
  } catch (err) {
    if (['ALREADY', 'SLOT', 'PARTICIPANT_LIMIT'].includes(err?.message)) await join();
    else {
      status(explain(err));
      if (['ROOM', 'FULL', 'CLOSED'].includes(err?.message)) $('vote').hidden = true;
    }
  } finally { button.disabled = false; sending = false; }
});
$('retry-join')?.addEventListener('click', join);
$('copy-link')?.addEventListener('click', async () => {
  const input = $('share-link');
  try { await navigator.clipboard.writeText(input.value); status('הקישור הועתק'); }
  catch { status('אפשר ללחוץ על דף ההזנה שליד ה־QR ולהעתיק את הכתובת.'); }
});
function saveManager(token) { manager = token || ''; storage.set('manager',manager); }
function managerMode(mode) {
  managerReady = mode === 'ready';
  $('management-loading').hidden = mode !== 'loading';
  $('management-gate').hidden = mode !== 'gate';
  $('management-controls').hidden = !managerReady;
  if (managerReady) { $('link-row').hidden = false; moderationView(); }
  else $('moderate-words').replaceChildren();
}
function lockManagement() { saveManager(''); managerMode('gate'); }
$('open-management')?.addEventListener('click', async () => {
  if (!grant || demo || $('management').open) return;
  managerMode(manager ? 'loading' : 'gate');
  $('management').showModal();
  status();
  if (!manager) return;
  try { await request('manageCheck', {manager}); if($('management').open) managerMode('ready'); }
  catch(err) { if(err?.message==='MANAGER_AUTH') lockManagement(); else managerMode('gate'); status(explain(err)); }
});
$('management-gate')?.addEventListener('submit', async e => {
  e.preventDefault();
  const input = $('management-key');
  const key = input.value.trim().toLowerCase();
  if (!/^[a-f0-9]{48}$/.test(key)) { status(errors.HOST); return; }
  const button=e.currentTarget.querySelector('button');
  button.disabled=true;
  status('בודק מפתח…');
  try {
    const data=await request('manageUnlock',{key});
    saveManager(data.manager);
    input.value='';
    if ($('management').open) { managerMode('ready'); status(); }
  } catch(err) { status(explain(err)); }
  finally { button.disabled=false; }
});
$('logout-management')?.addEventListener('click', () => { lockManagement(); status(); });
$('close-management')?.addEventListener('click', () => $('management').close());
$('management')?.addEventListener('close', () => { managerMode('gate'); status(); });
$('export-words')?.addEventListener('click', async () => {
  if (!grant || !managerReady || demo) return;
  const button = $('export-words');
  button.disabled = true;
  try {
    const data = await request('export', { room, grant, manager });
    if (!data.words.length) { status('אין מילים לייצוא בסבב הזה.'); return; }
    const blob = new Blob([wordsCsv(data.words)], {type:'text/csv;charset=utf-8'});
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = 'word-cloud-words.csv';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
    status('קובץ המילים מוכן להורדה.');
  } catch(err) { if(err?.message==='MANAGER_AUTH') lockManagement(); status(explain(err)); }
  finally { button.disabled = words.length === 0; }
});
$('close-room')?.addEventListener('click', () => {
  if (grant && managerReady && confirm('לסגור את הסבב? לא יהיה אפשר לשלוח תשובות נוספות.')) void change('close', {}, 'הסבב נסגר. הענן נשאר בתצוגה.');
});
if ($('cloud')) {
  new ResizeObserver(render).observe($('cloud'));
  window.addEventListener('resize', render);
}
window.addEventListener('hashchange', () => location.reload());
if (window.top === window) {
  if ($('audience')) {
    show('audience');
    if (demo) {
      $('question-audience').textContent = SAMPLE.prompt;
      $('word-hint').textContent = 'סבב לדוגמה. אפשר לנסות לשלוח עד 3 מילים. הן לא יישמרו.';
      renderAudience({used:0});
    } else if (validRoom) void join();
    else { $('question-audience').textContent = 'קישור לא תקין'; status(errors.ROOM); }
  } else if ($('stage')) {
    if (demo) {
      show('stage');
      $('stage-label').textContent = 'תצוגה לדוגמה';
      $('stage-hint').textContent = 'נתוני דוגמה בלבד';
      $('stage-hint').hidden = false;
      update(SAMPLE);
    } else if (validRoom) {
      grant = storage.get(`display:${room}`);
      if (grant) { show('display-loading'); void refresh(); }
      else show('gate');
    } else { show('gate'); $('unlock').hidden = true; status(errors.ROOM); }
  } else {
    show('home');
    showRounds();
    if (new URLSearchParams(location.search).get('manage') === '1') {
      const panel = $('manage-sessions');
      panel.open = true;
      requestAnimationFrame(() => { panel.scrollIntoView({block:'start'}); panel.querySelector('summary').focus({preventScroll:true}); });
    }
    window.addEventListener('pageshow', showRounds);
    if (!enabled()) { $('create').querySelector('button').disabled = true; $('home-config').hidden = false; }
  }
}
