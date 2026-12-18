const LIMIT = Object.freeze({ rooms: 16, responses: 200, defaultWords: 3, hours: 24, word: 28, prompt: 80 });
const ID = /^[a-f0-9]{24}$/;
const SECRET = /^[a-f0-9]{48}$/;
const NONCE = /^[a-f0-9]{32}$/;
const SAFE_PATH = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.github\.io$/;

function doGet(e) {
  const nonce = (e && e.parameter && e.parameter.nonce) || '';
  const origin = PropertiesService.getScriptProperties().getProperty('PAGES_ORIGIN');
  if (!NONCE.test(nonce) || !validOrigin_(origin)) {
    return HtmlService.createHtmlOutput('Word Cloud bridge');
  }
  const t = HtmlService.createTemplateFromFile('Bridge');
  t.origin = origin;
  t.nonce = nonce;
  return t.evaluate().setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function validOrigin_(origin) {
  return typeof origin === 'string' && origin.startsWith('https://') && SAFE_PATH.test(origin.slice(8));
}

// The only publicly callable RPC. Treat callers as untrusted, including calls not coming from our UI.
function cloudRequest(op, args) {
  try {
    if (!args || typeof args !== 'object' || Array.isArray(args)) return fail_('INVALID');
    const globalOp = ['sessions','manageUnlock','manageCheck'].includes(op);
    if (!['join','read','vote','create','unlock','close','remove','setWordLimit','deleteSession','export','sessions','manageUnlock','manageCheck'].includes(op) ||
        (!globalOp && (typeof args.room !== 'string' || !ID.test(args.room)))) return fail_('INVALID');
    const publicOp = op === 'join' || op === 'vote';
    const props = PropertiesService.getScriptProperties();
    const key = props.getProperty('HOST_KEY');
    if (!SECRET.test(key || '')) return fail_('SETUP');
    if (op === 'manageUnlock') {
      return sameSecret_(args.key,key) ? {ok:true,manager:managerGrant_(key)} : fail_('HOST');
    }
    if (['sessions','manageCheck','close','remove','setWordLimit','deleteSession','export'].includes(op) && !managerAllowed_(args.manager,key)) return fail_('MANAGER_AUTH');
    if (op === 'manageCheck') return {ok:true};
    if (op === 'sessions') return {ok:true,sessions:listSessions_(rooms_(props),Date.now())};
    if (op === 'create') {
      if (!sameSecret_(args.key, key)) return fail_('HOST');
      if (typeof args.join !== 'string' || !ID.test(args.join) || args.join === args.room) return fail_('INVALID');
      if (!cleanPrompt_(args.prompt)) return fail_('PROMPT');
    }
    if ((op === 'setWordLimit' || (op === 'create' && args.wordLimit !== undefined)) && !validLimit_(args.wordLimit)) return fail_('LIMIT');
    if (op === 'create' || op === 'unlock') {
      if (!cleanPassword_(args.password)) return fail_('PASSWORD_FORMAT');
    }
    if (op === 'vote' && (!validVoter_(args.voter) || !cleanWord_(args.word))) return fail_('WORD');
    const slot = args.slot === undefined ? 1 : args.slot; // Accept older Pages tabs, which only send one word.
    if (op === 'vote' && (!Number.isInteger(slot) || slot < 1 || slot > LIMIT.responses)) return fail_('PARTICIPANT_LIMIT');
    if (op === 'remove' && !cleanWord_(args.word)) return fail_('WORD');
    if (['read','close','remove','setWordLimit','export'].includes(op) && (typeof args.grant !== 'string' || !/^[a-f0-9]{64}$/.test(args.grant))) return fail_('AUTH');
    const id = rooms_(props);
    if (op === 'join' || op === 'read' || op === 'export') {
      const sheet = id;
      if (!sheet) return fail_('SETUP');
      const found = op === 'read' ? displayRoom_(sheet, args.room) : locate_(sheet, args.room, Date.now(), publicOp);
      if (found.busy) return fail_('BUSY');
      if (!found.index) return fail_('ROOM');
      if (op !== 'join' && !allowed_(args, found.room, key)) return fail_('AUTH');
      const data = publicRoom_(found.room, op !== 'join');
      if (op === 'join' && validVoter_(args.voter)) data.used = voterWords_(found.room, voterKey_(args.voter)).length;
      return data;
    }
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(2500)) return fail_('BUSY');
    try {
      const now = Date.now();
      const sheet = op === 'create' ? (rooms_(props) || makeSheet_(props)) : id;
      if (!sheet) return fail_('SETUP');
      const found = locate_(sheet, args.room, now, publicOp, op === 'deleteSession');
      if (op === 'create') {
        const pass = sign_('password:' + args.room + ':' + cleanPassword_(args.password), key);
        if (found.index) {
          return found.room.pass === pass && found.room.join === args.join && wordLimit_(found.room) === (args.wordLimit ?? LIMIT.defaultWords)
            ? {ok: true, grant: grant_(args.room, found.room, key), manager: managerGrant_(key)} : fail_('INVALID');
        }
        if (!found.free) return fail_('ROOM_LIMIT');
        if (locate_(sheet, args.join, now, true).index) return fail_('INVALID');
        const room = { prompt: cleanPrompt_(args.prompt), pass, join: args.join, closes: now + 3600000 * LIMIT.hours, closed: false, entries: [], removed: [], wordLimit: args.wordLimit ?? LIMIT.defaultWords };
        write_(sheet, found.free, args.room, room);
        return {ok: true, grant: grant_(args.room, room, key), manager: managerGrant_(key)};
      }
      if (op === 'deleteSession') {
        // Clear both cells under the same lock as writes, so a concurrent vote cannot restore the room.
        // A retry after success is safe. Google Sheets version history is outside the app's control.
        if (found.index) {
          CacheService.getScriptCache().remove(displayCacheKey_(sheet, found.id));
          writeCells_(sheet, 'Rooms!A' + found.index + ':B' + found.index, [['', '']]);
        }
        return {ok:true};
      }
      if (!found.index) return fail_('ROOM');
      const room = found.room;
      if (op === 'unlock') {
        const cache = CacheService.getScriptCache();
        const rateKey = 'unlock:' + args.room + ':' + Math.floor(now / 60000);
        const failed = Number(cache.get(rateKey)) || 0;
        if (failed >= 5) return fail_('AUTH_RATE');
        const attempt = sign_('password:' + args.room + ':' + cleanPassword_(args.password), key);
        if (!sameSecret_(attempt, room.pass)) {
          cache.put(rateKey, String(failed + 1), 60);
          return fail_('AUTH');
        }
        return {ok: true, grant: grant_(args.room, room, key)};
      }
      if (op === 'close' || op === 'remove' || op === 'setWordLimit') {
        if (!allowed_(args, room, key)) return fail_('AUTH');
        if (op === 'close' && !room.closed) {
          room.closed = true;
          write_(sheet, found.index, found.id, room);
        }
        if (op === 'setWordLimit' && args.wordLimit !== wordLimit_(room)) {
          room.wordLimit = args.wordLimit;
          write_(sheet, found.index, found.id, room);
        }
        if (op === 'remove') {
          const word = cleanWord_(args.word);
          if (room.entries.some(e => e[1] === word)) {
            room.removed.push(wordKey_(found.id, word, key));
            room.entries = room.entries.map(([v, w]) => [v, w === word ? '' : w]);
            write_(sheet, found.index, found.id, room);
          }
        }
        return publicRoom_(room, true);
      }
      const word = cleanWord_(args.word);
      if (room.removed.includes(wordKey_(found.id, word, key))) return fail_('REMOVED');
      const voter = voterKey_(args.voter);
      const prior = voterWords_(room, voter);
      if (slot <= prior.length) return prior[slot - 1][1] === word ? voteResult_(room, prior.length) : fail_('ALREADY');
      if (prior.length >= wordLimit_(room) || slot > wordLimit_(room)) return fail_('PARTICIPANT_LIMIT');
      if (slot !== prior.length + 1) return fail_('SLOT');
      if (room.closed) return fail_('CLOSED');
      if (room.entries.length >= LIMIT.responses) return fail_('FULL');
      room.entries.push([voter, word]);
      write_(sheet, found.index, found.id, room);
      return voteResult_(room, prior.length + 1);
    } finally { lock.releaseLock(); }
  } catch (_) { return fail_('ERROR'); }
}

