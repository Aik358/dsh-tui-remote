// Typed Remote RPC facade for the reflect backend.
// Every wire argument key below comes from the Host's typert.host.js parameter descriptors
// (never guessed): parameter objects use { request }, positional params use their names.

export function rpcErrorText(error) {
  if (!error) return 'unknown remote error';
  const msg = error.message || String(error);
  return error.code ? (error.code + ': ' + msg) : msg;
}

export class ReflectRpc {
  constructor(conn) { this.conn = conn; }
  get connected() { return Boolean(this.conn && this.conn.connected); }

  call(endpoint, args, options = {}) {
    return this.conn.callRpc(endpoint, { args: args || {} }, { timeoutMs: options.timeoutMs || 30000 });
  }

  // ── session ──────────────────────────────────────────────────────
  sessionCreate(cwd, agentPreset) {
    const request = { cwd };
    if (agentPreset) request.agentPreset = agentPreset;
    return this.call('session/create', { request }, { timeoutMs: 30000 });
  }
  sessionList() {
    return this.call('session/list', { _request: {} }, { timeoutMs: 30000 });
  }
  sessionRename(sessionId, title) { return this.call('session/rename', { request: { sessionId, title } }); }
  sessionFork(sessionId, atSeq) {
    const request = { sessionId };
    if (typeof atSeq === 'number' && Number.isFinite(atSeq)) request.atSeq = atSeq;
    return this.call('session/fork', { request });
  }
  sessionCancel(sessionId) { return this.call('session/cancel', { request: { sessionId } }, { timeoutMs: 15000 }); }
  sessionPrompt({ sessionId, requestId, mode, content, clientTimeZone }) {
    const request = { requestId, sessionId, mode: mode === 'steer' ? 'steer' : 'queue', content, clientTimeZone: clientTimeZone || localTimeZone() };
    return this.call('session/prompt', { request }, { timeoutMs: 60000 });
  }
  sessionUpdateQueue(sessionId, itemId, action) {
    return this.call('session/updateQueue', { request: { sessionId, itemId, action } });
  }
  sessionResumeQueue(sessionId) { return this.call('session/resumeQueue', { request: { sessionId } }); }
  sessionSelectModel(sessionId, provider, model, reasoningEffort) {
    const request = { sessionId, provider, model };
    if (reasoningEffort !== undefined) request.reasoningEffort = reasoningEffort;
    return this.call('session/selectModel', { request }, { timeoutMs: 60000 });
  }
  sessionAttachment(sessionId, attachment) {
    return this.call('session/attachment', { request: { sessionId, attachment } }, { timeoutMs: 30000 });
  }

  // ── commands ─────────────────────────────────────────────────────
  commandsList(agentId) { return this.call('commands/list', { agentId }); }
  commandsExecute(agentId, line, attachments = []) {
    return this.call('commands/execute', { agentId, line, submittedAttachments: attachments }, { timeoutMs: 600000 });
  }

  // ── models / settings / permissions ──────────────────────────────
  modelsCatalog() { return this.call('models/catalog', {}, { timeoutMs: 60000 }); }
  permissionCatalog() { return this.call('permissionPresets/catalog', {}, { timeoutMs: 20000 }); }
  permissionSet(sessionId, preset) { return this.call('permissionPresets/set', { request: { sessionId, preset } }, { timeoutMs: 30000 }); }

  // ── skills / files / references ──────────────────────────────────
  skillsList(sessionId) { return this.call('skills/list', { request: { sessionId } }, { timeoutMs: 20000 }); }
  fileReferencesList(agentId, query) { return this.call('fileReferences/list', { agentId, query }, { timeoutMs: 20000 }); }

  // ── goals ────────────────────────────────────────────────────────
  goalsGet(agentId) { return this.call('goals/get', { agentId }); }
  goalsCreate(agentId, request) { return this.call('goals/create', { agentId, request }); }
  goalsPause(agentId, ref) { return this.call('goals/pause', { agentId, ref }); }
  goalsResume(agentId, ref) { return this.call('goals/resume', { agentId, ref }); }
  goalsClear(agentId, ref) { return this.call('goals/clear', { agentId, ref }); }
  goalsEdit(agentId, ref, request) { return this.call('goals/edit', { agentId, ref, request }); }

