// Track background jobs and collect owned child agent ids for waterfall ownership.
// Subagent transcript cards intentionally come ONLY from the parent's subagent tool call(s) in translate.js:
// they render as native foldable tool cards (collapsed by default, click to expand in place) and never jump to the bottom.
const TASK_STATUS_MAP = { running: 'running', stopping: 'running', completed: 'completed', failed: 'failed', killed: 'stopped' };

export function createActivityTracker({ sessionId, getConn, getRpc, emit, knownChildIds, log, getParentTurn }) {
  const jobStates = new Map();
  let stopped = false;
  let refreshTimer = null;
  let jobStreamToken = 0;
  let jobHandle = null;
  const SYNC = Object.freeze({ replay: false, wake: 'sync' });

  function emitOne(ev) { if (!stopped) { try { emit([ev], SYNC); } catch (e) { log('tracker emit failed: ' + (e && e.message)); } } }

  function childTitle(rec, extra = '') {
    const label = rec.label || '委派子代理';
    return '子代理 · ' + label + (extra ? ' · ' + extra : '');
  }

  function emitChildCardStart(rec) {
    const turn = typeof getParentTurn === 'function' ? (getParentTurn() || 1) : 1;
    rec.callId = 'reflect-subcard-' + rec.id;
    rec.emittedResult = false;
    const argsJson = JSON.stringify({ 子代理: rec.label || '未命名', 模式: rec.mode || 'continuable' });
    emitOne({
      type: 'tool.call',
      seq: rec.startedAtSeq || (seqCounter++),
      anchor: rec.callId,
      turn,
      step: 1,
      callId: rec.callId,
      name: 'subagent',
      argsJson,
      time: rec.startedAt || Date.now(),
      presentation: { card: 'generic', title: childTitle(rec, '运行中') },
    });
  }

  function settleChildCard(rec, status, summaryText) {
    if (rec.emittedResult) return;
    rec.emittedResult = true;
    rec.live = false;
    if (childTimers.has(rec.id)) { clearTimeout(childTimers.get(rec.id)); childTimers.delete(rec.id); }
    const statusLabel = status === 'completed' ? '已完成' : status === 'failed' ? '失败' : status === 'cancelled' ? '已取消' : '已结束';
    const body = (summaryText || rec.lastText || (status === 'completed' ? '子代理已完成任务。' : '子代理已结束。')).slice(0, 4000);
    const lines = [body];
    emitOne({
      type: 'tool.result',
      seq: ++seqCounter,
      turn: 1,
      step: 1,
      callId: rec.callId || ('reflect-subcard-' + rec.id),
      isError: status === 'failed',
      time: Date.now(),
      content: lines.map((t) => ({ type: 'text', text: t })),
      text: lines.join('\n'),
      ...(status === 'failed' ? { errorText: body } : {}),
      presentation: { card: 'generic', title: childTitle(rec, statusLabel) },
    });
  }

  async function refreshRosterOnce() {
    if (stopped) return;
    try {
      const r = await getRpc().sessionList();
      const items = Array.isArray(r) ? r : (r && Array.isArray(r.items) ? r.items : []);
      for (const it of items) {
        if (it && it.parentSessionId === sessionId && typeof it.sessionId === 'string') {
          knownChildIds.add(it.sessionId); // own child approvals/questions waterlines
        }
      }
    } catch { /* ignore */ }
  }

  async function jobListLoop() {
    let attempt = 0;
    while (!stopped) {
      jobStreamToken += 1;
      const myToken = jobStreamToken;
      try {
        jobHandle = await getConn().openStream('job/list', { args: { request: { sessionId } } }, { waitForReady: false, timeoutMs: 15000 });
        attempt = 0;
        while (!stopped && myToken === jobStreamToken) {
          const f = await jobHandle.next().catch(() => null);
          if (!f || myToken !== jobStreamToken || stopped) break;
          if (f.type === 'error') break;
          const v = f.value;
          if (!v || v.type !== 'rows' || !Array.isArray(v.jobs)) continue;
          applyJobRoster(v.jobs);
        }
      } catch (e) { log('job/list stream ended: ' + (e && e.message)); }
      if (jobHandle) { try { jobHandle.close(); } catch {} jobHandle = null; }
      if (!stopped && myToken === jobStreamToken) {
        attempt = Math.min(attempt + 1, 5);
        await new Promise((r) => { const t = setTimeout(r, 1500 * attempt); t.unref?.(); });
      }
    }
  }

  function applyJobRoster(jobs) {
    const seen = new Set();
    for (const j of jobs) {
      if (!j || typeof j.id !== 'string') continue;
      seen.add(j.id);
      const status = String(j.status || 'running');
      const label = String(j.description || j.label || j.id);
      const progress = typeof j.progress === 'string' ? j.progress : '';
      const prev = jobStates.get(j.id);
      const live = status === 'running' || status === 'stopping';
      if (!prev) {
        jobStates.set(j.id, { status, label, progress });
        if (live && j.attached !== true) {
          emitOne({ type: 'task.start', taskId: j.id, kind: String(j.kind || 'job'), description: label, background: true, outputFile: 'remote-job://' + j.id, time: Number(j.startedAt) || Date.now() });
        }
      } else {
        if (prev.status !== status && !live) {
          jobStates.set(j.id, { status, label, progress });
          emitOne({ type: 'task.end', taskId: j.id, status: status === 'completed' ? 'completed' : status === 'failed' ? 'failed' : 'stopped', summary: String(j.detail || ''), outputFile: 'remote-job://' + j.id, time: Number(j.finishedAt) || Date.now() });
          continue;
        }
        if (live && (prev.status !== status || prev.label !== label || prev.progress !== progress)) {
          jobStates.set(j.id, { status, label, progress });
          emitOne({ type: 'task.update', taskId: j.id, patch: { background: true, ...(prev.label !== label ? { description: label } : {}), ...(progress ? { progress } : {}), ...(prev.status !== status ? { status: TASK_STATUS_MAP[status] || 'running' } : {}) } });
        }
      }
    }
    for (const [id, st] of jobStates) {
      if (!seen.has(id) && (st.status === 'running' || st.status === 'stopping')) {
        jobStates.set(id, { ...st, status: 'killed' });
        emitOne({ type: 'task.end', taskId: id, status: 'stopped', summary: 'job no longer listed on remote Host', outputFile: 'remote-job://' + id, time: Date.now() });
      }
    }
  }

  return {
    start() {
      if (refreshTimer || stopped) return;
      refreshRosterOnce().catch(() => {});
      refreshTimer = setInterval(() => { refreshRosterOnce().catch(() => {}); }, 10000);
      refreshTimer.unref?.();
      jobListLoop().catch((e) => log('jobListLoop fatal: ' + (e && e.message)));
    },
    onCatalog(c) {
      if (!c || typeof c !== 'object') return;
      const id = String(c.childSessionId || c.id || '');
      if (id) knownChildIds.add(id);
    },
    onDurableEvent(ev, opts = {}) {
      if (!ev || typeof ev.type !== 'string') return;
      if (ev.type === 'subagent/catalog' && ev.data && ev.data.childId) {
        knownChildIds.add(String(ev.data.childId));
      } else if (ev.type === 'user/message' && ev.data && ev.data.source && ev.data.source.senderSessionId) {
        if (ev.data.source.kind === 'subagent-settled' || ev.data.source.kind === 'team-message') {
          knownChildIds.add(String(ev.data.source.senderSessionId));
        }
      }
    },
    dispose() {
      stopped = true;
      jobStreamToken += 1;
      if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
      if (jobHandle) { try { jobHandle.close(); } catch {} jobHandle = null; }
    },
  };
}