function validVoter_(value) { return typeof value === 'string' && ID.test(value); }
function voterKey_(value) { return hash_(value).slice(0, 24); }
// Removed words retain an empty slot, so deletion cannot reset a participant's allowance.
function voterWords_(room, voter) { return room.entries.filter(e => e[0] === voter); }
function validLimit_(n) { return Number.isInteger(n) && n >= 1 && n <= LIMIT.responses; }
function wordLimit_(room) { return validLimit_(room.wordLimit) ? room.wordLimit : LIMIT.defaultWords; }
function voteResult_(room, used) { return {ok: true, used, wordLimit: wordLimit_(room), full: room.entries.length >= LIMIT.responses, closed: room.closed}; }

function cleanPassword_(value) {
  if (typeof value !== 'string' || value.length > 128) return '';
  const password = value.normalize('NFC').trim();
  return password.length >= 6 && password.length <= 64 && !/[\p{Cc}\p{Cf}]/u.test(password) ? password : '';
}

const MANAGER_TTL = 60 * 60 * 1000;
function managerGrant_(key) {
  const expiry = Date.now() + MANAGER_TTL;
  return `${expiry}.${sign_('manager:' + expiry,key)}`;
}
function managerAllowed_(value,key) {
  const parts = typeof value === 'string' ? /^(\d{13})\.([a-f0-9]{64})$/.exec(value) : null;
  if (!parts) return false;
  const now = Date.now();
  const expires = Number(parts[1]);
  return expires > now && expires <= now + MANAGER_TTL && sameSecret_(parts[2],sign_('manager:' + parts[1],key));
}

