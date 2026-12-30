// Wire SessionEvent -> AgentEvent translator for the reflect backend.
// Aligned with the official dsh-tui translator (src/dsh-adapter/backend/translate.ts):
// message source kinds, goal rounds, request/header.config, subagent/question suppressed cards,
// background job acks (task.start / task.output), compaction checkpoints and TranscriptImage facades.

const NO_EVENTS = Object.freeze([]);
const OTHER_DELTA = Object.freeze({ kind: 'other' });
const QUESTION = Object.freeze({ card: 'question' });
const SUBAGENT = Object.freeze({ card: 'subagent' });
const TODO = Object.freeze({ card: 'todo' });
const BACKGROUND_START_ACK = /^started background job (\S+)/;
const SUBAGENT_TOOL_NAMES = new Set(['task', 'subagent', 'agent', 'spawn_agent', 'delegate', 'spawn_subagent', 'spawn_teammate', 'subagent_fork', 'subagent_claude_code', 'subagent_codex', 'spawn_task']);
const PRESET_ALIASES = new Map([['code', ['ptc']], ['ptc', ['code']]]);

function isSubagentToolName(name) { return SUBAGENT_TOOL_NAMES.has(String(name || '').toLowerCase()); }

function textOf(content) {
  return (content || []).map((b) => (b && b.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('').trim();
}
function firstTextOf(content) {
  const b = (content || []).find((x) => x && x.type === 'text' && typeof x.text === 'string');
  return b ? b.text.trim() : '';
}
function contentBlocks(content) {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  if (Array.isArray(content)) return content.filter((b) => b && typeof b === 'object');
  return [];
}
function usageDelta(u) {
  if (!u || typeof u !== 'object') return undefined;
  const out = {};
  for (const [k, src] of [['input', 'inputTokens'], ['output', 'outputTokens'], ['cacheRead', 'cacheReadTokens'], ['cacheWrite', 'cacheWriteTokens']]) {
    if (typeof u[src] === 'number') out[k] = u[src];
  }
  return Object.keys(out).length ? out : undefined;
}
function turnEndReason(reason) {
  if (!reason || typeof reason !== 'object') return { kind: 'completed' };
  switch (reason.kind) {
    case 'aborted': return reason.reason?.kind === 'disposed' ? { kind: 'aborted', cause: 'disposed' } : { kind: 'aborted' };
    case 'completed': case 'interrupted': case 'blocked': return { kind: reason.kind };
    case 'error': return { kind: 'error', message: String(reason.error?.message ?? 'error'), ...(reason.error?.code ? { category: String(reason.error.code) } : {}) };
    default: return { kind: 'other', label: String(reason.kind ?? 'other') };
  }
}
function deltaOf(chunk) {
  if (!chunk || typeof chunk !== 'object') return OTHER_DELTA;
  switch (chunk.type) {
    case 'text-delta': return typeof chunk.text === 'string' ? { kind: 'text', text: chunk.text } : OTHER_DELTA;
    case 'reasoning-delta': return typeof chunk.text === 'string' ? { kind: 'reasoning', text: chunk.text } : OTHER_DELTA;
    case 'tool-call-delta': return { kind: 'tool-args', callId: chunk.id ?? '', partialJson: chunk.argumentsDelta ?? '', ...(chunk.name ? { name: chunk.name } : {}) };
    default: return OTHER_DELTA;
  }
}
function isCompactionSource(kind) {
  return kind === 'compaction' || kind === 'compaction-summary' || kind === 'spine-checkpoint';
}

// Build a lazy TranscriptImage facade backed by the remote session/attachment endpoint.
function transcriptImagesOf(content, imageReader) {
  const blocks = Array.isArray(content) ? content : [];
  const out = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!b || b.type !== 'image') continue;
    if (typeof b.data === 'string' && b.data) {
      const data = b.data;
      out.push({
        id: String(b.id || ('inline:' + i + ':' + data.length)), width: Number(b.width) || 0, height: Number(b.height) || 0,
        mediaType: b.mediaType || 'image/png',
        ...(typeof b.name === 'string' ? { name: b.name } : {}),
        read: async () => Uint8Array.from(Buffer.from(data, 'base64')),
      });
      continue;
    }
    const ref = b.attachment || b.ref || b.image || b;
    if (ref && typeof ref === 'object' && imageReader) {
      const id = String(ref.id || ref.attachmentId || ref.hash || ('img:' + i));
      out.push({
        id, width: Number(ref.width || ref.originalDimensions?.width) || 0, height: Number(ref.height || ref.originalDimensions?.height) || 0,
        ...(ref.mediaType ? { mediaType: ref.mediaType } : {}), ...(typeof ref.name === 'string' ? { name: ref.name } : {}),
        ...(typeof ref.bytes === 'number' ? { bytes: ref.bytes } : {}),
        read: (signal) => imageReader(ref, signal),
      });
    }
  }
  return out;
}

