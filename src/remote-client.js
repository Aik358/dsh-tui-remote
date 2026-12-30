// Self-contained Remote transport client for the dsh-tui 'reflect' backend.
// Uses only Node built-ins + ws; reads ~/.dsh/.credentials.yaml in memory to sign the official browser-session cookie.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

import { resolveActiveConfig } from './config.js';
const require = createRequire(import.meta.url);
const WS_URL = 'ws://127.0.0.1:19387/api/remote.mux';
const DEFAULT_BASE = 'http://127.0.0.1:19387';

export const REFLECT_BACKEND_ID = 'reflect';
export const REMOTE_MUX_PATH = '/api/remote.mux';
export const EVENTS_ENDPOINT = '$events';
export const EVENTS_PAYLOAD = { args: {} };

function loadWs() {
  try { return require('ws'); } catch { /* fall through */ }
  // Fallback resolution via standard Node package resolution from host home / profile locations
  // (zero hardcoded machine-specific paths).
  const bases = [];
  try { const cfg = resolveActiveConfig(); if (cfg.packageDir) bases.push(cfg.packageDir); } catch {}
  const dshHomes = [process.env.DSH_HOME, path.join(os.homedir(), '.dsh')].filter(Boolean);
  for (const h of dshHomes) {
    bases.push(path.join(h, 'profiles', 'dsh-tui'));
    bases.push(h);
  }
  for (const seg of String(process.env.PATH || process.env.Path || '').split(path.delimiter)) {
    if (!seg) continue;
    bases.push(seg);
    if (path.basename(seg).toLowerCase() === '.bin') bases.push(path.dirname(seg));
  }
  const seen = new Set();
  for (const b of bases) {
    try {
      const key = path.resolve(b);
      if (seen.has(key)) continue;
      seen.add(key);
      return createRequire(path.join(key, 'package.json'))('ws');
    } catch { /* next */ }
  }
  throw new Error('dsh-tui-reflect: ws module not found. Run `npm install` in dsh-tui-reflect-backend (it declares dependencies.ws), or install `ws` globally.');
}

export function toBase64Url(buf) {
  return Buffer.from(buf).toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
}

/** Read the 32-byte browser-session signing secret from ~/.dsh/.credentials.yaml (in memory only). */
export function readBrowserSessionSecret(dshHome) {
  // Candidate credential homes: explicit override, DSH_HOME, then the user's real ~/.dsh.
  // An isolated dsh-tui profile can use its own DSH_HOME without a copy of the Desktop Host credentials.
  const homes = [];
  if (dshHome) homes.push(dshHome);
  const override = process.env.DSH_TUI_REFLECT_CRED_HOME;
  if (override) homes.push(override);
  if (process.env.DSH_HOME) homes.push(process.env.DSH_HOME);
  homes.push(path.join(os.homedir(), '.dsh'));
  const seen = new Set();
  for (const home of homes) {
    if (!home || seen.has(home)) continue;
    seen.add(home);
    const file = path.join(home, '.credentials.yaml');
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    const at = text.indexOf('client-connection/browser-session');
    if (at < 0) continue;
    const seg = text.slice(at, at + 800);
    const m = /secret:\s*([A-Za-z0-9_-]{20,})/.exec(seg);
    if (!m) continue;
    const raw = m[1].replaceAll('-', '+').replaceAll('_', '/');
    const secret = Buffer.from(raw, 'base64');
    if (secret.length !== 32) throw new Error('dsh-tui-reflect: unexpected browser-session secret length');
    return secret;
  }
  throw new Error('dsh-tui-reflect: client-connection/browser-session credentials not found (checked ' + [...seen].map(h => path.join(h, '.credentials.yaml')).join('; ') + ')');
}

export function authorityOf(baseUrl) {
  const u = new URL(baseUrl);
  return u.protocol === 'https:' ? u.origin : u.host;
}

/** Mint the official dsh-auth-<sha256(authority)> session cookie (same algorithm as the token plugin). */
export function mintBrowserSessionCookie(secret, baseUrl, options = {}) {
  const authority = authorityOf(baseUrl);
  const now = options.now ?? Date.now();
  const ttlMs = (options.maxAgeDays ?? 30) * 24 * 3600 * 1000;
  const payload = { version: 1, authority, issuedAt: now, expiresAt: now + ttlMs };
  const name = 'dsh-auth-' + toBase64Url(createHash('sha256').update(authority).digest());
  const body = toBase64Url(Buffer.from(JSON.stringify(payload), 'utf8'));
  const sig = toBase64Url(createHmac('sha256', secret).update(body).digest());
  const value = 'v1.' + body + '.' + sig;
  return { name, value, header: name + '=' + value, authority, expiresAt: payload.expiresAt };
}

export function redactSecrets(text, secrets = []) {
  let out = String(text ?? '');
  for (const s of secrets) { if (s && out.includes(s)) out = out.split(s).join('<redacted>'); }
  out = out.replace(/token=[A-Za-z0-9_\-]+/g, 'token=<redacted>');
  out = out.replace(/dsh-auth-[A-Za-z0-9_\-]+=[^;\s]+/g, 'dsh-auth-*=<redacted>');
  return out;
}

