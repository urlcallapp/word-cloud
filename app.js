import { SCRIPT_URL } from './config.js';
import { connect, randomHex, scriptEndpoint } from './transport.js?v=20261218-2';
import { paintCloud } from './cloud.js';
import { qrImage } from './qr.js';

const SAMPLE = {
  ok: true, prompt: 'מה נותן לכם אנרגיה?', total: 105, full: false, closed: false,
  words: Object.entries({ 'מוזיקה': 24, Coffee: 18, 'טיול': 12, 'חברים': 11, 'שמש': 8, Sleep: 7, 'ים': 6, 'ספורט': 5, 'שוקולד': 4, 'משפחה': 3, 'זמן שקט': 3, Books: 2, 'קפה קר': 2 }).map(([word,count]) => ({word,count}))
};
const errors = {
  CONNECT: 'לא הצלחנו להתחבר. בדקו את החיבור ונסו שוב.',
  SETUP: 'החיבור לענן עדיין לא הוגדר.', ERROR: 'משהו השתבש. נסו שוב.',
  ROOM: 'הקישור לא פעיל או שפג תוקפו. בקשו קישור חדש מהמנחה.',
  HOST: 'מפתח המנחה לא מתאים.', PROMPT: 'כתבו שאלה עד 80 תווים.',
  AUTH: 'סיסמת התצוגה לא מתאימה.', AUTH_RATE: 'יותר מדי ניסיונות. חכו דקה ונסו שוב.',
  PASSWORD_FORMAT: 'סיסמת התצוגה צריכה להכיל בין 6 ל־64 תווים.',
  WORD: 'כתבו עד 28 תווים, באותיות או מספרים.', REMOVED: 'המילה הזאת לא זמינה בסבב. אפשר לבחור מילה אחרת.',
  ALREADY: 'כבר שלחתם תשובה לסבב הזה.', BUSY: 'יש עומס רגעי. נסו שוב בעוד כמה שניות.',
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
let api, grant, snapshot, words = [], paintKey = '', poll, statusKind, createAttempt, audienceVoter, mutating = false, pollEpoch = 0;
function show(view) { for (const id of ['home', 'audience', 'gate', 'stage']) { if ($(id)) $(id).hidden = id !== view; } }
function status(message, kind = '') { statusKind = kind; $('status').textContent = message || ''; $('status').hidden = !message; }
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
function markAnswered() {
  $('vote').hidden = true;
  $('thanks').hidden = false;
  status();
}
async function join() {
  $('retry-join').hidden = true;
  status();
  try {
    const data = await request('join', { room });
    $('question-audience').textContent = data.prompt;
    if (storage.get(`answered:${room}`)) markAnswered();
    else if (data.closed || data.full) status(errors[data.closed ? 'CLOSED' : 'FULL']);
    else $('vote').hidden = false;
  } catch (err) {
    $('question-audience').textContent = 'לא ניתן לפתוח את הסבב';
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
  const drawn = paintCloud($('cloud'), $('accessible-words'), words);
  $('cloud-limit').hidden = drawn === undefined || drawn >= words.length;
  $('cloud-limit').textContent = drawn < words.length ? `מוצגות ${drawn} מתוך ${words.length} מילים, לפי שכיחות.` : '';
}
function moderationView() {
  $('moderate').hidden = demo || words.length === 0;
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
  if (!grant || mutating) return;
  mutating = true;
  pollEpoch++;
  clearTimeout(poll);
  try { const data = await request(op, {room, grant, ...extra}); update(data); status(success); }
  catch(err) { status(explain(err)); }
  finally { mutating = false; scheduleRead(); }
}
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
    await refresh();
  } catch (err) { status(explain(err)); } finally { button.disabled = false; }
});
$('vote')?.addEventListener('submit', async e => {
  e.preventDefault();
  const button = e.currentTarget.querySelector('button');
  if (demo) { markAnswered(); return; }
  button.disabled = true;
  status('שולח…');
  audienceVoter ||= storage.get(`voter:${room}`) || randomHex(12);
  storage.set(`voter:${room}`, audienceVoter);
  try {
    await request('vote', { room, voter: audienceVoter, word: $('word').value });
    storage.set(`answered:${room}`, '1');
    markAnswered();
  } catch (err) {
    status(explain(err));
    if (['ROOM', 'FULL', 'CLOSED', 'ALREADY'].includes(err?.message)) $('vote').hidden = true;
  } finally { button.disabled = false; }
});
$('retry-join')?.addEventListener('click', join);
$('copy-link')?.addEventListener('click', async () => {
  $('link-row').hidden = false;
  const input = $('share-link');
  try { await navigator.clipboard.writeText(input.value); status('הקישור הועתק'); }
  catch { input.focus(); input.select(); status('אפשר להעתיק את הקישור מהשדה.'); }
});
$('close-room')?.addEventListener('click', () => {
  if (grant && confirm('לסגור את הסבב? לא יהיה אפשר לשלוח תשובות נוספות.')) void change('close', {}, 'הסבב נסגר. הענן נשאר בתצוגה.');
});
if ($('cloud')) new ResizeObserver(render).observe($('cloud'));
window.addEventListener('hashchange', () => location.reload());
if (window.top === window) {
  if ($('audience')) {
    show('audience');
    if (demo) {
      $('question-audience').textContent = SAMPLE.prompt;
      $('word-hint').textContent = 'סבב לדוגמה. המילה לא תישמר.';
      $('thanks').textContent = '✓ כך נראה אישור השליחה';
      $('vote').hidden = false;
    } else if (validRoom) void join();
    else { $('question-audience').textContent = 'קישור לא תקין'; status(errors.ROOM); }
  } else if ($('stage')) {
    if (demo) {
      show('stage');
      $('stage-label').textContent = 'תצוגה לדוגמה';
      $('stage-hint').textContent = 'סבב לדוגמה. התשובות כאן לא נשמרות.';
      update(SAMPLE);
    } else if (validRoom) {
      show('gate');
      grant = storage.get(`display:${room}`);
      if (grant) void refresh();
    } else { show('gate'); $('unlock').hidden = true; status(errors.ROOM); }
  } else {
    show('home');
    showRounds();
    window.addEventListener('pageshow', showRounds);
    if (!enabled()) { $('create').querySelector('button').disabled = true; $('home-config').hidden = false; }
  }
}
