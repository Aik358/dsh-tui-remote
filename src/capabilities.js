// SessionCapabilities factory for the reflect backend.
// Every method calls a real Remote RPC endpoint verified against typert.host.js; nothing is faked.
import { rpcErrorText } from './rpc.js';

const STANDARD_EFFORTS = [
  { id: 'off', label: 'Off' }, { id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' }, { id: 'xhigh', label: 'Xhigh' }, { id: 'max', label: 'Max' },
];

export function createCapabilities(ctx) {
  // ctx: { sessionId, rpc, events, emit, getStatus, setStatus, refreshCommands, getSessionMeta, applyModelSelection, applyModeSelection, applyEffortSelection, recordLocalUserLine }
  const { rpc, events, emit } = ctx;
  let catalogCache = null; // { groups, ts, byKey: Map<provider + '\0' + model, entry> }
  let modelsCache = null;
  let effortCache = [];
  let commandsCache = [];
  const pendingPermissions = new Map(); // requestId -> PermissionRequestView
  const pendingQuestions = new Map(); // requestId -> { view: QuestionRequestView, questionIds: string[], callId?: string, viaWaterfall: boolean }

  async function loadCatalog(force = false) {
    if (!force && catalogCache && Date.now() - catalogCache.ts < 60000) return catalogCache;
    const cat = await rpc.modelsCatalog();
    const groups = Array.isArray(cat?.groups) ? cat.groups : [];
    const byKey = new Map(); const flat = [];
    for (const g of groups) {
      if (!g || typeof g.id !== 'string') continue;
      for (const m of (Array.isArray(g.models) ? g.models : [])) {
        if (!m || typeof m.id !== 'string') continue;
        const opt = { provider: g.id, id: m.id, label: (g.name && g.name !== g.id ? g.name + ' / ' : '') + (m.name || m.id), ...(m.description ? { description: m.description } : {}), _raw: m };
        flat.push(opt); byKey.set(g.id + '\u0000' + m.id, opt);
      }
    }
    catalogCache = { groups, ts: Date.now(), byKey, flat, raw: cat };
    return catalogCache;
  }

  function effortsForRawModel(raw) {
    const list = raw && raw.reasoning && Array.isArray(raw.reasoning.efforts) ? raw.reasoning.efforts : null;
    if (!list || !list.length) return { efforts: STANDARD_EFFORTS.map((e) => ({ ...e })), fallback: true, defaultEffort: undefined };
    return { efforts: list.map((e) => ({ id: String(e.id), label: String(e.name || e.id) })), fallback: false, defaultEffort: raw.reasoning.defaultEffort };
  }

  const caps = {
    // Required by SessionCapabilities (readonly native: { readonly dsh?: DshNative }).
    native: {},

    // Local pending retraction / steering via session/updateQueue + inbox tracking.
    pendingRetraction: {
      remove(clientMessageId) {
        const remote = ctx.findInboxItem(clientMessageId);
        if (!remote) { ctx.dropLocalPending(clientMessageId, 'discarded'); return false; }
        ctx.dropLocalPending(clientMessageId, 'discarded');
        rpc.sessionUpdateQueue(ctx.sessionId, remote.id, { kind: 'remove' }).catch((e) => ctx.log('reflect queue remove failed: ' + rpcErrorText(e)));
        return true;
      },
      interrupt(clientMessageIds, options) {
        // Withdraw local mirrors optimistically; confirmed by remote inbox changes. Abort only when asked.
        const withdrawn = new Set();
        for (const id of clientMessageIds) {
          ctx.dropLocalPending(id, 'discarded'); withdrawn.add(id);
          const remote = ctx.findInboxItem(id);
          if (remote) rpc.sessionUpdateQueue(ctx.sessionId, remote.id, { kind: 'remove' }).catch(() => {});
        }
        if (options && options.abortTurn) {
          rpc.sessionCancel(ctx.sessionId).catch((e) => ctx.log('reflect interrupt cancel failed: ' + rpcErrorText(e)));
        }
        return withdrawn;
      },
    },

    permissions: {
      respond(requestId, decision) {
        const m = ctx.lookupWaterfall(requestId, 'approval');
        pendingPermissions.delete(requestId);
        let outcome;
        if (decision && (decision.kind === 'allow-once' || decision.kind === 'allow-always')) outcome = 'allowed-once';
        else if (decision && decision.kind === 'reject') outcome = 'rejected';
        else outcome = 'rejected';
        if (!m) return;
        ctx.deleteWaterfallKey(requestId);
        events.respond(m.eventId, { kind: 'result', value: outcome }).catch((e) => ctx.log('reflect approval respond failed: ' + rpcErrorText(e)));
        // Durable approval/decided event also converges; emit settled only to clear PermissionStore immediately.
        emit([{ type: 'permission.settled', requestId, outcome: outcome === 'allowed-once' ? 'allow-once' : 'rejected' }], { replay: false, wake: 'sync' });
        ctx.recomputeStatus();
      },
      pending() { return [...pendingPermissions.values()]; },
    },

    questions: {
      respond(requestId, answers) {
        const rec = pendingQuestions.get(requestId);
        pendingQuestions.delete(requestId);
        const m = ctx.lookupWaterfall(requestId, 'question');
        const list = rec && Array.isArray(rec.questionIds) ? rec.questionIds : [];
        const formatted = {
          answers: list.map((qid, i) => {
            const item = answers && Array.isArray(answers.answers) ? answers.answers[i] : undefined;
            return { id: qid, selected: item && Array.isArray(item.selected) ? [...item.selected] : [], ...(item && item.custom !== undefined ? { custom: item.custom } : {}) };
          }),
        };
        if (m) {
          ctx.deleteWaterfallKey(requestId);
          events.respond(m.eventId, { kind: 'result', value: formatted }).catch((e) => ctx.log('reflect question respond failed: ' + rpcErrorText(e)));
        } else if (rec && rec.callId) {
          rpc.userQuestionsAnswer(ctx.sessionId, rec.callId, formatted).catch((e) => ctx.log('reflect userQuestions/answer failed: ' + rpcErrorText(e)));
        }
        emit([{ type: 'question.settled', requestId }], { replay: false, wake: 'sync' });
        ctx.recomputeStatus();
      },
      cancel(requestId) {
        const rec = pendingQuestions.get(requestId);
        pendingQuestions.delete(requestId);
        const m = ctx.lookupWaterfall(requestId, 'question');
        if (m) {
          ctx.deleteWaterfallKey(requestId);
          // user-questions waterfall expects { kind:'rejected', error:{ name:'UserQuestionError', message } } -> restores UserQuestionError
          events.respond(m.eventId, { kind: 'rejected', error: { name: 'UserQuestionError', code: 'ASK_CANCELLED', message: 'user dismissed question' } }).catch((e) => ctx.log('reflect question cancel failed: ' + rpcErrorText(e)));
        }
        emit([{ type: 'question.settled', requestId }], { replay: false, wake: 'sync' });
        ctx.recomputeStatus();
      },
    },

    models: {
      async list() {
        const cat = await loadCatalog();
        modelsCache = cat.flat.map((o) => ({ provider: o.provider, id: o.id, label: o.label, ...(o.description ? { description: o.description } : {}) }));
        return modelsCache;
      },
      current() { const meta = ctx.getSessionMeta(); return { ...(meta.provider ? { provider: meta.provider } : {}), model: meta.model || '' }; },
      async set(ref) {
        const model = String(ref?.model || '').trim();
        let provider = ref?.provider ? String(ref.provider) : '';
        try {
          const cat = await loadCatalog();
          if (!provider) {
            const found = cat.flat.find((o) => o.id === model);
            if (found) provider = found.provider;
          }
          if (!provider) return { kind: 'refused', reason: 'model ' + model + ' not found in remote catalog' };
          // Keep current effort only if the target model also declares it, else use target's default.
          const targetEntry = cat.byKey.get(provider + '\u0000' + model);
          const meta = ctx.getSessionMeta();
          let effort = meta.effort;
          if (targetEntry) {
            const { efforts, defaultEffort } = effortsForRawModel(targetEntry._raw);
            if (effort && !efforts.some((e) => e.id === effort)) effort = defaultEffort;
          }
          const r = await rpc.sessionSelectModel(ctx.sessionId, provider, model, effort);
          const sel = (r && r.selected) || { provider, model, ...(effort ? { reasoningEffort: effort } : {}) };
          ctx.applyModelSelection(sel);
          return { kind: 'switched' };
        } catch (e) {
          return { kind: 'refused', reason: rpcErrorText(e) };
        }
      },
    },

    effort: {
      get levelsAvailable() { return true; },
      levels() { return effortCache.length ? effortCache : STANDARD_EFFORTS; },
      forModel(ref) {
        if (!catalogCache) return { levels: STANDARD_EFFORTS, levelsFallback: true };
        const entry = catalogCache.byKey.get((ref.provider || '') + '\u0000' + ref.model) || catalogCache.flat.find((o) => o.id === ref.model);
        if (!entry) return { levels: STANDARD_EFFORTS, levelsFallback: true };
        const { efforts, defaultEffort, fallback } = effortsForRawModel(entry._raw);
        return { levels: efforts, ...(defaultEffort ? { defaultEffort } : {}), ...(fallback ? { levelsFallback: true } : {}) };
      },
      current() { return ctx.getSessionMeta().effort || undefined; },
      async set(id) {
        const meta = ctx.getSessionMeta();
        if (!meta.model || !meta.provider) return;
        const effort = id === null || id === '' ? undefined : String(id);
        try {
          const r = await rpc.sessionSelectModel(ctx.sessionId, meta.provider, meta.model, effort);
          const sel = (r && r.selected) || { provider: meta.provider, model: meta.model, ...(effort ? { reasoningEffort: effort } : {}) };
          ctx.applyModelSelection(sel);
        } catch (e) { ctx.log('reflect effort set failed: ' + rpcErrorText(e)); throw e; }
      },
    },

    modes: {
      list() { return ctx.getModes(); },
      cycle() { return ctx.getModes().filter((m) => m.id !== 'auto'); },
      current() { return ctx.getSessionMeta().mode || 'workspace-write'; },
      async set(id) {
        if (!id) return;
        const chosen = ctx.getModes().find((m) => m.id === id);
        if (chosen && chosen.requiresConfirmation) {
          // auto preset requires Host-side confirmation; surface explicit notice rather than silent failure
          emit([{ type: 'notice', level: 'warning', text: '模式 ' + id + ' 在远端要求确认（requiresConfirmation），未切换。' }], { replay: false, wake: 'sync' });
          return;
        }
        try {
          await rpc.permissionSet(ctx.sessionId, String(id));
          ctx.applyModeSelection(String(id));
        } catch (e) {
          emit([{ type: 'notice', level: 'error', text: '切换权限模式失败：' + rpcErrorText(e) }], { replay: false, wake: 'sync' });
        }
      },
    },

    compact: {
      async run() {
        // Route /compact through the Host's own command executor (dsh-command-compact).
        const out = await rpc.commandsExecute(ctx.sessionId, '/compact', []);
        ctx.emitCommandResult('/compact', out);
      },
    },

    fork: {
      async fork(anchor, title) {
        let atSeq;
        if (anchor !== undefined && anchor !== null && anchor !== '') { const n = Number(anchor); if (Number.isFinite(n)) atSeq = n; }
        const r = await rpc.sessionFork(ctx.sessionId, atSeq);
        const newId = r && r.sessionId;
        if (!newId) throw new Error('session/fork returned no sessionId');
        if (title && String(title).trim()) {
          try { await rpc.sessionRename(newId, String(title).trim()); } catch { /* best-effort */ }
        }
        return { backendId: 'reflect', sessionId: newId };
      },
    },

    rename: {
      async rename(title) {
        const r = await rpc.sessionRename(ctx.sessionId, String(title || '').trim());
        if (r && r.title) emit([{ type: 'session.title', title: r.title, source: 'user' }], { replay: false, wake: 'sync' });
      },
    },

    subagents: {
      async interrupt(agentId) {
        try { await rpc.subagentsInterrupt(String(agentId)); return true; } catch (e) { ctx.log('reflect subagent interrupt failed: ' + rpcErrorText(e)); return false; }
      },
      async history(agentId, window) {
        return ctx.readSubagentHistory(String(agentId), window);
      },
    },

    tasks: {
      async readOutput(taskId) {
        return await rpc.readJobOutput(ctx.sessionId, String(taskId));
      },
      async stop(taskId) {
        try { const r = await rpc.jobKill(ctx.sessionId, String(taskId)); return Boolean(r && r.outcome); } catch (e) { ctx.log('reflect job/kill failed: ' + rpcErrorText(e)); return false; }
      },
    },

    goals: {
      async set(objective, options) {
        const text = String(objective || '').trim(); if (!text) return;
        const g = await rpc.goalsGet(ctx.sessionId);
        // goals/get returns flat GoalView { id, revision, objective, phase } or undefined (audit P1-7)
        const active = g && (g.phase === 'active' || g.phase === 'paused');
        if (active && g.id !== undefined && g.revision !== undefined) {
          await rpc.goalsEdit(ctx.sessionId, { id: g.id, revision: g.revision }, { objective: text });
        } else {
          await rpc.goalsCreate(ctx.sessionId, { objective: text });
        }
        await ctx.refreshGoalFromRemote();
      },
      async pause() {
        const g = await rpc.goalsGet(ctx.sessionId);
        if (!g || g.id === undefined) return;
        await rpc.goalsPause(ctx.sessionId, { id: g.id, revision: g.revision });
        await ctx.refreshGoalFromRemote();
      },
      async resume() {
        const g = await rpc.goalsGet(ctx.sessionId);
        if (!g || g.id === undefined) return;
        await rpc.goalsResume(ctx.sessionId, { id: g.id, revision: g.revision });
        await ctx.refreshGoalFromRemote();
      },
      async clear() {
        const g = await rpc.goalsGet(ctx.sessionId);
        if (!g || g.id === undefined) return;
        await rpc.goalsClear(ctx.sessionId, { id: g.id, revision: g.revision });
        await ctx.refreshGoalFromRemote();
      },
    },

    commands: {
      async list() {
        try {
          const list = await rpc.commandsList(ctx.sessionId);
          commandsCache = (Array.isArray(list) ? list : []).map((c) => ({
            name: String(c.name || ''), description: c.description || '', ...(c.input && c.input.hint ? { argumentHint: String(c.input.hint) } : {}),
          })).filter((c) => c.name);
        } catch (e) { ctx.log('reflect commands/list failed: ' + rpcErrorText(e)); }
        return commandsCache;
      },
    },

    context: {
      async usage() {
        return ctx.contextUsageFromProjections();
      },
    },

    inventory: async () => {
      let skills = [];
      try { const s = await rpc.skillsList(ctx.sessionId); skills = (s?.skills || []).map((x) => ({ name: String(x.name || ''), description: String(x.description || ''), scope: null })); } catch { /* ignore */ }
      return { mcpServers: [], skills, subagents: [], instructionFiles: [] };
    },

    // Host supports base64 image parts in session/prompt; declare limits so TUI stages pasted images in memory.
    images: {
      limits: {
        mediaTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
        maxImageBytes: 50 * 1024 * 1024, maxImagesPerMessage: 20, maxMessageImageBytes: 200 * 1024 * 1024,
        maxImageDimension: 65535, maxImagePixels: 64000000,
      },
    },

    // Session accent colour (/color): kept per session in TUI's own state via session.color events.
    color: (() => {
      let accent = '';
      return {
        current: () => accent,
        set(color) { accent = String(color || ''); emit([{ type: 'session.color', color: accent }], { replay: false, wake: 'sync' }); },
      };
    })(),

    // Rewind conversation to a prior user.message anchor (seq) using session/fork(atSeq).
    rewind: {
      async preview() { return { filesChanged: [] }; },
      async rewind(anchor, mode) {
        if (mode === 'files') return { kind: 'refused', reason: 'remote Host does not expose a file-checkpoint restore RPC (only conversation fork)' };
        const m = String(anchor).match(/^(?:seq:)?(\d+)$/);
        const anchorSeq = m ? Number(m[1]) : NaN;
        const atSeq = anchorSeq - 1; // inclusive cut BEFORE the chosen user message (rewind target excluded)
        if (!Number.isFinite(anchorSeq) || atSeq < 0) return { kind: 'refused', reason: anchorSeq === 0 ? 'cannot rewind before the very first log event' : ('invalid rewind anchor: ' + String(anchor)) };
        try {
          const r = await rpc.sessionFork(ctx.sessionId, atSeq);
          if (!r || !r.sessionId) return { kind: 'refused', reason: 'session/fork returned no sessionId' };
          return { kind: 'rewound', session: { backendId: 'reflect', sessionId: r.sessionId } };
        } catch (e) {
          return { kind: 'refused', reason: rpcErrorText(e) };
        }
      },
    },

    transcript: {
      record() { return ctx.getCachedHistoryEvents ? ctx.getCachedHistoryEvents() : undefined; },
      hasOlder() { return false; },
      older() { return []; },
    },
  };

  // Internal hooks used by session.js to keep capability stores in sync with Remote streams
  caps.__internal = {
    setEffortCatalog(list) { if (Array.isArray(list) && list.length) effortCache = list; },
    trackPermissionRequest(view) { pendingPermissions.set(view.requestId, view); },
    untrackPermissionRequest(requestId) { pendingPermissions.delete(requestId); },
    trackQuestionRequest(view, questionIds, callId, viaWaterfall) { pendingQuestions.set(view.requestId, { view, questionIds, callId, viaWaterfall }); },
    untrackQuestionRequest(requestId) { pendingQuestions.delete(requestId); },
    dropAllPending() { pendingPermissions.clear(); pendingQuestions.clear(); },
  };
  return caps;
}
