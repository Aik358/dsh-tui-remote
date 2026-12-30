// Reflect backend: an AgentSession backed by a remote DSH Host's session/follow stream,
// session/* RPCs, commands/execute, permissionPresets, models/catalog and $events (approvals/questions).
// All Remote endpoints and wire argument names are verified against the Host's typert descriptors.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createReflectTranslator, readyEvent } from './translate.js';
import { createActivityTracker } from './activity-tracker.js';
import { ReflectRpc, rpcErrorText, projectionValuesOf, modelSelectionFromValues, localTimeZone } from './rpc.js';
import { createCapabilities } from './capabilities.js';
import { resolveActiveConfig, writeConfig } from './config.js';
import { scanDshInstallations, discoverHostUrls, runInitWizard, formatStatusLine } from './init-wizard.js';
import { openReflectConnection } from './remote-client.js';

const SYNC = { replay: false, wake: 'sync' };
const FRAME = { replay: false, wake: 'frame' };
const QUIET = { replay: false, wake: 'none' };

export function createReflectBackend(options = {}) {
  let conn = options.conn;
  let events = options.events;
  let sessionsById = new Map();
  const log = options.debug || (() => {});
  const warn = options.warn || (() => {});

  function ensureConn() {
    if (!conn || !conn.connected) throw new Error('reflect backend: remote Host not connected');
    if (!events) throw new Error('reflect backend: $events not connected');
    return { conn, events };
  }

  async function refreshSessions() {
    const rpc = new ReflectRpc(conn);
    const r = await rpc.sessionList();
    const items = r && Array.isArray(r.items) ? r.items : [];
    const map = new Map(); for (const it of items) if (it && typeof it.sessionId === 'string') map.set(it.sessionId, it);
    sessionsById = map; return items;
  }

  function summaryOf(it) {
    const pv = projectionValuesOf(it);
    const titleObj = pv.title;
    const titleText = typeof titleObj === 'string' ? titleObj : (titleObj && typeof titleObj === 'object' ? (titleObj.text || titleObj.value || titleObj.title || '') : '');
    const fallback = (it.cwd ? String(it.cwd).replace(/[\\/]+$/, '').split(/[\\/]/).pop() : '') || it.sessionId;
    const title = titleText ? { text: titleText, source: 'auto' } : { text: fallback, source: 'fallback' };
    const sel = modelSelectionFromValues(pv);
    return {
      id: it.sessionId,
      backendId: 'reflect',
      kind: { kind: 'root' },
      title,
      cwd: typeof it.cwd === 'string' ? it.cwd : '',
      createdAt: typeof it.createdAt === 'number' ? it.createdAt : (Number(it.updatedAt) || Date.now()),
      updatedAt: Number(it.updatedAt) || Date.now(),
      hasPrompt: it.blank !== true,
      agentPreset: pv.agentPreset || undefined,
      model: sel.model || undefined,
      provider: sel.provider || undefined,
      branch: undefined,
      childCount: Array.isArray(pv.subagentCatalog) ? pv.subagentCatalog.length : 0,
    };
  }

  function normCwd(s) { return String(s || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase(); }

  const catalog = {
    async list(scope) {
      const items = await refreshSessions();
      const rows = items.filter((it) => !it.parentSessionId).map((it) => summaryOf(it));
      if (scope && typeof scope === 'object' && typeof scope.cwd === 'string' && scope.cwd !== '' && scope.allProjects !== true) {
        const wanted = normCwd(scope.cwd);
        return rows.filter((r) => normCwd(r.cwd) === wanted);
      }
      return rows;
    },
    async info(sessionId) {
      const items = await refreshSessions();
      const it = items.find((x) => x.sessionId === sessionId);
      return it ? summaryOf(it) : undefined;
    },
    snapshotKey() { return conn && conn.baseUrl ? 'reflect@' + conn.baseUrl : undefined; },
  };

  async function openSession(target, host) {
    const { conn: c, events: ev } = ensureConn();
    const rpc = new ReflectRpc(c);
    let sessionId;
    let summary;
    if (target.kind === 'resume') {
      sessionId = target.sessionId;
      const items = await refreshSessions();
      summary = items.find((x) => x.sessionId === sessionId);
      if (!summary) throw new Error('reflect backend: session not found: ' + sessionId);
    } else {
      const cwd = target.cwd || (host && host.cwd) || process.cwd();
      const r = await rpc.sessionCreate(cwd);
      sessionId = r && typeof r.sessionId === 'string' ? r.sessionId : undefined;
      if (!sessionId) throw new Error('reflect backend: session/create returned no sessionId');
      const items = await refreshSessions();
      summary = items.find((x) => x.sessionId === sessionId) || { sessionId, cwd, updatedAt: Date.now(), blank: true, projections: {} };
    }
    const session = createSession({
      sessionId, summary, host, conn: c, rpc, events: ev,
      log: (m) => log('[reflect:' + String(sessionId).slice(-6) + '] ' + m),
      warn, getSummary: () => sessionsById.get(sessionId),
    });
    return session;
  }

  const backend = {
    id: 'reflect',
    descriptor: { label: 'Reflect' },
    detect: async () => ({ installed: true, auth: 'ok', status: 'ready' }),
    catalog,
    open: openSession,
  };

  return { backend, catalog, refreshSessions, getSummary: (id) => sessionsById.get(id) };
}

export function createSession({ sessionId, summary, host, conn: initialConn, rpc: initialRpc, events: initialEvents, log, warn, getSummary }) {
  let conn = initialConn;
  let events = initialEvents;
  let rpc = initialRpc;
  const translator = createReflectTranslator({
    readImage: async (ref) => {
      const out = await rpc.sessionAttachment(sessionId, ref);
      return out && typeof out.data === 'string' ? Uint8Array.from(Buffer.from(out.data, 'base64')) : new Uint8Array(0);
    },
  });
  const listeners = new Set();
  let disposed = false;
  let status = 'idle';
  let lastSeq = -1;
  let header = { cwd: (summary && summary.cwd) || (host && host.cwd) || '', id: sessionId };
  let projections = projectionValuesOf(summary || {});
  let lastReadyEvent = readyEvent(summary, header);
  let historyPromise = null;
  let historyRawEvents = [];
  let followHandle = null;
  let followLoopToken = 0;
  let subscribed = false;
  let modesCache = [{ id: 'read-only', label: 'read-only' }, { id: 'workspace-write', label: 'workspace-write' }, { id: 'danger-full-access', label: 'danger-full-access' }];
  const knownChildIds = new Set(); // subagent session ids known to belong to this session
  let activityTracker = null;
  const sessionMeta = {
    provider: lastReadyEvent.provider || '',
    model: lastReadyEvent.model || '',
    effort: lastReadyEvent.effort || '',
    mode: lastReadyEvent.permissionMode || 'workspace-write',
    title: lastReadyEvent.title || '',
  };

  // Local pending mirror (clientMessageId -> { text, placement, requestId })
  const localPending = new Map();
  // Waterfall tracking: requestId -> { eventId, kind }
  const wfKeys = new Map();
  const seenCommandIds = new Set(); // commandId whose output already displayed

  function emit(batch, meta = SYNC) {
    if (disposed || !listeners.size || !batch || !batch.length) return;
    for (const l of [...listeners]) { try { l(batch, meta); } catch (e) { log('listener error: ' + (e && e.message)); } }
  }
  function setStatus(next) {
    if (disposed) return;
    const s = next === 'idle' || next === 'running' || next === 'requires-action' || next === 'disposed' ? next : 'idle';
    if (status === s) return;
    status = s;
    emit([{ type: 'session.status', status: s }], QUIET);
  }
  function recomputeStatus() {
    if (wfKeys.size > 0) { setStatus('requires-action'); return; }
    setStatus(sessionMeta.running ? 'running' : 'idle');
  }

  function pendingItemsList() {
    const out = [];
    for (const [id, v] of localPending) out.push({ id, text: v.text, placement: v.placement === 'steer' ? 'steer' : 'followup' });
    return out;
  }
  function emitPending(claimed, discarded, dropped) {
    emit([{ type: 'pending.changed', items: pendingItemsList(),
      ...(claimed && claimed.length ? { claimed } : {}),
      ...(discarded && discarded.length ? { discarded } : {}),
      ...(dropped && dropped.length ? { dropped } : {}),
    }], QUIET);
  }

  function dropLocalPending(clientMessageId, mode = 'discarded') {
    if (!localPending.has(clientMessageId)) return;
    localPending.delete(clientMessageId);
    if (mode === 'claimed') emitPending([clientMessageId]);
    else if (mode === 'dropped') emitPending(undefined, undefined, [clientMessageId]);
    else emitPending(undefined, [clientMessageId]);
  }

  // Reconcile remote inbox projection with localPending.
  function syncInboxFromProjection() {
    const inbox = projections.inbox;
    if (!inbox || typeof inbox !== 'object') return;
    const nextTurn = Array.isArray(inbox['next-turn']) ? inbox['next-turn'] : [];
    const nextStep = Array.isArray(inbox['next-step']) ? inbox['next-step'] : [];
    const all = [...nextStep, ...nextTurn];
    const remoteRpcIds = new Set();
    const remoteIds = new Set();
    for (const m of all) { if (!m || typeof m !== 'object') continue; if (m.id) remoteIds.add(String(m.id)); if (m.source && m.source.rpcId) remoteRpcIds.add(String(m.source.rpcId)); }
    const dropped = [];
    for (const [cid, v] of localPending) {
      // Only apply once remote has had a chance to know this submission (not right after prompt POST returned).
      if (Date.now() - v.createdAt < 1500) continue;
      if ((v.requestId && !remoteRpcIds.has(v.requestId))) {
        // It may already have been claimed (user/message handles claimed); only drop if not claimed yet.
        // Conservatively do not drop here; user/message drives claimed.
      }
    }
    void dropped;
  }

  // Scan subagent catalog / agentTeam to know which child agentIds belong to us
  function syncChildrenFromProjections() {
    const cat = projections.subagentCatalog;
    if (Array.isArray(cat) && activityTracker) {
      for (const c of cat) { if (c && typeof c === 'object') activityTracker.onCatalog(c); }
    }
  }

  function contextUsageFromProjections() {
    const cp = projections.contextPressure || {};
    const cb = projections.contextBreakdown || {};
    const used = Number(cp.pressureTokens || cp.projectedTokens || 0);
    const max = Number(cp.contextWindow || lastReadyEvent.contextWindow || 0) || undefined;
    const categories = [];
    if (cb.systemTokens) categories.push({ name: 'system', tokens: cb.systemTokens, kind: 'used' });
    if (cb.toolsTokens) categories.push({ name: 'tools', tokens: cb.toolsTokens, kind: 'used' });
    if (cb.messageTokens) categories.push({ name: 'messages', tokens: cb.messageTokens, kind: 'used' });
    return { used, ...(max ? { max } : {}), categories };
  }

  function applyProjectionChanges(changes) {
    if (!Array.isArray(changes)) return;
    let dirtyInbox = false;
    for (const ch of changes) {
      if (!ch || typeof ch.key !== 'string') continue;
      projections[ch.key] = ch.val;
      if (ch.key === 'inbox') dirtyInbox = true;
      if (ch.key === 'modelSelection' && ch.val) {
        const sel = ch.val.next || ch.val.lastUsed || ch.val;
        if (sel && sel.model) {
          sessionMeta.model = sel.model; if (sel.provider) sessionMeta.provider = sel.provider;
          if (sel.reasoningEffort) sessionMeta.effort = sel.reasoningEffort;
          emit([{ type: 'model.changed', model: sel.model, ...(sel.provider ? { provider: sel.provider } : {}), source: 'user' }], SYNC);
        }
        if (sel && sel.reasoningEffort) { sessionMeta.effort = sel.reasoningEffort; emit([{ type: 'effort.changed', effort: sel.reasoningEffort }], SYNC); }
      }
      if (ch.key === 'permissions' && ch.val && typeof ch.val.currentValue === 'string') {
        sessionMeta.mode = ch.val.currentValue; emit([{ type: 'mode.changed', modeId: sessionMeta.mode }], SYNC);
      }
      if (ch.key === 'contextPressure' && ch.val && typeof ch.val.contextWindow === 'number') {
        emit([{ type: 'context.capacity', contextWindow: ch.val.contextWindow }], QUIET);
      }
      if (ch.key === 'goal') emit([{ type: 'goal.change', operation: ch.val ? 'update' : 'clear', ...(ch.val ? { goal: ch.val.goal || ch.val } : {}) }], SYNC);
      if (ch.key === 'todos' && Array.isArray(ch.val)) emit([{ type: 'todo.write', items: ch.val }], SYNC);
    }
    if (dirtyInbox) syncInboxFromProjection();
  }

  function syncMetaFromProjectionValues(pv) {
    projections = { ...projections, ...pv };
    const sel = modelSelectionFromValues(pv);
    if (sel.model) sessionMeta.model = sel.model;
    if (sel.provider) sessionMeta.provider = sel.provider;
    if (sel.reasoningEffort) sessionMeta.effort = sel.reasoningEffort;
    const permObj = pv.permissions || {};
    const pm = typeof permObj === 'string' ? permObj : permObj.currentValue;
    if (pm) sessionMeta.mode = pm;
    const cp = pv.contextPressure || {};
    if (typeof cp.contextWindow === 'number') lastReadyEvent.contextWindow = cp.contextWindow;
  }

  // Process one durable session event: translate, track seq/children/turn state, claim local echo.
  function processDurableEvent(ev, meta) {
    if (!ev || typeof ev.seq !== 'number') return [];
    if (ev.seq <= lastSeq) return [];
    lastSeq = ev.seq;
    historyRawEvents.push(ev);
    const batch = [];
    if (ev.type === 'command/done' && ev.data && ev.data.commandId) {
      if (onStreamCommandDone(String(ev.data.commandId))) return [];
    }
    if (activityTracker) activityTracker.onDurableEvent(ev, { replay: false });
    if (ev.type === 'user/message') {
      const d = ev.data || {};
      const id = typeof d.id === 'string' ? d.id : undefined;
      const rpcId = d.source && typeof d.source.rpcId === 'string' ? d.source.rpcId : undefined;
      let claimedKey;
      if (rpcId !== undefined) for (const [k, v] of localPending) if (v.requestId === rpcId) { claimedKey = k; break; }
      if (claimedKey === undefined && id !== undefined && localPending.has(id)) claimedKey = id;
      // fallback: match by exact text among recent local pendings if neither id matched
      if (claimedKey === undefined) {
        const txt = (d.content || []).filter((b) => b && b.type === 'text').map((b) => b.text).join('').trim();
        if (txt) for (const [k, v] of localPending) if (v.text === txt) { claimedKey = k; break; }
      }
      if (claimedKey !== undefined) { localPending.delete(claimedKey); emitPending([claimedKey]); }
    }
    if (ev.type === 'turn/start') { sessionMeta.running = true; if (wfKeys.size === 0) setStatus('running'); }
    if (ev.type === 'turn/end') { sessionMeta.running = false; setStatus('idle'); emit([{ type: 'context.usage', ...contextUsageFromProjections() }], QUIET); }
    if (ev.type === 'tool/call' && ev.data && ev.data.callId) { openCallIds.add(String(ev.data.callId)); if (openCallIds.size > 4000) openCallIds.delete(openCallIds.values().next().value); }
    if (ev.type === 'tool/result' && ev.data) { const cid = ev.data.message?.source?.callId; if (cid) openCallIds.delete(String(cid)); }
    const tr = translator.translateEvent(ev);
    if (tr && tr.length) batch.push(...tr);
    return batch;
  }

  // Load a passive follow snapshot to read durable records without disturbing live stream
  async function openFollowAndSnapshot(sessionKey, mode = 'unknown', activate = true, timeoutMs = 15000) {
    const address = typeof sessionKey === 'string'
      ? { kind: 'session', sessionId: sessionKey }
      : sessionKey;
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const st = await conn.openStream('session/follow', { args: { request: { address, activate, assistantStream: true } } }, { waitForReady: false, timeoutMs });
        let guard = 0;
        while (guard++ < 100) {
          const f = await st.next(timeoutMs).catch(() => null);
          if (!f) { try { st.close(); } catch {} lastErr = new Error('follow stream closed before snapshot'); break; }
          if (f.type === 'error') { try { st.close(); } catch {} lastErr = new Error('session/follow error: ' + JSON.stringify(f.error || {})); break; }
          const v = f.value;
          if (v && v.type === 'snapshot') return { st, snap: v };
        }
      } catch (e) { lastErr = e; }
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
    throw lastErr || new Error('session/follow did not yield snapshot');
  }

  async function startFollowStream() {
    if (disposed) return;
    const myToken = ++followLoopToken;
    try {
      const { st, snap } = await openFollowAndSnapshot(sessionId, 'unknown', true, 20000);
      if (disposed || myToken !== followLoopToken) { st.close(); return; }
      followHandle = st;
      translator.resetRevisionFence(); // new follow generation: stream frame revision fence must reset (audit P0-4)
      if (snap.header) { header = { cwd: snap.header.cwd || header.cwd, id: snap.header.id || sessionId }; }
      const pv = snap.projections ? (snap.projections.values || snap.projections) : {};
      syncMetaFromProjectionValues(pv);
      // Catch up any durable events after lastSeq
      const batch = [];
      for (const r of (snap.records || [])) { const ev = r && r.event; if (ev) batch.push(...processDurableEvent(ev, { replay: false })); }
      if (batch.length) emit(batch, SYNC);
      syncChildrenFromProjections();
      if (snap.assistantStream) { /* live frames continue from here */ }

      while (!disposed && myToken === followLoopToken) {
        let f;
        try { f = await st.next(); } catch (e) { log('follow next error: ' + (e && e.message)); break; }
        if (!f || myToken !== followLoopToken || disposed) break;
        if (f.type === 'error') { log('follow stream error frame: ' + JSON.stringify(f.error || {}).slice(0, 200)); break; }
        const v = f.value;
        if (!v || typeof v !== 'object') continue;
        if (v.type === 'assistant-stream' && v.frame) {
          const tr = translator.translateFrame(v.frame);
          if (tr && tr.length) emit(tr, FRAME);
        } else if (v.type === 'event' && v.event) {
          const b = processDurableEvent(v.event, { replay: false });
          if (b.length) emit(b, v.event.type === 'assistant/chunk' ? FRAME : SYNC);
        } else if (v.type === 'snapshot') {
          for (const r of (v.records || [])) { if (r && r.event) { const b = processDurableEvent(r.event, { replay: false }); if (b.length) emit(b, SYNC); } }
        }
      }
    } catch (e) {
      log('follow stream ended with error: ' + rpcErrorText(e));
    }
    followHandle = null;
    // Auto-reconnect loop while session is still alive and subscribed
    if (!disposed && subscribed && myToken === followLoopToken) {
      emit([{ type: 'notice', level: 'warning', text: '与远端 Host 的事件流连接断开，正在重连…' }], QUIET);
      setTimeout(() => { if (!disposed && subscribed) startFollowStream(); }, 2000).unref?.();
    }
  }

  // session/control stream gives live projection deltas (inbox, modelSelection, permissions, subagentCatalog, goal, userQuestions)
  let controlHandle = null;
  async function startControlStream() {
    while (!disposed) {
      try {
        controlHandle = await conn.openStream('session/control', { args: {} });
        while (!disposed) {
          const f = await controlHandle.next();
          if (!f || disposed) break;
          if (f.type === 'error') break;
          const v = f.value;
          if (!v || typeof v !== 'object') continue;
          if (v.type === 'baseline' && v.value && v.value.projections) {
            const base = v.value.projections[sessionId];
            const vals = base ? (base.values || base) : null;
            if (vals) { syncMetaFromProjectionValues(vals); syncChildrenFromProjections(); }
          } else if (v.type === 'projection' && v.sessionId === sessionId) {
            applyProjectionChanges(v.changes);
            syncChildrenFromProjections();
          }
        }
      } catch (e) { log('control stream ended: ' + rpcErrorText(e)); }
      try { controlHandle && controlHandle.close(); } catch {}
      controlHandle = null;
      if (!disposed) await new Promise((r) => setTimeout(r, 3000));
    }
  }

  // Fill model/provider defaults from Host models/catalog when session has no modelSelection yet (brand-new sessions)
  if (!sessionMeta.model) {
    rpc.modelsCatalog().then((cat) => {
      const def = cat && cat.default;
      if (!disposed && !sessionMeta.model && def && def.model) {
        sessionMeta.model = def.model;
        if (def.provider) sessionMeta.provider = def.provider;
        if (!sessionMeta.effort && def.reasoningEffort) sessionMeta.effort = def.reasoningEffort;
        lastReadyEvent.model = sessionMeta.model;
        if (sessionMeta.provider) lastReadyEvent.provider = sessionMeta.provider;
        emit([{ type: 'model.changed', model: sessionMeta.model, ...(sessionMeta.provider ? { provider: sessionMeta.provider } : {}), source: 'init' }], SYNC);
      }
    }).catch(() => {});
  }

  // Pre-warm mode catalog once
  rpc.permissionCatalog().then((c) => {
    if (Array.isArray(c?.options)) modesCache = c.options.map((o) => ({ id: String(o.value), label: String(o.name || o.value), ...(o.requiresConfirmation ? { description: '需要确认', requiresConfirmation: true } : {}) }));
  }).catch(() => {});

  // Map raw AskUserQuestionItem[] -> TUI QuestionItemView[] (options MUST be {label, description?})
  function normalizeQuestionItems(rawQuestions) {
    const list = Array.isArray(rawQuestions) ? rawQuestions : [];
    const ids = [];
    const items = list.map((q, i) => {
      const qid = q && typeof q.id === 'string' ? q.id : String(i);
      ids.push(qid);
      const opts = (q && Array.isArray(q.options) ? q.options : []).map((o) => {
        if (typeof o === 'string') return { label: o };
        if (o && typeof o === 'object') return { label: String(o.label || o.value || ''), ...(o.description ? { description: String(o.description) } : {}) };
        return { label: String(o ?? '') };
      }).filter((o) => o.label);
      const intent = q && q.intent && q.intent.kind === 'plan-review'
        ? { kind: 'plan-review', approve: String(q.intent.approve || (opts[0] && opts[0].label) || 'Approve'), ...(Array.isArray(q.intent.approveAlso) ? { approveAlso: q.intent.approveAlso.map(String) } : {}), ...(q.intent.decline ? { decline: String(q.intent.decline) } : {}) }
        : undefined;
      return {
        question: String((q && q.question) || ''),
        ...(q && q.header ? { header: String(q.header) } : {}),
        ...(q && q.detail ? { detail: String(q.detail) } : {}),
        options: opts,
        ...(q && q.multiSelect === true ? { multiSelect: true } : {}),
        ...(intent ? { intent } : {}),
      };
    });
    return { items, ids };
  }

  // Claim ownership in the shared hub so other sessions' waterfalls are delegated via 'next' instead of parked.
  let removeClaimFilter = events.addClaimFilter ? events.addClaimFilter((rec) => isOurWaterfall(rec)) : null;

  function isOurWaterfall(p) {
    if (!p || !p.agentId) return false;
    if (p.agentId === sessionId) return true;
    if (knownChildIds.has(p.agentId)) return true;
    const reqCallId = p.request && p.request.callId;
    if (reqCallId && openCallIds.has(String(reqCallId))) return true;
    return false;
  }
  const openCallIds = new Set();

  function parkWaterfall(rec) {
    if (disposed || !rec || !isOurWaterfall(rec)) return;
    if (rec.kind === 'approval') {
      const req = rec.request || {};
      // Use unique requestId per waterfall event so two simultaneous asks never collide
      const requestId = 'perm:' + rec.eventId;
      if (wfKeys.has(requestId)) return;
      wfKeys.set(requestId, { eventId: rec.eventId, kind: 'approval' });
      const view = {
        requestId,
        toolName: String(req.toolName || 'tool'),
        ...(req.callId ? { callId: String(req.callId) } : {}),
        ...(req.reason ? { reason: String(req.reason) } : {}),
        title: String(req.reason || req.toolName || 'Permission required'),
        ...(rec.agentId !== sessionId ? { agentId: rec.agentId } : {}),
        options: [
          { id: 'allow-once', kind: 'allow-once', label: '允许一次' },
          { id: 'reject', kind: 'reject', label: '拒绝' },
        ],
        defaultToNo: true,
      };
      capabilities.__internal.trackPermissionRequest(view);
      emit([{ type: 'permission.request', request: view }], SYNC);
      recomputeStatus();
    } else if (rec.kind === 'question') {
      const req = rec.request || {};
      const rawQs = Array.isArray(req.questions) ? req.questions : [];
      const { items, ids } = normalizeQuestionItems(rawQs);
      if (!items.length) return;
      const requestId = 'q:' + rec.eventId;
      if (wfKeys.has(requestId)) return;
      wfKeys.set(requestId, { eventId: rec.eventId, kind: 'question' });
      const callId = req.callId || (req.wait && req.wait.callId);
      const view = { requestId, questions: items, ...(callId ? { callId: String(callId) } : {}), ...(rec.agentId !== sessionId ? { agentId: rec.agentId } : {}) };
      capabilities.__internal.trackQuestionRequest(view, ids, callId ? String(callId) : undefined, true);
      emit([{ type: 'question.request', request: view }], SYNC);
      recomputeStatus();
    }
  }

  function unparkWaterfallEventId(eventId, outcome = 'cancelled') {
    for (const [requestId, info] of [...wfKeys.entries()]) {
      if (info.eventId !== eventId) continue;
      wfKeys.delete(requestId);
      if (info.kind === 'approval') {
        capabilities.__internal.untrackPermissionRequest(requestId);
        emit([{ type: 'permission.settled', requestId, outcome }], SYNC);
      } else {
        capabilities.__internal.untrackQuestionRequest(requestId);
        emit([{ type: 'question.settled', requestId }], SYNC);
      }
    }
    recomputeStatus();
  }

  function handleHubEvent(type, payload) {
      if (disposed) return;
      if (type === 'waterfall') parkWaterfall(payload);
      else if (type === 'cancel') unparkWaterfallEventId(payload.eventId, 'cancelled');
      else if (type === 'disconnected') {
        for (const requestId of [...wfKeys.keys()]) {
          const info = wfKeys.get(requestId);
          unparkWaterfallEventId(info.eventId, 'cancelled');
        }
        emit([{ type: 'notice', level: 'warning', text: '与远端审批/事件通道断开，正在重连…' }], QUIET);
      } else if (type === 'emit') {
        if (payload.event === 'commands/change') {
          rpc.commandsList(sessionId).then((list) => {
            if (Array.isArray(list)) emit([{ type: 'commands.changed', commands: list.map((c) => ({ name: String(c.name), description: c.description || '' })) }], SYNC);
          }).catch(() => {});
        }
      }
  }

  function wireEventsHub() {
    wireEventsHubOn(events);
  }

  // Recover any already-parked waterfalls (e.g. Host had a pending approval before TUI connected)
  function sweepExistingWaterfalls() {
    if (!events || !(events.pending instanceof Map)) return;
    for (const rec of events.pending.values()) parkWaterfall(rec);
  }

  async function readSubagentHistory(childId, window) {
    const address = { kind: 'subagent', parentSessionId: sessionId, childSessionId: String(childId), mode: 'unknown' };
    const raw = [];
    let beforeSeq;
    for (let pageIdx = 0; pageIdx < 20; pageIdx++) {
      const req = { address, maxMessages: 200 };
      if (beforeSeq !== undefined) req.beforeSeq = beforeSeq;
      const page = await rpc.call('session/events', { request: req }, { timeoutMs: 20000 });
      const evs = (page && Array.isArray(page.records) ? page.records.map((r) => (r && r.event) || r) : []).filter((e) => e && typeof e.seq === 'number');
      if (!evs.length) break;
      raw.unshift(...evs);
      if (page.hasMore !== true) break;
      if (beforeSeq !== undefined && evs[0].seq >= beforeSeq) break;
      beforeSeq = evs[0].seq;
    }
    raw.sort((a, b) => a.seq - b.seq);
    const subTranslator = createReflectTranslator({});
    const all = [];
    const uuids = [];
    for (const ev of raw) {
      for (const a of subTranslator.translateEvent(ev)) {
        // Ensure detail page renders suppressed inner calls (subagent/question/todo) normally by stripping subagent card tag only.
        if (a.type === 'tool.call' && a.presentation && a.presentation.card === 'subagent') { const { presentation, ...rest } = a; all.push(rest); }
        else all.push(a);
        if (a.type === 'assistant.message' || a.type === 'user.message') uuids.push(a.id || a.anchor || String(a.seq));
      }
    }
    const skip = window && Number(window.skipFromStart) > 0 ? Number(window.skipFromStart) : 0;
    const count = window && Number(window.count) > 0 ? Number(window.count) : 80;
    const endIdx = Math.max(0, all.length - skip);
    const startIdx = Math.max(0, endIdx - count);
    const slice = all.slice(startIdx, endIdx);
    const sliceUuids = uuids.slice(Math.max(0, uuids.length - (all.length - startIdx)), Math.max(0, uuids.length - skip)).slice(0, slice.length);
    return {
      events: slice,
      parentAgentId: sessionId,
      uuids: sliceUuids.length === slice.length ? sliceUuids : slice.map((e) => e.anchor || e.id || String(e.seq ?? '')),
      hasOlder: startIdx > 0,
      skippedFromStart: startIdx,
    };
  }

  async function refreshGoalFromRemote() {
    try {
      const g = await rpc.goalsGet(sessionId);
      if (!g) { emit([{ type: 'goal.change', operation: 'clear' }], SYNC); return; }
      const goal = g.goal || g;
      emit([{ type: 'goal.change', operation: 'update', goal }], SYNC);
    } catch { /* goal service optional */ }
  }

  const renderedCommandIds = new Set(); // commandIds already rendered in the transcript (stream or fallback)
  const pendingLocalLines = new Map(); // commandId -> { label, text, timer }

  function renderCommandText(label, text, cid) {
    emit([{
      type: 'user.message', id: 'local-cmd-' + (cid || Date.now().toString(36) + Math.random().toString(36).slice(2, 5)),
      anchor: 'cmd:' + (cid || String(Date.now())), seq: -Date.now(), time: Date.now(),
      source: 'command-output', text, blocks: [{ type: 'text', text }], displayLive: true, label,
    }], SYNC);
  }

  // Called from processDurableEvent BEFORE translateEvent for command/done: returns true if already rendered elsewhere
  function onStreamCommandDone(cid) {
    if (renderedCommandIds.has(cid)) return true;
    renderedCommandIds.add(cid);
    const pend = pendingLocalLines.get(cid);
    if (pend) { clearTimeout(pend.timer); pendingLocalLines.delete(cid); }
    if (renderedCommandIds.size > 800) { const first = renderedCommandIds.values().next().value; renderedCommandIds.delete(first); }
    return false;
  }

  function emitCommandResult(line, out) {
    const cid = out && out.commandId ? String(out.commandId) : '';
    const res = out && out.result ? out.result : { kind: 'error', text: 'command failed' };
    const text = typeof res.text === 'string' ? res.text : 'command returned no text';
    const label = String(line || '').trim().split(/\s+/)[0] || '/command';
    if (cid && renderedCommandIds.has(cid)) return; // stream already rendered it before RPC resolved
    if (cid) {
      const prev = pendingLocalLines.get(cid);
      if (prev) clearTimeout(prev.timer);
      const timer = setTimeout(() => {
        if (disposed) return;
        if (renderedCommandIds.has(cid)) { pendingLocalLines.delete(cid); return; }
        pendingLocalLines.delete(cid);
        renderedCommandIds.add(cid);
        renderCommandText(label, text || 'ok', cid);
      }, 700);
      timer.unref?.();
      pendingLocalLines.set(cid, { label, text, timer });
    } else {
      renderCommandText(label, text || 'ok', '');
    }
  }
  // Remote command names cache for slash interception
  let remoteCommandNames = new Set();
  rpc.commandsList(sessionId).then((list) => { if (Array.isArray(list)) remoteCommandNames = new Set(list.map((c) => String(c.name || ''))); }).catch(() => {});

  const capabilities = createCapabilities({
    sessionId, rpc, events,
    log,
    emit,
    getStatus: () => status,
    setStatus,
    recomputeStatus,
    getSessionMeta: () => sessionMeta,
    getModes: () => modesCache,
    applyModelSelection(sel) {
      if (!sel) return;
      sessionMeta.model = sel.model || sessionMeta.model;
      if (sel.provider) sessionMeta.provider = sel.provider;
      sessionMeta.effort = sel.reasoningEffort || '';
      emit([
        { type: 'model.changed', model: sessionMeta.model, ...(sessionMeta.provider ? { provider: sessionMeta.provider } : {}), source: 'user' },
        { type: 'effort.changed', effort: sessionMeta.effort || null },
      ], SYNC);
      const levels = effortListForCurrentModel();
      if (levels.length) capabilities.__internal.setEffortCatalog(levels);
    },
    applyModeSelection(id) { sessionMeta.mode = id; emit([{ type: 'mode.changed', modeId: id }], SYNC); },
    findInboxItem(clientMessageId) {
      const inbox = projections.inbox || {};
      const all = [...(inbox['next-turn'] || []), ...(inbox['next-step'] || [])];
      const lp = localPending.get(clientMessageId);
      return all.find((m) => m && ((lp && m.source && m.source.rpcId === lp.requestId) || m.id === clientMessageId));
    },
    dropLocalPending(id, mode) { dropLocalPending(id, mode); },
    lookupWaterfall(requestId, kind) { const k = wfKeys.get(requestId); return k && (!kind || k.kind === kind) ? { eventId: k.eventId, kind: k.kind } : undefined; },
    deleteWaterfallKey(requestId) { wfKeys.delete(requestId); },
    log,
    contextUsageFromProjections,
    getCachedHistoryEvents: () => { if (!historyRawEvents.length) return undefined; try { const t = createReflectTranslator({}); const out = []; for (const ev of historyRawEvents) { const a = t.translateEvent(ev); if (a && a.length) out.push(...a); } return out; } catch { return undefined; } },
    readSubagentHistory,
    refreshGoalFromRemote,
    emitCommandResult,
  });

  let catalogByModel = null;
  rpc.modelsCatalog().then((cat) => {
    if (cat && cat.default && !sessionMeta.model) {
      sessionMeta.model = cat.default.model || sessionMeta.model;
      if (cat.default.provider) sessionMeta.provider = cat.default.provider;
      if (cat.default.reasoningEffort) sessionMeta.effort = cat.default.reasoningEffort;
    }
    const map = new Map();
    for (const g of (cat && cat.groups || [])) for (const m of (g.models || [])) map.set((g.id || '') + '\u0000' + (m.id || ''), m);
    catalogByModel = map;
  }).catch(() => {});

  function effortListForCurrentModel() {
    if (!catalogByModel) return [];
    const raw = catalogByModel.get(sessionMeta.provider + '\u0000' + sessionMeta.model);
    const list = raw && raw.reasoning && Array.isArray(raw.reasoning.efforts) ? raw.reasoning.efforts : null;
    return list ? list.map((e) => ({ id: String(e.id), label: String(e.name || e.id) })) : [];
  }

  async function renderReflectStatus(extraNotice) {
    const cfg = resolveActiveConfig();
    const lines = [
      extraNotice ? ('[' + extraNotice + ']') : '当前 Reflect 连接配置：',
      formatStatusLine(cfg),
      '常用操作：/reflect list（列出本机 Host 与所有 dsh 路径/版本） · /reflect use <序号>（切换 dsh 路径） · /reflect host <URL>（切换 Host 地址） · /reflect init（重置为推荐默认配置）',
    ];
    emitLocalReport('/reflect', lines.join('\n'));
  }

  function emitLocalReport(title, bodyText) {
    emit([{
      type: 'user.message', id: 'local-reflect-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      anchor: 'reflect:' + Date.now(), seq: -Date.now(), time: Date.now(), source: 'command-output',
      text: bodyText, blocks: [{ type: 'text', text: bodyText }], displayLive: true, label: title,
    }], SYNC);
  }

  async function rebindToNewHost(newBaseUrl) {
    // Same-host reconnect or cross-host switch: only preserve the session when the target Host reports it exists;
    // otherwise instruct the user to open the session on the new Host via /resume.
    followLoopToken += 1;
    try { followHandle && followHandle.close(); } catch {}
    try { controlHandle && controlHandle.close(); } catch {}
    followHandle = null; controlHandle = null;
    const oldConn = conn, oldEvents = events;
    const newConn = await openReflectConnection({ baseUrl: newBaseUrl });
    const { ReflectEvents: RevClass } = await import('./backend-events.js');
    const newEvents = new RevClass(newConn, { debug: log });
    await newEvents.connect();
    const newRpc = new ReflectRpc(newConn);
    // Verify session exists on target Host before adopting
    const list = await newRpc.sessionList();
    const found = (list?.items || []).some((it) => it && it.sessionId === sessionId);
    conn = newConn; rpc.conn = newConn; events = newEvents;
    if (removeClaimFilter) { try { removeClaimFilter(); } catch {} }
    if (newEvents.addClaimFilter) removeClaimFilter = newEvents.addClaimFilter((rec) => isOurWaterfall(rec));
    wireEventsHubOn(newEvents);
    // close old hub's $events stream (do NOT close shared pool conn itself)
    try { oldEvents.close(); } catch {}
    lastSeq = -1;
    translator.reset();
    if (!found) {
      emitLocalReport('/reflect host', '已连接新 Host ' + newBaseUrl + '，但该 Host 上不存在会话 ' + sessionId + '\n请使用 /resume 在该 Host 上选择会话（或输入新消息将在当前 TUI 绑定中报错——建议 /new 新建会话）。');
      historyPromise = Promise.resolve([]);
      return;
    }
    historyPromise = null;
    const h = await session.history();
    emit(h, { replay: true, wake: 'sync' });
    if (subscribed) { startFollowStream(); startControlStream(); }
  }

  function wireEventsHubOn(targetHub) {
    targetHub.onEvent((type, payload) => handleHubEvent(type, payload));
  }
  async function handleReflectCommand(text) {
    const parts = String(text || '').trim().split(/\s+/);
    const sub = (parts[1] || '').toLowerCase();
    if (!sub || sub === 'status') { await renderReflectStatus(); return true; }
    if (sub === 'list') {
      const [hosts, installs] = await Promise.all([discoverHostUrls(), scanDshInstallations()]);
      const cfg = resolveActiveConfig();
      const hostLines = ['可连接的 Host 地址（/reflect host <URL> 切换）：', ...hosts.map((u, i) => `  [H${i + 1}] ${u}${u === cfg.baseUrl ? '  (当前)' : ''}`)];
      if (!hosts.length) hostLines.push('  （未探测到本地在线 Host，可手动输入 IP 或 tailnet 地址）');
      const pathLines = ['本机 dsh 安装路径与版本（/reflect use <编号> 选择）：'];
      installs.forEach((it, i) => {
        pathLines.push(`  [${i + 1}] ${it.cliVersion || (it.runtimeVersion ? '宿主 ' + it.runtimeVersion : '?')} ${it.worksAsHost ? '[可作Host宿主]' : '[启动脚本/壳]'} ${it.binPath}${it.binPath === cfg.dshBin ? '  (当前)' : ''}`);
      });
      emitLocalReport('/reflect list', [...hostLines, '', ...pathLines, '', '提示：选择启动脚本/壳不会提升 Host 宿主能力；Host 地址决定实际连接的 Host 版本。'].join('\n'));
      session.__lastInstalls = installs;
      return true;
    }
    if (sub === 'host') {
      const url = (parts[2] || '').replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(url)) { emitLocalReport('/reflect host', '用法：/reflect host http://<IP或域名>:<端口>'); return true; }
      writeConfig({ baseUrl: url });
      try {
        await rebindToNewHost(url);
        emitLocalReport('/reflect host', '已切换 Host 到 ' + url + ' 并重连当前会话成功。配置文件已备份保存。');
      } catch (e) {
        emitLocalReport('/reflect host', '已写入配置 ' + url + '，但重连失败：' + rpcErrorText(e) + '\n请检查目标 Host 是否在运行，或凭据目录是否正确。');
      }
      return true;
    }
    if (sub === 'use') {
      const idx = Number(parts[2]) - 1;
      let installs = session.__lastInstalls || await scanDshInstallations();
      const chosen = Number.isFinite(idx) && installs[idx] ? installs[idx] : null;
      if (!chosen) { emitLocalReport('/reflect use', '未找到该序号，请先输入 /reflect list 查看编号。'); return true; }
      writeConfig({ dshBin: chosen.binPath, packageDir: chosen.packageDir || '', cliVersion: chosen.cliVersion || '', runtimeVersion: chosen.runtimeVersion || '' });
      await renderReflectStatus('已记录选择的 dsh 路径（用于本地 Host 启动提示与诊断；远端 Host 连接仍由 baseUrl 决定）');
      return true;
    }
    if (sub === 'init' || sub === 'reset') {
      const r = await runInitWizard({ nonInteractive: true });
      await renderReflectStatus(r.message || '初始化配置完成');
      return true;
    }
    emitLocalReport('/reflect', '未知子命令 ' + sub + '。输入 /reflect 查看帮助。');
    return true;
  }

  const session = {

    ref: { backendId: 'reflect', sessionId },
    get cwd() { return header.cwd; },
    get status() { return disposed ? 'disposed' : status; },
    inputConcurrency: 'concurrent',
    capabilities,
    async history() {
      if (historyPromise) return historyPromise;
      historyPromise = (async () => {
        // 1) Cold-read full history via session/events (paginated by maxMessages / beforeSeq), safe without activation.
        const address = { kind: 'session', sessionId };
        const rawList = [];
        let beforeSeq;
        let throughSeq;
        let safety = 0;
        while (safety++ < 80) {
          const req = { address, maxMessages: 500 };
          if (beforeSeq !== undefined) req.beforeSeq = beforeSeq;
          if (throughSeq !== undefined) req.throughSeq = throughSeq;
          let page = null;
          try {
            page = await rpc.call('session/events', { request: req }, { timeoutMs: 30000 });
          } catch (e) {
            log('session/events page failed: ' + rpcErrorText(e));
            break;
          }
          const evs = (page && Array.isArray(page.records) ? page.records.map((r) => r && r.event ? r.event : r) : (page && page.events || []));
          const clean = evs.filter((e) => e && typeof e.seq === 'number');
          if (!clean.length) break;
          // page.events are oldest-first per window; prepend them before what we already collected
          rawList.unshift(...clean);
          if (typeof page.cursor === 'number') throughSeq = page.cursor;
          const firstSeq = clean[0].seq;
          if (page.hasMore !== true) break;
          if (beforeSeq !== undefined && firstSeq >= beforeSeq) break;
          beforeSeq = firstSeq;
        }
        rawList.sort((a, b) => a.seq - b.seq);
        // dedup by seq
        const seen = new Set(); const dedup = [];
        for (const e of rawList) { if (!seen.has(e.seq)) { seen.add(e.seq); dedup.push(e); } }

        // 2) Live delta from session/follow (passive) after dedup max seq, to catch anything appended during pagination
        let snapCursor = dedup.length ? dedup[dedup.length - 1].seq : 0;
        try {
          const { st, snap } = await openFollowAndSnapshot(sessionId, 'unknown', false, 20000);
          try {
            if (snap.header) header = { cwd: snap.header.cwd || header.cwd, id: snap.header.id || sessionId };
            const pv = snap.projections ? (snap.projections.values || snap.projections) : {};
            if (Object.keys(projections).length === 0) syncMetaFromProjectionValues(pv);
            const maxHeld = dedup.length ? dedup[dedup.length - 1].seq : -1;
            for (const r of (snap.records || [])) {
              if (r && r.event && typeof r.event.seq === 'number' && r.event.seq > maxHeld) dedup.push(r.event);
            }
            dedup.sort((a, b) => a.seq - b.seq);
            if (typeof snap.cursor === 'number') snapCursor = snap.cursor;
          } finally { st.close(); }
        } catch (e) { log('follow tail for history failed: ' + rpcErrorText(e)); }

        translator.reset();
        historyRawEvents = dedup.slice();
        const out = [];
        const ready = readyEvent(summary, header, { model: sessionMeta.model, provider: sessionMeta.provider, effort: sessionMeta.effort });
        if (sessionMeta.model) ready.model = sessionMeta.model;
        if (sessionMeta.provider) ready.provider = sessionMeta.provider;
        if (sessionMeta.effort) ready.effort = sessionMeta.effort;
        out.push(ready);
        for (const ev of dedup) { const tr = translator.translateEvent(ev); if (tr && tr.length) out.push(...tr); }
        // Do NOT set lastSeq to snap.cursor past events we did not translate: set to highest event seq actually folded
        lastSeq = dedup.length ? dedup[dedup.length - 1].seq : -1;
        log('history loaded ' + dedup.length + ' durable events, lastSeq=' + lastSeq + ' snapCursor=' + snapCursor);
        return out;
      })();
      return await historyPromise;
    },

    subscribe(listener) {
      listeners.add(listener);
      if (!subscribed) {
        subscribed = true;
        wireEventsHub();
        // Open live streams and sweep any already-parked waterfalls
        (async () => {
          try { if (!historyPromise) await session.history(); } catch (e) { log('initial history in subscribe failed: ' + (e && e.message)); }
          if (disposed) return;
          sweepExistingWaterfalls();
          startFollowStreams();
        })();
      }
      return () => { listeners.delete(listener); };
    },

    async submit(input, placement) {
      if (disposed) return { accepted: false, reason: 'session disposed' };
      const text = String((input && input.text) || '').trim();
      const blocks = Array.isArray(input && input.blocks) ? input.blocks.filter((b) => b && b.type === 'text' && b.text).map((b) => ({ type: 'text', text: b.text })) : [];
      const images = Array.isArray(input && input.images) ? input.images : [];
      const content = [];
      if (blocks.length) content.push(...blocks);
      else if (text) content.push({ type: 'text', text });
      for (const img of images) {
        try {
          const bytes = await img.read();
          const b64 = Buffer.from(bytes).toString('base64');
          contentBlocksPushImage(content, b64, img.mediaType || 'image/png', img.name);
        } catch (e) { log('image encode failed: ' + (e && e.message)); }
      }
      if (!content.length) return { accepted: false, reason: 'empty text', dropped: true };

      if (/^\/reflect(?:\s|$)/i.test(text)) {
        emit([{ type: 'pending.changed', items: pendingItemsList(), claimed: [input.clientMessageId] }], QUIET);
        handleReflectCommand(text).catch((e) => emitLocalReport('/reflect', '处理失败：' + rpcErrorText(e)));
        return { accepted: true };
      }
      // Slash command routing: if first token is a known remote command (or /compact), execute on Host.
      const slashMatch = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(text);
      if (slashMatch) {
        const cmdName = slashMatch[1];
        const isKnown = remoteCommandNames.has(cmdName) || cmdName === 'compact';
        if (isKnown) {
          // Run asynchronously in background: commands/execute may take minutes (e.g. /compact model call).
          // Never block TUI's serial inputChain (audit P0-6). Durable command/run + command/done stream renders the report.
          emit([{ type: 'pending.changed', items: pendingItemsList(), claimed: [input.clientMessageId] }], QUIET);
          (async () => {
            try {
              const out = await rpc.commandsExecute(sessionId, text, []);
              emitCommandResult(text, out);
            } catch (e) {
              emit([{ type: 'notice', level: 'error', text: '命令 ' + text.split(/\s+/)[0] + ' 执行失败：' + rpcErrorText(e) }], SYNC);
            }
          })();
          return { accepted: true };
        }
      }

      const requestId = randomUUID();
      const clientMessageId = (input && input.clientMessageId) || requestId;
      const placementNorm = placement === 'steer' || placement === 'now' ? 'steer' : 'followup';
      if (placement === 'now') {
        // 'now': interrupt current turn and deliver immediately
        try { await rpc.sessionCancel(sessionId); } catch { /* best-effort */ }
      }
      localPending.set(clientMessageId, { text, placement: placementNorm, requestId, createdAt: Date.now() });
      emitPending();
      try {
        const mode = placementNorm === 'steer' ? 'steer' : 'queue';
        await rpc.sessionPrompt({ sessionId, requestId, mode, content, clientTimeZone: localTimeZone() });
      } catch (e) {
        localPending.delete(clientMessageId);
        emitPending(undefined, undefined, [clientMessageId]);
        return { accepted: false, reason: rpcErrorText(e), dropped: true };
      }
      return { accepted: true };
    },

    async cancel(cause) {
      if (disposed) return { stillQueued: [], outcome: 'confirmed' };
      try { await rpc.sessionCancel(sessionId); } catch (e) {
        log('session/cancel failed: ' + rpcErrorText(e));
        return { stillQueued: [...localPending.keys()], outcome: 'failed' };
      }
      if (cause === 'interrupt') {
        // Official session/cancel keeps inbox (keepInbox:true); withdraw remote queue items so old prompts never re-run.
        const coveredClientIds = [...localPending.keys()];
        try {
          // read remote queue via session/state (best effort) and cancel/updateQueue each queued item
          let qItems = [];
          try {
            const st = await rpc.call('session/state', { request: { sessionId } });
            const stateVal = st && (st.state || st.value || st);
            if (Array.isArray(stateVal && stateVal.queue)) qItems = stateVal.queue;
          } catch { /* fallback to projections inbox */ }
          if (!qItems.length) {
            const inbox = projections.inbox || {};
            qItems = [...(inbox['next-step'] || []), ...(inbox['next-turn'] || [])].map((m) => ({ id: m.id, rpcId: m.source && m.source.rpcId }));
          }
          await Promise.all(qItems.filter((it) => it && it.id).map((it) => rpc.sessionUpdateQueue(sessionId, String(it.id), { kind: 'remove' }).catch(() => {})));
          localPending.clear();
          emitPending([], coveredClientIds, undefined);
          return { stillQueued: [], outcome: 'confirmed' };
        } catch (e) {
          // Do NOT lie to TUI that queue is empty when withdrawal failed
          return { stillQueued: coveredClientIds, outcome: 'unknown' };
        }
      }
      return { stillQueued: [...localPending.keys()], outcome: 'confirmed' };
    },

    async dispose() {
      if (disponedGuard()) return;
      disposed = true;
      followLoopToken += 1;
      if (activityTracker) { try { activityTracker.dispose(); } catch { /* ignore */ } activityTracker = null; }
      for (const h of [followHandle, controlHandle]) { try { h && h.close(); } catch { /* ignore */ } }
      followHandle = null; controlHandle = null;
      if (conn !== initialConn) { try { await events.close(); await conn.close(); } catch {} }
      capabilities.__internal.dropAllPending();
      if (removeClaimFilter) { try { removeClaimFilter(); } catch {} removeClaimFilter = null; }
      for (const p of pendingLocalLines.values()) clearTimeout(p.timer);
      pendingLocalLines.clear();
      wfKeys.clear(); localPending.clear();
      listeners.clear();
      setDisposedStatus();
    },
  };

  function disponedGuard() { return disposed; }
  function setDisposedStatus() { status = 'disposed'; }

  activityTracker = createActivityTracker({
    sessionId,
    getConn: () => conn,
    getRpc: () => rpc,
    emit,
    knownChildIds,
    log,
  });

  function startFollowStreams() {
    startFollowStream();
    startControlStream();
    if (activityTracker) activityTracker.start();
  }

  return session;
}

function contentBlocksPushImage(content, b64, mediaType, name) {
  content.push({ type: 'image', mediaType, data: b64, ...(name ? { name } : {}) });
}