export function resolveTarget(options = {}) {
  // Priority: explicit options.baseUrl > env DSH_TUI_REFLECT_URL / DSH_TUI_REMOTE_URL > saved config file > default.
  const saved = resolveActiveConfig(options.configFile ? { baseUrl: options.baseUrl || undefined } : {}, options.configFile ? { file: options.configFile } : {});
  const configured = options.baseUrl || process.env.DSH_TUI_REFLECT_URL || process.env.DSH_TUI_REMOTE_URL;
  const baseUrl = String(configured || saved.baseUrl || DEFAULT_BASE).replace(/\/+$/, '');
  return {
    baseUrl,
    muxUrl: baseUrl.replace(/^http/, 'ws') + REMOTE_MUX_PATH,
    source: options.baseUrl ? 'option' : (configured ? 'env' : 'config'),
    credHome: options.dshHome || saved.credHome || undefined,
    timeoutMs: Number(options.timeoutMs || saved.timeoutMs || 30000) || 30000,
  };
}

const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

export class MuxStream {
  constructor(streamId, endpoint, state, sendEnd, onClosed) {
    this.streamId = streamId; this.endpoint = endpoint; this.state = state; this.sendEnd = sendEnd; this.onClosed = onClosed;
    this.ready = undefined;
  }
  next(timeoutMs) {
    return new Promise((resolve, reject) => {
      const state = this.state;
      if (state.queue.length > 0) { resolve(state.queue.shift()); return; }
      if (state.closed) { resolve(null); return; }
      let timer;
      const waiter = (frame) => { if (timer) clearTimeout(timer); resolve(frame); };
      state.waiters.push(waiter);
      if (timeoutMs !== undefined && timeoutMs > 0) {
        timer = setTimeout(() => {
          const i = state.waiters.indexOf(waiter); if (i >= 0) state.waiters.splice(i, 1);
          reject(new Error('mux stream timeout after ' + timeoutMs + 'ms on ' + this.endpoint));
        }, timeoutMs);
        timer.unref?.();
      }
    });
  }
  async *frames(timeoutMs) { for (;;) { const f = await this.next(timeoutMs); if (f === null) return; yield f; } }
  close() { if (this.state.closed && this.state.cancelSent) return; this.state.cancelSent = true; this.state.closed = true; try { this.sendEnd(this.streamId); } catch { /* socket gone */ } this.onClosed(this.streamId); }
}