function todoPanelItems(data) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.todos)) return undefined;
  const valid = data.todos.every((it) => it && typeof it === 'object' && typeof it.content === 'string' && (it.status === 'pending' || it.status === 'in_progress' || it.status === 'completed'));
  return valid ? data.todos.map((it) => ({ content: it.content, status: it.status })) : undefined;
}

function parseJobOutputId(argsJson) {
  try { const j = JSON.parse(argsJson || '{}'); return typeof j.job_id === 'string' && j.job_id ? j.job_id : undefined; } catch { return undefined; }
}
function toolCommandOf(argsJson) {
  try { const j = JSON.parse(argsJson || '{}'); return typeof j.command === 'string' ? j.command : (typeof j.text === 'string' ? j.text : undefined); } catch { return undefined; }
}

function toolErrorText(event, content) {
  const e = event.data && event.data.error;
  if (e && typeof e.message === 'string' && e.message) return e.message;
  if (typeof e === 'string' && e) return e;
  return textOf(content) || 'tool error';
}

/** Create a per-session translator: translateEvent(raw) -> AgentEvent[], translateFrame(frame) -> AgentEvent[]. */
export function createReflectTranslator(options = {}) {
  let lastStreamRevision = -1;
  let promptSeen = false;
  let lastTurn = 1;
  let lastStep = 1;
  const openCalls = new Map();
  const compactionPreviews = new Map();
  const commandNames = new Map();

  function translateUserMessage(event) {
    const data = event.data ?? {};
    const content = contentBlocks(data.content);
    const sk = data.source && typeof data.source.kind === 'string' ? data.source.kind : 'user';
    const images = transcriptImagesOf(content, options.readImage);
    const base = { type: 'user.message', id: String(data.id ?? ('seq:' + event.seq)), anchor: 'seq:' + event.seq, seq: event.seq, time: typeof event.time === 'number' ? event.time : Date.now(), blocks: content, ...(images.length && sk === 'user' ? { images } : {}) };

    if (isCompactionSource(sk)) {
      const text = textOf(content);
      return [{ ...base, source: 'compaction', text, ...(sk === 'spine-checkpoint' ? { compactionScope: 'partial' } : {}) }];
    }
    if (sk === 'goal') {
      const round = Number(data.source.round) || 0;
      if (round > 0) return [{ type: 'goal.change', operation: 'round', round }];
      if (data.source.change && data.source.change.kind === 'goal/change') return [goalChangeOf(data.source.change)];
      return NO_EVENTS;
    }
    // A backend slash command whose output is rendered as a user-facing report (no model bubble).
    if (sk === 'command' || sk === 'command-output') {
      return [{ ...base, source: 'command-output', text: firstTextOf(content) || textOf(content), displayLive: true }];
    }
    if (sk === 'model-selection') {
      return [{ type: 'notice', level: 'info', text: textOf(content) }];
    }
    if (data.source && data.source.kind === 'team-message') {
      return [{ ...base, source: 'team-message', ...(data.source.senderSessionId ? { sender: String(data.source.senderSessionId) } : {}), text: firstTextOf(content) || textOf(content) }];
    }
    if (sk !== 'user') return [{ ...base, source: 'injected', text: '' }];
    promptSeen = true;
    return [{ ...base, source: 'user', text: firstTextOf(content) }];
  }

  function goalChangeOf(change) {
    const out = { type: 'goal.change', operation: String(change.operation || 'edit') };
    if (change.goal !== undefined) out.goal = change.goal;
    if (typeof change.roundsStarted === 'number') out.roundsStarted = change.roundsStarted;
    return out;
  }

  function translateEvent(event) {
    if (!event || typeof event.type !== 'string') return NO_EVENTS;
    const type = event.type;
    const data = event.data ?? {};
    const seq = typeof event.seq === 'number' ? event.seq : 0;
    const time = typeof event.time === 'number' ? event.time : Date.now();
    if (typeof data.turn === 'number') lastTurn = data.turn;
    if (typeof data.step === 'number') lastStep = data.step;

    if (type === 'goal/change') return [goalChangeOf(data)];

    switch (type) {
      case 'user/message': return translateUserMessage(event);
      case 'assistant/message': {
        const content = contentBlocks(data.message?.content);
        const images = transcriptImagesOf(content, options.readImage);
        return [{
          type: 'assistant.message', seq, anchor: 'seq:' + seq, turn: data.turn, step: data.step,
          attemptId: 'seq:' + seq, time, blocks: content,
          ...(images.length ? { images } : {}),
          ...(usageDelta(data.usage) ? { usage: usageDelta(data.usage) } : {}),
          ...(data.interrupted === true ? { interrupted: true } : {}),
          canonical: Array.isArray(data.stream),
        }];
      }
      case 'assistant/attempt': return [{ type: 'assistant.attempt.end', attemptId: 'seq:' + seq, outcome: 'abandoned', turn: data.turn, step: data.step }];
      case 'tool/call': {
        const callId = data.callId;
        const name = String(data.name || '');
        const base = { type: 'tool.call', seq, anchor: String(seq), turn: data.turn, step: data.step, callId, name, argsJson: typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? {}), time };
        if (name === 'ask_user_question') { openCalls.set(callId, { name, args: base.argsJson, card: false }); return [{ ...base, presentation: QUESTION }]; }
        if (isSubagentToolName(name)) {
          let subLabel = '';
          try { const a = typeof data.arguments === 'string' ? JSON.parse(data.arguments) : (data.arguments || {}); subLabel = String(a.description || a.name || a.prompt || '').trim(); } catch { subLabel = ''; }
          subLabel = subLabel.replace(/\s+/g, ' ').slice(0, 60) || '委派任务';
          openCalls.set(callId, { name, args: base.argsJson, card: true, subagent: true });
          return [{ ...base, presentation: { card: 'generic', title: '子代理 · ' + subLabel } }];
        }
        if (name === 'todo_write' || name === 'update_plan') { openCalls.set(callId, { name, args: base.argsJson, card: false, todo: true }); return [{ ...base, presentation: TODO }]; }
        openCalls.set(callId, { name, args: base.argsJson, card: true });
        return [base];
      }
      case 'tool/result': {
        const msg = data.message || {};
        const callId = msg.source?.callId ?? msg.toolCallId ?? '';
        const call = openCalls.get(callId);
        openCalls.delete(callId);
        const content = contentBlocks(msg.content);
        const isError = data.error !== undefined || msg.isError === true;
        const text = !isError ? textOf(content) : '';
        const images = call && call.card && !isError ? transcriptImagesOf(content, options.readImage) : [];
        const result = {
          type: 'tool.result', seq, turn: data.turn, step: data.step, callId, isError, time,
          content, text,
          ...(images.length ? { images } : {}),
          ...(isError ? { errorText: toolErrorText(event, content) } : {}),
          ...(data.meta !== undefined ? { meta: data.meta } : {}),
        };
        const events = [result];
        if (call && call.card && !isError) {
          if (call.name === 'job_output' && text !== '') { const id = parseJobOutputId(call.args); if (id) events.push({ type: 'task.output', taskId: id, text, time, callId }); }
          const ack = BACKGROUND_START_ACK.exec(text);
          if (ack) { const command = toolCommandOf(call.args); if (command) events.push({ type: 'task.start', taskId: ack[1], kind: 'shell', description: '', command, callId, background: true, time }); }
        }
        return events;
      }
      case 'step/start': return [{ type: 'step.start', turn: data.turn, step: data.step }];
      case 'step/end': return [{ type: 'step.end', turn: data.turn, step: data.step }];
      case 'tool/ptc-dispatch': {
        // Inner tool call dispatched inside PTC run_code: emit paired tool.call + tool.result so TUI renders inner cards.
        const subId = String(data.subCallId ?? ('ptc-' + seq));
        const pArgs = typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? {});
        const pContent = contentBlocks(data.content);
        const pErr = data.isError === true;
        const pName = String(data.name || 'tool');
        const isPtcSub = isSubagentToolName(pName);
        let pTitle = '';
        if (isPtcSub) {
          let sl = '';
          try { const a = data.arguments && typeof data.arguments === 'object' ? data.arguments : JSON.parse(String(data.arguments || '{}')); sl = String(a.description || a.name || a.prompt || '').trim(); } catch {}
          sl = sl.replace(/\s+/g, ' ').slice(0, 60) || '委派任务';
          pTitle = '子代理 · ' + sl;
        }
        const callEv = { type: 'tool.call', seq, anchor: 'ptc:' + seq + ':' + subId, turn: data.turn ?? lastTurn, step: data.step ?? lastStep, callId: subId, name: pName, argsJson: pArgs, time, ...(isPtcSub ? { presentation: { card: 'generic', title: pTitle } } : {}) };
        const resEv = { type: 'tool.result', seq, turn: data.turn ?? lastTurn, step: data.step ?? lastStep, callId: subId, isError: pErr, time, content: pContent, text: pErr ? '' : textOf(pContent), ...(pErr ? { errorText: textOf(pContent) || 'PTC tool failed' } : {}) };
        return [callEv, resEv];
      }
      case 'tool/ptc-dispatch-start': return NO_EVENTS;
      case 'turn/start': return [{ type: 'turn.start', turn: data.turn, origin: data.origin === 'system' ? 'system' : 'user', time }];
      case 'turn/end': return [{ type: 'turn.end', turn: data.turn, reason: turnEndReason(data.reason), time }];
      case 'request/context': return typeof data.contextWindow === 'number' ? [{ type: 'context.capacity', contextWindow: data.contextWindow }] : NO_EVENTS;
      case 'request/header': {
        // Official payload nests config under data.header.config (fall back to data.config for robustness).
        const config = data.header?.config || data.config || {};
        const effort = config.reasoningEffort;
        const headerModel = config.model;
        const out = [{ type: 'request.header', model: typeof headerModel === 'string' && headerModel ? headerModel : undefined, effort: typeof effort === 'string' ? effort : undefined }];
        const sys = data.header?.system ?? data.system;
        if (typeof sys === 'string') out.push({ type: 'system.prompt', text: sys });
        return out;
      }
      case 'system/message': return [{ type: 'system.prompt', text: textOf(data.message?.content ?? data.content) }];
      case 'session/title': {
        const srcKind = data.source && typeof data.source.kind === 'string' ? data.source.kind : 'auto';
        return typeof data.title === 'string' ? [{ type: 'session.title', title: data.title, source: srcKind === 'user' ? 'user' : 'auto' }] : NO_EVENTS;
      }
      case 'session/color': return [{ type: 'session.color', color: typeof data.color === 'string' ? data.color : '' }];
      case 'working-directory/changed': return typeof data.cwd === 'string' && data.cwd ? [{ type: 'session.cwd', cwd: data.cwd }] : NO_EVENTS;
      case 'command/run': {
        if (data.commandId) commandNames.set(String(data.commandId), String(data.name || ''));
        return NO_EVENTS;
      }
      case 'command/done': {
        const cid = String(data.commandId || ('seq:' + seq));
        const nm = commandNames.get(cid) || '';
        commandNames.delete(cid);
        const txt = typeof data.text === 'string' ? data.text : '';
        const label = nm ? ('/' + nm) : 'command';
        return [{
          type: 'user.message', id: 'cmd-' + cid, anchor: String(seq), seq, time,
          source: 'command-output', text: txt, blocks: [{ type: 'text', text: txt }], displayLive: true, label,
        }];
      }
      case 'permission/preset': return typeof data.preset === 'string' ? [{ type: 'mode.changed', modeId: data.preset }] : NO_EVENTS;
      case 'sandbox/mode': case 'approval/policy': return NO_EVENTS;
      case 'agent-preset/selected': {
        const preset = typeof data.agentPreset === 'string' ? data.agentPreset : 'unknown';
        const aliases = PRESET_ALIASES.get(preset);
        return [{ type: 'preset.selected', preset, ...(aliases ? { aliases } : {}) }];
      }
      case 'compaction/start': return [{ type: 'compaction.start', trigger: data.sourceCommandId ? 'manual' : 'auto', cancellable: false, time }];
      case 'compaction/summary': return data.summary ? [{ type: 'compaction.progress', outputChars: textOf(data.summary).length || JSON.stringify(data.summary).length }] : NO_EVENTS;
      case 'compaction/end': return [{ type: 'compaction.end', ok: !data.error, ...(data.error ? { error: String(data.error) } : {}), time }];
      case 'todo/write': { const items = todoPanelItems(data); return items ? [{ type: 'todo.write', items }] : NO_EVENTS; }
      case 'assistant/chunk': {
        const chunk = data.chunk ?? data;
        return [{ type: 'assistant.delta', attemptId: 'seq:' + seq, index: chunk.index ?? 0, time, turn: data.turn, step: data.step, seq, delta: deltaOf(chunk) }];
      }
      default:
        // Non-model-surface audit events do not belong in transcript: return nothing by default,
        // only known plugin presentable names are passed to custom.
        return NO_EVENTS;
    }
  }

  function translateFrame(frame) {
    if (!frame || typeof frame !== 'object') return NO_EVENTS;
    if (typeof frame.revision === 'number') {
      if (frame.revision <= lastStreamRevision) return NO_EVENTS;
      lastStreamRevision = frame.revision;
    }
    const attemptId = String(frame.attemptId ?? '');
    if (frame.type === 'start') return [{ type: 'assistant.attempt.start', attemptId, turn: frame.turn, step: frame.step }];
    if (frame.type === 'end') {
      const outcome = frame.outcome || {};
      const discarded = outcome.kind === 'abandoned' || outcome.eventType === 'assistant/attempt';
      return [{ type: 'assistant.attempt.end', attemptId, outcome: discarded ? 'abandoned' : 'committed' }];
    }
    if (frame.type === 'chunk') {
      return [{ type: 'assistant.delta', attemptId, index: frame.index ?? 0, time: typeof frame.time === 'number' ? frame.time : Date.now(), delta: deltaOf(frame.chunk) }];
    }
    return NO_EVENTS;
  }

  function reset() { lastStreamRevision = -1; promptSeen = false; openCalls.clear(); compactionPreviews.clear(); commandNames.clear(); }
  function resetRevisionFence() { lastStreamRevision = -1; }
  return { translateEvent, translateFrame, reset, resetRevisionFence };
}

