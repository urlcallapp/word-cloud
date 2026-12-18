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
  PARTICIPANT_LIMIT: 'הגעתם למכסת המילים לסבב הזה.', LIMIT: 'בחרו מספר שלם בין 1 ל־200.', BUSY: 'יש עומס רגעי. נסו שוב בעוד כמה שניות.',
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
let api, grant, manager = storage.get('manager'), managerReady = false, snapshot, words = [], paintKey = '', poll, statusKind, createAttempt, audienceVoter, audienceUsed = 0, audienceLimit = 3, sending = false, mutating = false, pollEpoch = 0, readFailures = 0;
function show(view) {
  for (const id of ['home', 'audience', 'gate', 'display-loading', 'unavailable', 'stage']) { if ($(id)) $(id).hidden = id !== view; }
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
function validWordLimit(n) { return Number.isInteger(n) && n >= 1 && n <= 200; }
function renderAudience(data) {
  if (validWordLimit(data.wordLimit)) audienceLimit = data.wordLimit;
  if (Number.isInteger(data.used) && data.used >= 0) audienceUsed = data.used;
  const stopped = data.closed || data.full;
  const reached = audienceUsed >= audienceLimit;
  $('vote').hidden = reached || stopped;
  $('check-word-limit').hidden = !reached || demo || stopped;
  $('word-label').textContent = wordLabels[audienceUsed] || `מילה ${audienceUsed + 1} מתוך ${audienceLimit}`;
  $('word-hint').textContent = demo ? 'סבב לדוגמה. המילים לא יישמרו.' : `מכסה לסבב: ${audienceLimit}. שולחים מילה אחת בכל פעם, עד 28 תווים. אל תכללו פרטים אישיים.`;
  $('thanks').hidden = audienceUsed === 0;
  $('thanks').textContent = demo ? (reached ? '✓ כך נראה הסיום. לא נשמרו מילים.' : `✓ הדגמה: ${audienceUsed} מתוך 3. אפשר להמשיך.`) :
    stopped || audienceUsed > audienceLimit ? `✓ מספר מילים שנשלחו: ${audienceUsed}.` :
    audienceLimit === 3 ? progressLabels[audienceUsed] : `✓ נשלחו ${audienceUsed} מתוך ${audienceLimit}.${reached ? ' הגעתם למכסה.' : ''}`;
  status(stopped ? errors[data.closed ? 'CLOSED' : 'FULL'] : reached && !demo && audienceUsed > audienceLimit ? errors.PARTICIPANT_LIMIT : '');
}
async function join() {
  $('retry-join').hidden = true;
  $('check-word-limit').hidden = true;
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
function forgetRound(id) {
  try { localStorage.setItem('word-cloud:rounds', JSON.stringify(savedRounds().filter(x => x.id !== id))); } catch { /* No local list to update. */ }
  storage.set(`display:${id}`, '');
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
  const previous = snapshot?.wordLimit ?? 3;
  const edit = $('limit-edit');
  if (edit && (document.activeElement !== edit && edit.valueAsNumber === previous)) edit.value = data.wordLimit ?? 3;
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
    readFailures = 0;
    show('stage');
    $('display-link').value = location.href;
    $('display-row').hidden = false;
    update(data);
    if (statusKind === 'poll') status();
    return scheduleRead();
  } catch (err) {
    if (epoch !== pollEpoch) return;
    if (err?.message === 'AUTH') { grant = ''; storage.set(`display:${room}`, ''); show('gate'); return status(); }
    if (err?.message === 'ROOM') return unavailable();
    status(snapshot && err?.message !== 'ROOM' ? 'הענן לא התעדכן. מנסה שוב.' : explain(err), 'poll');
    if (err?.message !== 'SETUP') { readFailures++; scheduleRead(); }
  }
}
function unavailable() {
  clearTimeout(poll);
  if ($('management')?.open) $('management').close();
  forgetRound(room);
  grant = '';
  snapshot = null;
  words = [];
  $('cloud').replaceChildren();
  $('accessible-words').replaceChildren();
  $('moderate-words').replaceChildren();
  $('qr-image').removeAttribute('src');
  $('entry-direct').href = './entry.html';
  $('share-link').value = '';
  $('display-link').value = '';
  $('question-stage').textContent = '';
  show('unavailable');
  status(errors.ROOM);
}
function scheduleRead() {
  // Keep signed-in displays of a closed round in sync if the host moderates afterward.
  const base = document.hidden ? 15000 : snapshot?.closed ? 4000 : 1850 + Math.random() * 300;
  const backoff = readFailures > 0 ? Math.min(60000, 2000 * 2 ** Math.min(readFailures, 5)) : 0;
  poll = setTimeout(refresh, Math.max(base, backoff));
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
let listEpoch = 0, listing = false, deleteTarget, deleting = false;
function renderSessions(sessions) {
  // Reconcile this device's list only against a host-authenticated, current global result.
  const ids = new Set(sessions.map(x => x.id));
  for (const item of savedRounds()) if (!ids.has(item.id)) forgetRound(item.id);
  showRounds();
  const items = sessions.map(({id,prompt,closed}) => {
    const li = document.createElement('li');
    const link = document.createElement('a');
    link.href = `./display.html#${id}`;
    const title = document.createElement('bdi'); title.textContent = prompt;
    const state = document.createElement('span'); state.className = 'session-state'; state.textContent = closed ? 'סגור' : 'פתוח';
    const remove = document.createElement('button');
    remove.type = 'button'; remove.className = 'danger'; remove.textContent = 'מחיקה';
    remove.setAttribute('aria-label', `מחיקת הסבב: ${prompt}`);
    remove.addEventListener('click', () => askDelete(id,prompt));
    link.append(title,state); li.append(link,remove);
    return li;
  });
  $('all-sessions-list').replaceChildren(...items);
  $('all-sessions-list').hidden = !items.length;
  $('all-sessions-empty').hidden = !!items.length;
}
function hideSessions() {
  $('all-sessions-list').replaceChildren();
  $('all-sessions-list').hidden = true;
  $('all-sessions-empty').hidden = true;
}
async function loadSessions() {
  if (!manager) return;
  const epoch = ++listEpoch;
  listing = true;
  try {
    const data = await request('sessions', {manager});
    if (epoch === listEpoch) renderSessions(data.sessions);
  } catch (err) {
    if (epoch === listEpoch) {
      hideSessions();
      if(err?.message==='MANAGER_AUTH') saveManager('');
      throw err;
    }
  } finally { if (epoch === listEpoch) listing = false; }
}
$('list-sessions')?.addEventListener('submit', async e => {
  e.preventDefault();
  if (deleting || $('delete-confirm').open) return;
  const input = $('list-key');
  const key = input.value.trim().toLowerCase();
  const button = e.currentTarget.querySelector('button');
  ++listEpoch;
  listing = true;
  hideSessions();
  button.disabled = true;
  status('טוען את הסבבים…');
  try {
    if (!/^[a-f0-9]{48}$/.test(key)) throw Error('HOST');
    const login = await request('manageUnlock', {key});
    saveManager(login.manager);
    input.value = '';
    await loadSessions();
    status();
  } catch(err) { saveManager(''); status(explain(err)); }
  finally { listing = false; button.disabled = false; }
});
function refreshSessionList() {
  if (!$('manage-sessions')?.open || listing || deleting || $('delete-confirm').open || !manager) return;
  void loadSessions().catch(err => status(explain(err)));
}
$('manage-sessions')?.addEventListener('toggle', refreshSessionList);
if ($('manage-sessions')) window.addEventListener('focus', refreshSessionList);
function askDelete(id,prompt) {
  const modal = $('delete-confirm');
  if (!manager || deleting || mutating || modal.open) return;
  deleteTarget = id;
  $('delete-target').textContent = prompt;
  $('delete-error').hidden = true;
  $('confirm-delete').disabled = false;
  modal.showModal();
}
$('delete-room')?.addEventListener('click', () => {
  if (snapshot && managerReady && !demo) askDelete(room,snapshot.prompt);
});
$('cancel-delete')?.addEventListener('click', () => { if (!deleting) $('delete-confirm').close(); });
$('delete-confirm')?.addEventListener('cancel', event => { if (deleting) event.preventDefault(); });
$('confirm-delete')?.addEventListener('click', async () => {
  if (!deleteTarget || !manager || deleting || mutating) return;
  const id = deleteTarget;
  const inDisplay = Boolean($('stage'));
  const confirmButton = $('confirm-delete'), cancelButton = $('cancel-delete');
  deleting = mutating = confirmButton.disabled = cancelButton.disabled = true;
  $('delete-error').hidden = true;
  ++pollEpoch;
  ++listEpoch;
  listing = false;
  clearTimeout(poll);
  try {
    await request('deleteSession', {room:id,manager});
    forgetRound(id);
    $('delete-confirm').close();
    if (inDisplay) {
      unavailable();
      status('הסבב וכל המילים שלו נמחקו.');
    } else {
      // Remove the stale row even if a follow-up list request fails.
      for (const a of $('all-sessions-list').querySelectorAll('a')) if (a.hash === '#' + id) a.closest('li').remove();
      showRounds();
      status('הסבב וכל המילים שלו נמחקו.');
      try { await loadSessions(); } catch { /* Deletion succeeded; do not imply it needs repeating. */ }
    }
  } catch (err) {
    if(err?.message==='MANAGER_AUTH') {
      if(inDisplay) lockManagement();
      else { saveManager(''); hideSessions(); }
    }
    $('delete-error').textContent = explain(err);
    $('delete-error').hidden = false;
  } finally {
    deleting = mutating = cancelButton.disabled = false;
    confirmButton.disabled = !manager;
    if(inDisplay && grant) scheduleRead();
  }
});
$('create')?.addEventListener('submit', async e => {
  e.preventDefault();
  const button = e.currentTarget.querySelector('button');
  const prompt = $('prompt').value.trim();
  const password = $('display-new').value;
  const key = $('key').value.trim().toLowerCase();
  if (!/^[a-f0-9]{48}$/.test(key)) { status(errors.HOST); return; }
  const wordLimit = $('limit-new').valueAsNumber;
  if (!validWordLimit(wordLimit)) { status(errors.LIMIT); return; }
  createAttempt = createAttempt?.prompt === prompt && createAttempt?.password === password && createAttempt?.wordLimit === wordLimit ? createAttempt : { room: randomHex(12), join: randomHex(12), prompt, password, wordLimit };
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
  } catch (err) { if(err?.message==='ROOM') unavailable(); else status(explain(err)); } finally { button.disabled = false; }
});
$('vote')?.addEventListener('submit', async e => {
  e.preventDefault();
  if (sending || audienceUsed >= audienceLimit) return;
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
$('check-word-limit')?.addEventListener('click', join);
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
  if (managerReady) { $('link-row').hidden = false; $('limit-edit').value = snapshot?.wordLimit ?? 3; moderationView(); }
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
$('management')?.addEventListener('close', () => { managerMode('gate'); if (!$('stage').hidden) status(); });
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
$('limit-management')?.addEventListener('submit', async e => {
  e.preventDefault();
  if (!managerReady || mutating) return;
  const wordLimit = $('limit-edit').valueAsNumber;
  if (!validWordLimit(wordLimit)) { status(errors.LIMIT); return; }
  const button = e.currentTarget.querySelector('button');
  button.disabled = true;
  try { await change('setWordLimit', {wordLimit}, 'מכסת המילים עודכנה.'); }
  finally { button.disabled = false; }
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