export class ReflectConnection {
  constructor(opts) {
    this.muxUrl = opts.muxUrl;
    this.baseUrl = opts.baseUrl || opts.muxUrl.replace(/^ws/, 'http').replace(REMOTE_MUX_PATH, '');
    this.cookie = opts.cookie;
    this.secrets = opts.secrets || [];
    this.socket = undefined;
    this.streams = new Map();
    this.closedInfo = undefined;
    this.closedResolvers = [];
    this.rpcTimeoutMs = opts.rpcTimeoutMs ?? 30000;
  }
  get connected() { return this.socket !== undefined; }
  async connect() {
    if (this._connecting) return this._connecting;
    this._connecting = this._doConnect().finally(() => { this._connecting = null; });
    return this._connecting;
  }
  async _doConnect() {
    // Before opening a fresh socket, finish any leftover streams from a dead socket so nothing leaks.
    for (const st of this.streams.values()) this.finishStream(st);
    this.streams.clear();
    if (this.socket && this.socket.readyState === 1) return;
    if (this.userClosed) throw new Error('reflect connection closed by caller');
    // Unexpected socket close: allow reconnect by resetting socket + closedInfo
    const WebSocket = loadWs();
    const socket = new WebSocket(this.muxUrl, { headers: { Cookie: this.cookie } });
    this.socket = socket;
    await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (err) => {
        if (settled) return; settled = true; clearTimeout(timer);
        socket.off('open', onOpen); socket.off('error', onError); socket.off('close', onClose);
        if (err) { this.socket = undefined; this.closedInfo = { code: 1006, reason: err.message }; reject(err); } else resolve();
      };
      const onOpen = () => finish();
      const onError = (e) => finish(new Error('mux socket error: ' + redactSecrets(e?.message || e, [this.cookie, ...this.secrets])));
      const onClose = (code) => finish(new Error('mux closed before open: code ' + code));
      const timer = setTimeout(() => { try { socket.terminate(); } catch {} finish(new Error('mux handshake timed out')); }, 10000);
      timer.unref?.();
      socket.once('open', onOpen); socket.once('error', onError); socket.once('close', onClose);
    });
    socket.on('message', (data) => this.onMessage(socket, data));
    socket.on('error', () => {});
    socket.on('close', (code) => {
      if (socket !== this.socket) return; // stale socket event: must not tear down a newer connection or its streams
      if (this.userClosed) this.closedInfo = { code }; this.socket = undefined;
      for (const st of this.streams.values()) this.finishStream(st);
      this.streams.clear();
      const rs = this.closedResolvers; this.closedResolvers = []; for (const r of rs) r();
    });
  }
  onMessage(socket, data) {
    if (socket !== this.socket) return;
    let frame; try { frame = JSON.parse(Buffer.isBuffer(data) ? data.toString('utf8') : String(data)); } catch { return; }
    if (!isRecord(frame) || typeof frame.streamId !== 'string') return;
    const st = this.streams.get(frame.streamId); if (!st) return;
    if (frame.type === 'item' || frame.type === 'end' || frame.type === 'error') {
      st.queue.push(frame);
      if (frame.type === 'end' || frame.type === 'error') { st.closed = true; st.queue.push(null); }
      const ws = st.waiters; st.waiters = [];
      for (const w of ws) { const n = st.queue.shift(); w(n === undefined ? null : n); }
      if ((frame.type === 'end' || frame.type === 'error') && st.queue.length === 0) st.queue.push(null);
    }
  }
  finishStream(st) { st.closed = true; st.queue.push(null); const ws = st.waiters; st.waiters = []; for (const w of ws) w(null); }
  sendFrame(frame) {
    if (!this.socket) throw new Error('mux socket is not open');
    this.socket.send(JSON.stringify(frame));
  }
  async openStream(endpoint, payload, options = {}) {
    if (!this.socket) await this.connect();
    const streamId = randomUUID();
    const state = { queue: [], waiters: [], closed: false, streamId, cancelSent: false };
    this.streams.set(streamId, state);
    const sendEnd = (id) => { if (this.socket) { try { this.sendFrame({ type: 'cancel', streamId: id }); } catch { /* closing */ } } };
    const onClosed = (id) => { const ex = this.streams.get(id); if (ex) { this.finishStream(ex); this.streams.delete(id); } };
    const stream = new MuxStream(streamId, endpoint, state, sendEnd, onClosed);
    this.sendFrame({ type: 'open', streamId, endpoint, payload });
    const waitForReady = options.waitForReady ?? (endpoint === EVENTS_ENDPOINT);
    if (waitForReady) {
      const first = await stream.next(options.timeoutMs ?? 10000);
      if (!first || first.type === 'error' || first.type !== 'item' || !isRecord(first.value) || first.value.type !== 'ready') {
        this.streams.delete(streamId);
        throw new Error('stream ' + endpoint + ' did not yield ready (got ' + (first && first.type) + ')');
      }
      stream.ready = first.value;
    }
    return stream;
  }
  async callRpc(endpoint, payload, options = {}) {
    const rpcId = randomUUID();
    const body = { type: 'client-request', rpcId, method: endpoint, payload };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? this.rpcTimeoutMs);
    timer.unref?.();
    let response;
    try {
      response = await fetch(this.baseUrl + '/api/' + endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', Cookie: this.cookie },
        body: JSON.stringify(body), signal: controller.signal,
      });
    } catch (e) { clearTimeout(timer); throw new Error('rpc ' + endpoint + ' failed: ' + redactSecrets(e?.message || e, [this.cookie, ...this.secrets])); }
    clearTimeout(timer);
    if (!response.ok) { try { await response.body?.cancel(); } catch {} throw new Error('rpc ' + endpoint + ' HTTP ' + response.status); }
    const env = await response.json();
    if (!isRecord(env) || env.type !== 'server-response' || env.rpcId !== rpcId || !isRecord(env.result)) throw new Error('rpc ' + endpoint + ': invalid response envelope');
    if (env.result.ok === true) return env.result.value;
    const err = env.result.error || {};
    const e = new Error('rpc ' + endpoint + ' failed: ' + (err.code || '?') + ' ' + (err.message || ''));
    e.code = err.code; e.details = err.details; throw e;
  }
  async close() {
    this.userClosed = true;
    for (const st of this.streams.values()) { try { st.cancelSent = true; if (this.socket) this.socket.send(JSON.stringify({ type: 'cancel', streamId: st.streamId || '' })); } catch {} this.finishStream(st); } this.streams.clear();
    const socket = this.socket; if (!socket) return;
    await new Promise((resolve) => {
      const timer = setTimeout(() => { try { socket.terminate(); } catch {} resolve(); }, 800); timer.unref?.();
      this.closedResolvers.push(() => { clearTimeout(timer); resolve(); });
      try { socket.close(1000); } catch { clearTimeout(timer); resolve(); }
    });
  }
}

export async function openReflectConnection(options = {}) {
  const target = resolveTarget(options);
  let cookie = options.cookie; let secret;
  if (!cookie) { secret = readBrowserSessionSecret(target.credHome || options.dshHome); const c = mintBrowserSessionCookie(secret, target.baseUrl); cookie = c.header; }
  const conn = new ReflectConnection({ muxUrl: target.muxUrl, baseUrl: target.baseUrl, cookie, secrets: [cookie, ...(secret ? [secret.toString('base64url')] : [])] });
  await conn.connect();
  return conn;
}