function allowed_(args, room, key) { return sameSecret_(args.grant, grant_(args.room, room, key)); }
function grant_(id, room, key) { return sign_('display:' + id + ':' + room.closes + ':' + room.pass, key); }
function wordKey_(id, word, key) { return sign_('removed:' + id + ':' + word, key).slice(0, 24); }
function sign_(text, key) { return hex_(Utilities.computeHmacSha256Signature(text, key)); }

function rooms_(props) {
  const id = props.getProperty('APP_SPREADSHEET_ID');
  return id && /^[A-Za-z0-9_-]{15,160}$/.test(id) ? id : '';
}

function makeSheet_(props) {
  // Called only under the script lock after verifying HOST_KEY. drive.file covers
  // this app-created file; a pre-existing spreadsheet will not be claimed.
  const sheet = Sheets.Spreadsheets.create({
    properties: { title: 'Word Cloud Responses (app-managed)' },
    sheets: [{ properties: { title: 'Rooms', gridProperties: { rowCount: 40, columnCount: 4, frozenRowCount: 1 } } }]
  });
  const id = sheet.spreadsheetId;
  props.setProperty('APP_SPREADSHEET_ID', id);
  props.deleteProperty('SPREADSHEET_ID'); // Retire the earlier, unused standalone-sheet setting.
  writeCells_(id, 'Rooms!A1:B1', [['Room ID','Room data']]);
  return id;
}

function writeCells_(sheet, range, values) {
  Sheets.Spreadsheets.Values.update({values}, sheet, range, {valueInputOption: 'RAW'});
}

function roomRows_(sheet) { return Sheets.Spreadsheets.Values.get(sheet, 'Rooms!A2:B' + (LIMIT.rooms + 1)).values || []; }

