// Entry for the dsh-tui 'reflect' third-party backend bundle.
// The dsh-tui host loads this module lazily on the first session selecting the backend; nothing runs at import time (except lazy getters).
import fs from 'node:fs';
import path from 'node:path';
import { openReflectConnection, resolveTarget } from './src/remote-client.js';
import { ReflectEvents } from './src/backend-events.js';
import { createReflectBackend } from './src/session.js';

let pool = null;
let poolCloses = 0;

export async function closeReflectPool() {
  poolCloses += 1;
  if (pool) {
    try { pool.events.close(); } catch { /* ignore */ }
    try { await pool.conn.close(); } catch { /* ignore */ }
    pool = null;
  }
}
export function reflectPoolCloseCount() { return poolCloses; }

async function ensurePool(host) {
  if (pool && pool.conn && pool.conn.connected) return pool;
  const target = resolveTarget({});
  const conn = await openReflectConnection({ baseUrl: target.baseUrl });
  const ev = new ReflectEvents(conn, { debug: (m) => { try { host && host.debug && host.debug('reflect: ' + m); } catch {} } });
  await ev.connect();
  const core = createReflectBackend({ conn, events: ev });
  pool = { conn, events: ev, target, core };
  return pool;
}

// Static launch contract: must exist before any session opens (prepareBackendStartup reads it).
const launch = {
  sessionPrefs(host) {
    let last;
    let loaded = false;
    const file = host && host.dataDir ? path.join(host.dataDir, 'reflect-session.json') : undefined;
    const read = () => { if (!loaded) { loaded = true; if (file) { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (typeof j.lastSession === 'string') last = j.lastSession; } catch {} } } };
    const write = () => { if (!file) return; try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ lastSession: last ?? null })); } catch {} };
    return {
      lastSession() { read(); return last; },
      setLastSession(id) { read(); last = id; write(); },
      touch(id) { read(); last = id; write(); },
      forget(id) { read(); if (last === id) { last = undefined; write(); } },
    };
  },
  resumeCommand(sessionId) { return 'dsh-tui --backend reflect --resume ' + sessionId; },
};

// Static catalog: lazily opens the connection pool when a session browser lists.
const catalog = {
  async list(scope) {
    const p = await ensurePool(undefined);
    return await p.core.catalog.list(scope);
  },
  async info(sessionId) {
    const p = await ensurePool(undefined);
    return await p.core.catalog.info(sessionId);
  },
  snapshotKey() { return undefined; },
};

export const backend = {
  id: 'reflect',
  descriptor: { label: 'Reflect (Remote DSH Host)' },
  async detect(host) {
    try {
      const target = resolveTarget({});
      const r = await fetch(target.baseUrl + '/', { redirect: 'manual', signal: AbortSignal.timeout(3000) });
      if (r.status === 200 || r.status === 302 || r.status === 303) return { installed: true, auth: 'ok', status: 'ready', hint: 'Remote DSH Host at ' + target.baseUrl + ' · 输入 /reflect list 查看路径/版本' };
      if (r.status === 401) return { installed: true, auth: 'unknown', status: 'ready', hint: 'Remote DSH Host at ' + target.baseUrl + ' 可达（HTTP 401，将通过 browser-session cookie 鉴权）' };
      return { installed: false, hint: 'Remote DSH Host at ' + target.baseUrl + ' returned HTTP ' + r.status };
    } catch (e) {
      return { installed: false, hint: 'Remote DSH Host ' + target.baseUrl + ' 不可达（运行 reflect-init 选择其它 Host 地址）' };
    }
  },
  async open(target, host) {
    const p = await ensurePool(host);
    return await p.core.backend.open(target, host);
  },
  catalog,
  launch,
};

// Default export: a Cordis plugin body that contributes no row (like the official third-party fixture).
export default function reflectBackendBundle() {}