  // ── subagents ────────────────────────────────────────────────────
  subagentsPrompt(request) { return this.call('subagents/prompt', { request }, { timeoutMs: 60000 }); }
  subagentsInterrupt(childSessionId) { return this.call('subagents/interruptByUser', { childSessionId }, { timeoutMs: 20000 }); }

  // ── background jobs ──────────────────────────────────────────────
  jobKill(sessionId, jobId) { return this.call('job/kill', { request: { sessionId, jobId } }); }
  openJobList(sessionId) { return this.conn.openStream('job/list', { args: { request: { sessionId } } }); }
  async readJobOutput(sessionId, jobId, maxBytes = 65536) {
    const st = await this.openJobFollow(sessionId, jobId);
    const chunks = [];
    let total = 0;
    try {
      // Collect initial burst until stream pauses briefly or reaches terminal status.
      const deadline = Date.now() + 8000;
      for (let i = 0; i < 500 && Date.now() < deadline; i++) {
        const f = await st.next(i === 0 ? 5000 : 400).catch(() => null);
        if (!f) break;
        if (f.type === 'error') break;
        const v = f.value;
        if (!v || typeof v !== 'object') continue;
        if (v.type === 'output' && Array.isArray(v.chunks)) {
          for (const ch of v.chunks) { if (ch && typeof ch.text === 'string') { chunks.push(ch.text); total += Buffer.byteLength(ch.text); } }
        } else if (v.type === 'status') {
          const stt = v.job && v.job.status;
          if (stt && stt !== 'running' && stt !== 'stopping') {
            // Drain remaining buffered output frames after status.
            for (let k = 0; k < 20; k++) {
              const nf = await st.next(250).catch(() => null);
              const nv = nf && nf.value;
              if (nv && nv.type === 'output' && Array.isArray(nv.chunks)) for (const ch of nv.chunks) { if (ch && typeof ch.text === 'string') { chunks.push(ch.text); total += Buffer.byteLength(ch.text); } }
              else break;
            }
            break;
          }
        }
        if (total >= maxBytes) break;
      }
      const joined = chunks.join('');
      return joined.length > 60000 ? joined.slice(joined.length - 60000) : joined;
    } finally {
      try { st.close(); } catch {}
    }
  }

  openJobFollow(sessionId, jobId, from) {
    const request = { jobId };
    if (sessionId) request.sessionId = sessionId;
    if (typeof from === 'number') request.from = from;
    return this.conn.openStream('job/follow', { args: { request } });
  }

  // ── user questions (for questions attached to live session without blocking waterfall) ──
  userQuestionsAnswer(agentId, callId, answer) { return this.call('userQuestions/answer', { agentId, callId, answer }, { timeoutMs: 30000 }); }
}

export function localTimeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

// Helpers for projections from session/list or session/follow snapshot
export function projectionValuesOf(summaryOrSnapshot) {
  const pv = summaryOrSnapshot && summaryOrSnapshot.projections && typeof summaryOrSnapshot.projections === 'object'
    ? summaryOrSnapshot.projections : {};
  const values = pv.values && typeof pv.values === 'object' ? pv.values : pv;
  return values || {};
}

export function modelSelectionFromValues(values, fallback = {}) {
  const ms = values && typeof values === 'object' ? (values.modelSelection || {}) : {};
  const sel = ms.next || ms.lastUsed || {};
  return {
    provider: typeof sel.provider === 'string' && sel.provider ? sel.provider : fallback.provider,
    model: typeof sel.model === 'string' && sel.model ? sel.model : (fallback.model || ''),
    reasoningEffort: typeof sel.reasoningEffort === 'string' && sel.reasoningEffort ? sel.reasoningEffort : fallback.reasoningEffort,
  };
}
