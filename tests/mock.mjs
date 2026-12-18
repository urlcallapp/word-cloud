import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { createHash, createHmac } from 'node:crypto';

export function setup(overrides = {}) {
  const rows = Array.from({length:17}, () => ['', '']);
  let time = Date.UTC(2026, 11, 18), allowLock = true, locked = false;
  const cache = new Map();
  let flushes = 0, writes = 0, reads = 0;
  const props = { HOST_KEY: 'a'.repeat(48), APP_SPREADSHEET_ID: 'testSheetIdentifier', PAGES_ORIGIN: 'https://owner.github.io', ...overrides };
  const template = { evaluate() { return {setXFrameOptionsMode(mode){return {origin:template.origin, nonce:template.nonce, mode};}}; } };
  const context = vm.createContext({
    Date: class extends Date { static now() { return time; } },
    PropertiesService: { getScriptProperties: () => ({ getProperty: name => props[name], setProperty: (name,value) => props[name]=value, deleteProperty: name => delete props[name] }) },
    Sheets: {Spreadsheets:{
      create(input) {
        if (!locked || input.sheets[0].properties.title!=='Rooms') throw Error('Unexpected app sheet creation');
        return {spreadsheetId:'testSheetIdentifier'};
      },
      Values:{
        get(id,range) {
          if (id!=='testSheetIdentifier'||range!=='Rooms!A2:B17') throw Error('Bad range');
          reads++;
          const data=rows.slice(1).map(r=>r[0]||r[1]?[...r]:[]);
          while(data.length&&!data.at(-1).length)data.pop();
          return {values:data};
        },
        update(body,id,range,opts) {
          const m=range.match(/^Rooms!A([1-9][0-9]*):B\1$/);
          if (!m||id!=='testSheetIdentifier'||+m[1]>17||opts.valueInputOption!=='RAW'||!locked)throw Error('Invalid write');
          writes++;flushes++;rows[+m[1]-1]=[...body.values[0]];
        }
      }
    }},
    LockService: { getScriptLock: () => ({ tryLock: () => {if (locked || !allowLock) return false; locked = true; return true;}, releaseLock: () => {locked = false;} }) },
    CacheService: { getScriptCache: () => ({get:key=>cache.get(key)?.until>time ? cache.get(key).value : null,put:(key,value,ttl)=>cache.set(key,{value,until:time+ttl*1000}),remove:key=>cache.delete(key)}) },
    Utilities: { computeHmacSha256Signature: (value,key) => Array.from(createHmac('sha256',key).update(value).digest()), DigestAlgorithm:{SHA_256: 'sha256'}, computeDigest: (alg, value) => Array.from(createHash(alg).update(value).digest()) },
    HtmlService: { XFrameOptionsMode: { ALLOWALL:'ALLOWALL' }, createHtmlOutput: message => message, createTemplateFromFile: name => { if(name !== 'Bridge') throw Error('Unexpected template'); return template; } }
  });
  vm.runInContext(readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8'), context);
  return { rows, props, context, reads:()=>reads, writes:()=>writes, flushes:()=>flushes,
    setLock: value => allowLock = value, fastForward: ms => time += ms,
    call: (...args) => JSON.parse(JSON.stringify(context.cloudRequest(...args))) };
}
