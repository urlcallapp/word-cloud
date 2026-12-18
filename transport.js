export const randomHex = bytes => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), b => b.toString(16).padStart(2, '0')).join('');
export function scriptEndpoint(raw) {
  const url = new URL(raw);
  if (url.origin !== 'https://script.google.com' || !/^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url.pathname) || url.search || url.hash || url.username || url.password) throw Error('SETUP');
  return url;
}
export function bridgeOrigin(raw) {
  try {
    const u = new URL(raw);
    return u.origin === raw && u.protocol === 'https:' && !u.port && (u.hostname === 'script.google.com' || u.hostname === 'script.googleusercontent.com' || /^[\w-]+-script\.googleusercontent\.com$/.test(u.hostname));
  } catch { return false; }
}
export function connect(raw) {
  const url = scriptEndpoint(raw);
  const nonce = randomHex(16);
  url.searchParams.set('nonce', nonce);
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.title = 'Google Apps Script connection';
  frame.referrerPolicy = 'no-referrer';
  const pending = new Map();
  let source, origin, resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const timeout = setTimeout(() => { window.removeEventListener('message', receive); frame.remove(); rejectReady(Error('CONNECT')); }, 14000);
  function receive(event) {
    const m = event.data;
    if (!m || m.nonce !== nonce) return;
    if (!source && m.type === 'cloud:ready' && event.source && bridgeOrigin(event.origin)) {
      source = event.source;
      origin = event.origin;
      clearTimeout(timeout);
      resolveReady();
      return;
    }
    // WebKit can hand back different WindowProxy wrappers for the same nested Google frame.
    // Authenticate by the pinned origin, private per-connection nonce (above), and pending request ID.
    if (!event.source || event.origin !== origin || m.type !== 'cloud:response') return;
    const waiter = pending.get(m.id);
    if (waiter) {
      pending.delete(m.id);
      clearTimeout(waiter.timer);
      waiter.resolve(m.result);
    }
  }
  window.addEventListener('message', receive);
  frame.src = url.href;
  document.body.append(frame);
  return {
    ready,
    async request(op, args) {
      await ready;
      const id = randomHex(12);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(Error('CONNECT')); }, 12000);
        pending.set(id, { resolve, timer });
        source.postMessage({ type: 'cloud:request', nonce, id, op, args }, origin);
      });
    }
  };
}