function listSessions_(sheet, now) {
  if (!sheet) return [];
  const result = [];
  for (const [key,payload] of roomRows_(sheet)) {
    if (!key || !payload || !key.startsWith('r_') || !ID.test(key.slice(2))) continue;
    const room = JSON.parse(payload);
    if (room.closes > now) result.push({id:key.slice(2), prompt:room.prompt, closed:room.closed, expires:room.closes});
  }
  return result.sort((a,b) => Number(a.closed) - Number(b.closed) || b.expires - a.expires);
}

function displayCacheKey_(sheet, id) { return `display-v1:${sheet}:${id}`; }
function displayRoom_(sheet, id) {
  const cache = CacheService.getScriptCache();
  const cacheKey = displayCacheKey_(sheet, id);
  const cached = () => {
    const raw = cache.get(cacheKey);
    if (raw) {
      const room = JSON.parse(raw);
      if (room.closes > Date.now()) return {index:1,room};
    }
    return null;
  };
  const hit = cached();
  if (hit) return hit;
  // A cache miss is serialized with mutations so it can't reinstall data after a deletion.
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(2500)) return {busy:true};
  try {
    const shared = cached();
    if (shared) return shared;
    const found = locate_(sheet, id, Date.now(), false);
    if (found.index) cache.put(cacheKey, JSON.stringify(found.room), 30);
    return found;
  } finally { lock.releaseLock(); }
}

function locate_(sheet, id, now, audience, includeExpired = false) {
  const slots = roomRows_(sheet);
  let firstFree = 0;
  for (let i = 0; i < slots.length; i++) {
    const [key, payload] = slots[i];
    if (!key && !payload) { if (!firstFree) firstFree = i + 2; continue; }
    const room = JSON.parse(payload);
    if (room.closes <= now && !(includeExpired && key === 'r_' + id)) { if (!firstFree) firstFree = i + 2; continue; }
    if (audience ? room.join === id : key === 'r_' + id) return { index: i + 2, room, free: firstFree, id: key.slice(2) };
  }
  return { index: 0, free: firstFree || (slots.length < LIMIT.rooms ? slots.length + 2 : 0) };
}

function write_(sheet, row, id, room) {
  // Fixed prefix and JSON object ensure neither cell can begin with a Sheets formula.
  const cache = CacheService.getScriptCache(), cacheKey = displayCacheKey_(sheet, id);
  cache.remove(cacheKey);
  const data = JSON.stringify(room);
  writeCells_(sheet, 'Rooms!A' + row + ':B' + row, [['r_' + id, data]]);
  try { cache.put(cacheKey, data, 30); } catch (_) { /* Sheet is authoritative; next display can rebuild the cache. */ }
}

function publicRoom_(room, showWords) {
  const out = { ok: true, prompt: room.prompt, wordLimit: wordLimit_(room), closed: room.closed, full: room.entries.length >= LIMIT.responses };
  if (showWords) {
    const counts = new Map();
    out.join = room.join;
    out.total = 0;
    for (const [, word] of room.entries) { if (word) { counts.set(word, 1 + (counts.get(word) || 0)); out.total++; } }
    out.words = Array.from(counts, ([word, count]) => ({ word, count })).sort((a, b) => b.count - a.count || a.word.localeCompare(b.word));
  }
  return out;
}

function cleanWord_(value) {
  if (typeof value !== 'string' || value.length > 100) return '';
  const word = value.normalize('NFKC').trim().replace(/ +/g, ' ').toLocaleLowerCase('en');
  return Array.from(word).length <= LIMIT.word && /^[\p{L}\p{N}][\p{L}\p{N}\p{M} '’״׳-]*$/u.test(word) ? word : '';
}

function cleanPrompt_(value) {
  if (typeof value !== 'string' || value.length > 180) return '';
  const text = value.normalize('NFC').trim();
  return text && Array.from(text).length <= LIMIT.prompt && !/[\p{Cc}\p{Cf}]/u.test(text) ? text : '';
}

function hash_(text) {
  return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text));
}
function hex_(bytes) { return bytes.map(b => (b & 255).toString(16).padStart(2, '0')).join(''); }

function sameSecret_(a, b) {
  if (typeof a !== 'string' || a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < b.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

function fail_(code) { return { ok: false, code }; }