/** Build the opening session.ready event from the session summary/projection and header. */
export function readyEvent(summary, header, options = {}) {
  const pv = summary && summary.projections && summary.projections.values ? summary.projections.values : (summary && summary.projections) || {};
  const ms = pv.modelSelection || {};
  const sel = ms.next || ms.lastUsed || {};
  const title = pv.title && typeof pv.title === 'object' ? (pv.title.text || pv.title.value || pv.title.title || '') : (typeof pv.title === 'string' ? pv.title : '');
  const cwd = (header && header.cwd) || summary?.cwd || '';
  const permObj = pv.permissions && typeof pv.permissions === 'object' ? pv.permissions : {};
  const perms = typeof permObj === 'string' ? permObj : permObj.currentValue;
  const cp = pv.contextPressure || {};
  const limits = pv.imageLimits || {};
  const model = typeof options.model === 'string' ? options.model : (typeof sel.model === 'string' ? sel.model : '');
  const provider = typeof options.provider === 'string' ? options.provider : (typeof sel.provider === 'string' ? sel.provider : undefined);
  const effort = typeof sel.reasoningEffort === 'string' && sel.reasoningEffort ? sel.reasoningEffort : (typeof options.effort === 'string' ? options.effort : undefined);
  const ctxWin = typeof cp.contextWindow === 'number' ? cp.contextWindow : (typeof options.contextWindow === 'number' ? options.contextWindow : undefined);
  return {
    type: 'session.ready', sessionId: (header && header.id) || summary?.sessionId || '', cwd,
    model, ...(provider ? { provider } : {}), ...(effort ? { effort } : {}),
    ...(title ? { title } : {}), ...(typeof perms === 'string' && perms ? { permissionMode: perms } : {}),
    ...(typeof ctxWin === 'number' ? { contextWindow: ctxWin } : {}),
  };
}
