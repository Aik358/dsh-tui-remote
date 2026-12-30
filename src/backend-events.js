// $events hub for the reflect backend: forwards approval/question waterfalls (with agentId),
// cancellation frames (so TUI panels withdraw) and emit broadcasts (session status, commands change).
// Reconnects the $events stream automatically if the remote stream or socket drops.

export class ReflectEvents {
  constructor(conn, options = {}) {
    this.conn = conn;
    this.log = options.debug || (() => {});
    this.stream = null;
    this.clientId = undefined;
    this.home = undefined;
    this.generation = 0;
    this.pending = new Map(); // eventId -> { eventId, event, agentId, request, generation, kind }
    this.pumpDone = false;
    this.closed = false;
    this.reconnectDelayMs = options.reconnectDelayMs || 1500;
    this.pendingListeners = new Set();
    this.eventListeners = new Set(); // (type, payload) => void: waterfall/cancel/emit/reset
    this.claimFilters = new Set(); // (rec) => boolean: returns true if a consumer claims ownership of this waterfall
  }

  onPendingChange(fn) { this.pendingListeners.add(fn); return () => this.pendingListeners.delete(fn); }
  onEvent(fn) { this.eventListeners.add(fn); return () => this.eventListeners.delete(fn); }
  // Register interest in waterfalls belonging to agentIds: any unclaimed waterfall is delegated via { kind:'next' }.
  addClaimFilter(fn) { this.claimFilters.add(fn); return () => this.claimFilters.delete(fn); }
  isClaimedByAny(rec) { for (const fn of this.claimFilters) { try { if (fn(rec)) return true; } catch { /* ignore */ } } return false; }
  notifyPending() { for (const fn of [...this.pendingListeners]) { try { fn(); } catch { /* listener isolation */ } } }
  emitEvent(type, payload) { for (const fn of [...this.eventListeners]) { try { fn(type, payload); } catch { /* listener isolation */ } } }

  async connect() {
    this.closed = false;
    const stream = await this.conn.openStream('$events', { args: {} }, { waitForReady: true, timeoutMs: 15000 });
    this.stream = stream;
    const ready = stream.ready || {};
    this.clientId = ready.clientId;
    this.home = ready.host && ready.host.home;
    this.generation += 1;
    this.pumpDone = false;
    const myGen = this.generation;
    this.runPump(stream, myGen);
    this.emitEvent('connected', { generation: myGen, clientId: this.clientId });
    return { generation: myGen, clientId: this.clientId, home: this.home };
  }

  async runPump(stream, generation) {
    try {
      for (;;) {
        const frame = await stream.next();
        if (!frame || stream !== this.stream || generation !== this.generation) break;
        if (frame.type === 'error') {
          this.log('reflect-events: stream error frame ' + JSON.stringify(frame.error || {}).slice(0, 160));
          break;
        }
        const v = frame.value;
        if (!v || typeof v !== 'object') continue;
        if (v.type === 'waterfall') {
          if (typeof v.eventId !== 'string') continue;
          const event = typeof v.event === 'string' ? v.event : '';
          if (event !== 'approval/request' && event !== 'user-questions/request') continue;
          const req = v.request && typeof v.request === 'object' ? { ...v.request } : {};
          delete req.agent; delete req.signal;
          const kind = event === 'approval/request' ? 'approval' : 'question';
          const rec = { eventId: v.eventId, event, agentId: typeof v.agentId === 'string' ? v.agentId : undefined, request: req, generation, kind };
          this.pending.set(v.eventId, rec);
          this.notifyPending();
          this.emitEvent('waterfall', rec);
          // Schedule delegation check on microtask: synchronous listeners that park it register claimFilters first.
          queueMicrotask(() => {
            if (this.closed || !this.pending.has(v.eventId)) return;
            if (!this.isClaimedByAny(rec)) {
              this.log('reflect-events: delegating unclaimed waterfall ' + event + ' via next');
              this.respond(v.eventId, { kind: 'next' }).catch((e) => this.log('reflect-events next delegate failed: ' + (e && e.message)));
            }
          });
          this.log('reflect-events: waterfall ' + event + ' agent=' + String(v.agentId).slice(0, 22) + ' eventId=' + v.eventId.slice(0, 12));
        } else if (v.type === 'cancel') {
          if (typeof v.eventId === 'string') {
            const rec = this.pending.get(v.eventId);
            if (this.pending.delete(v.eventId)) {
              this.notifyPending();
              this.emitEvent('cancel', rec || { eventId: v.eventId });
            }
          }
        } else if (v.type === 'emit') {
          // Forwarded host broadcast: { type:'emit', event, args }
          this.emitEvent('emit', { event: typeof v.event === 'string' ? v.event : '', args: Array.isArray(v.args) ? v.args : [] });
        }
      }
    } catch (e) {
      this.log('reflect-events pump error: ' + (e && e.message));
    } finally {
      if (generation === this.generation) {
        this.pumpDone = true;
        for (const [id, p] of [...this.pending]) if (p.generation === generation) this.pending.delete(id);
        this.notifyPending();
        if (!this.closed) {
          // All parked asks of the dead generation are void; tell listeners to withdraw UI panels.
          this.emitEvent('disconnected', { generation });
          this.scheduleReconnect();
        }
      }
    }
  }

  scheduleReconnect() {
    if (this.closed || this._reconnectTimer) return;
    this._reconnectTimer = setTimeout(async () => {
      this._reconnectTimer = null;
      if (this.closed) return;
      try {
        await this.connect();
        this.log('reflect-events: reconnected to $events');
      } catch (e) {
        this.log('reflect-events: reconnect failed (' + (e && e.message) + '), retrying');
        if (!this.closed) this.scheduleReconnect();
      }
    }, this.reconnectDelayMs);
    this._reconnectTimer.unref?.();
  }

  async respond(eventId, outcome) {
    const p = this.pending.get(eventId);
    if (!p) throw new Error('reflect-events: unknown waterfall eventId');
    const result = { clientId: this.clientId, eventId, outcome };
    await this.conn.callRpc('$events/result', { args: result }, { timeoutMs: 30000 });
    this.pending.delete(eventId);
    this.notifyPending();
  }

  close() {
    this.closed = true;
    if (this._reconnectTimer) { clearTimeout(this._reconnectTimer); this._reconnectTimer = null; }
    this.generation += 1; this.pumpDone = true; this.pending.clear(); this.notifyPending();
    try { this.stream && this.stream.close(); } catch { /* already closed */ }
    this.stream = null;
  }
}
