// Escape-sequence reassembly guard for SSH / ConPTY split reads and IME Esc collisions.
// Loaded only by `reflect-dsh-tui` (and optionally a dsh-tui child) via NODE_OPTIONS --import.
// Never modifies official dsh-tui or DSH files; activates only on TTY stdin.
//
// Failure modes prevented (verified against dsh-TUI Ink tokenizer, parseKey and PromptInput):
//   1. Ink flushes incomplete sequences after 50ms (App.tsx NORMAL_TIMEOUT). When SSH/ConPTY splits
//      an arrow key (measured `ESC` then `[D` 115ms apart), Ink dispatches a lone Escape first.
//      In PromptInput a lone Escape clears the draft, interrupts a running turn, or (on a second
//      Esc in an empty draft within 3s) rewinds session history.
//   2. If an IME-cancel Esc or real Esc is blindly concatenated with later keystrokes:
//      - `ESC` + `]` enters OSC string mode and swallows following Chinese/text into a string buffer.
//      - `ESC` + `[` + `a`..`d` forms rxvt alias CSI (`\x1b[a` etc.) which Ink maps to arrow keys —
//        and `upArrow` on the first line REPLACES the current draft with prompt history.
//      - `ESC` + `[` + `]` forms unknown CSI `\x1b[]` which Ink swallows with empty input.
//      - `ESC` + `[M` forms X10 mouse prefix and swallows the next 3 bytes (e.g. Chinese text) as payload.
//      - `ESC` + ASCII forms Alt+char (meta=true), which PromptInput drops (`!key.meta` guard).
//   3. Time-based orphan-tail filters wrongly swallow user-typed `[D` or `[abc]` brackets.
//
// Safety invariants:
//   A. A released standalone Escape is emitted as self-terminating CSI-u `ESC[27u`, which Ink parses
//      byte-for-byte identically to a flushed bare `\x1b` (`escape:true, meta:true, input:""`) yet never
//      stays open to merge with subsequent input bytes.
//   B. Cross-read sequence synthesis is strictly WHITELISTED to real key / mouse / terminal-reply CSI and
//      SS3 grammars. Lowercase rxvt aliases (`[a`-`[d`), bare `]`, `[M` and unknown CSI shapes are NEVER
//      synthesized across reads — they are emitted as standalone Escape + literal text.
//   C. A lone cross-read `[` (Esc then `[` as separate human keystrokes) is never held open waiting for a
//      later letter: Escape and literal `[` are emitted immediately. CSI parameter continuation is only
//      held open when `[` arrived together with ESC (same burst) and only for whitelisted finals.
//   D. Physical Alt+ASCII is only forwarded when ESC and the ASCII byte arrive in the same read chunk.
//   E. Bracketed paste (`ESC[200~` ... `ESC[201~`) and same-read OSC replies pass 100% verbatim.

const FLAG = Symbol.for('dsh-tui-reflect.stdinEscGuard.v5');
export const ESCAPE_KEY_SEQUENCE = Buffer.from([0x1b, 0x5b, 0x32, 0x37, 0x75]); // \x1b[27u
const PASTE_START = Buffer.from([0x1b, 0x5b, 0x32, 0x30, 0x30, 0x7e]); // \x1b[200~
const PASTE_END = Buffer.from([0x1b, 0x5b, 0x32, 0x30, 0x31, 0x7e]); // \x1b[201~

function utf8CharLen(b) {
  if (b < 0x80) return 1;
  if (b >= 0xc2 && b <= 0xdf) return 2;
  if (b >= 0xe0 && b <= 0xef) return 3;
  if (b >= 0xf0 && b <= 0xf4) return 4;
  return 1;
}

function isWhitelistCsi(seqLatin1) {
  const body = seqLatin1.slice(1); // starts with "["
  if (/^\[[A-DHFZ]$/.test(body)) return true; // arrows, Home, End, Shift+Tab
  if (/^\[\[[A-E]$/.test(body)) return true; // linux console F1-F5
  if (/^\[\d+~$/.test(body)) return true; // Home/End/Ins/Del/PgUp/PgDn, F5-F12, paste markers
  if (/^\[\d+[A-H]$/.test(body)) return true; // rxvt/console numeric modifier cursor keys (e.g. [2A, [5D)
  if (/^\[\d+;\d+[A-H~]$/.test(body)) return true; // xterm modifier cursor / F / Home / End keys
  if (/^\[<\d+;\d+;\d+[Mm]$/.test(body)) return true; // SGR mouse
  // Terminal status replies (DA1/DA2, CPR, DECRPM) so split replies never leak as text into prompt:
  if (/^\[\??\??[?\d;]*c$/.test(body) || /^\[>[\d;]*c$/.test(body) || /^\[\d+;\d+R$/.test(body) || /^\[\?[\d;]+[uy]$/.test(body)) return true;
  return false;
}

// Inspect CSI at hold[0..]. Only called when hold[0]===0x1b and hold[1]===0x5b.
// opts.allowX10: whether X10 mouse payload framing may be used (requires same-read [M introducer).
function matchCsi(hold, allowX10) {
  if (allowX10 && hold.length >= 3 && hold[2] === 0x4d) {
    if (hold.length >= 6) return { kind: 'complete', len: 6, x10: true };
    if (hold[3] !== undefined && (hold[3] < 0x20 || hold[3] === 0x1b)) return { kind: 'complete', len: 3 };
    return { kind: 'incomplete' };
  }
  let i = 2;
  while (i < hold.length && hold[i] >= 0x30 && hold[i] <= 0x3f) i++;
  while (i < hold.length && hold[i] >= 0x20 && hold[i] <= 0x2f) i++;
  if (i >= hold.length) return { kind: 'incomplete' };
  const fin = hold[i];
  if (fin >= 0x40 && fin <= 0x7e) return { kind: 'complete', len: i + 1 };
  return { kind: 'abort' };
}

export function installStdinGuard(stream = process.stdin) {
  if (!stream || stream[FLAG] || !stream.isTTY) return false;
  Object.defineProperty(stream, FLAG, { value: true });

  const numEnv = (name, def, min, max) => {
    const n = Number(process.env[name]);
    return Number.isFinite(n) && n >= min && n <= max ? n : def;
  };
  // Max wait for a lone ESC from an earlier read to receive its sequence tail.
  const ESC_HOLD_MS = numEnv('DSH_TUI_ESC_HOLD_MS', 350, 60, 2000);
  // Rolling max inter-chunk gap once an open CSI sequence (starting with ESC[ in one burst) is held.
  const SEQ_HOLD_MS = numEnv('DSH_TUI_SEQ_HOLD_MS', 220, 40, 2000);
  // Gap below which bytes belong to one physical terminal write (TCP/PTY segmentation vs human keystrokes).
  const SAME_BURST_MS = numEnv('DSH_TUI_SAME_BURST_MS', 25, 2, 80);

  const realPush = stream.push.bind(stream);
  let hold = Buffer.alloc(0);
  let timer = null;
  let inPaste = false;
  // True when ESC at hold[0] came from an earlier push() call than the bytes after it.
  let escCrossRead = false;
  // True when hold starts with ESC[ where `[` was present in the same burst as ESC.
  let bracketSameBurst = false;
  // True when `]`/`P`/`_` string introducer was present in the same burst as ESC.
  let strIntroSameBurst = false;
  let firstHoldAt = 0;
  let lastChunkAt = 0;

  function pushOut(b) { if (b && b.length > 0) realPush(b); }
  function pushEscape() { pushOut(ESCAPE_KEY_SEQUENCE); }
  function clearTimer() { if (timer) { clearTimeout(timer); timer = null; } }
  function armTimer(ms) {
    clearTimer();
    timer = setTimeout(onTimeout, Math.max(1, ms));
    if (timer.unref) timer.unref();
  }

  function resetHoldFlags() {
    escCrossRead = false;
    bracketSameBurst = false;
    strIntroSameBurst = false;
  }

  function emitPlain(endOfStream) {
    while (hold.length > 0 && hold[0] !== 0x1b) {
      const need = utf8CharLen(hold[0]);
      if (hold.length < need && !endOfStream) return false;
      const take = Math.min(hold.length, need);
      pushOut(Buffer.from(hold.subarray(0, take)));
      hold = hold.subarray(take);
    }
    if (hold.length === 0) resetHoldFlags();
    return hold.length === 0;
  }

  function releaseEscapeAndText() {
    pushEscape();
    hold = hold.subarray(1);
    resetHoldFlags();
  }

  function drain(endOfStream) {
    while (hold.length > 0) {
      if (inPaste) {
        const idx = hold.indexOf(PASTE_END);
        if (idx === -1) {
          let keep = 0;
          if (!endOfStream) {
            for (let k = 1; k <= Math.min(PASTE_END.length - 1, hold.length); k++) {
              let ok = true;
              for (let j = 0; j < k; j++) if (hold[hold.length - k + j] !== PASTE_END[j]) { ok = false; break; }
              if (ok) keep = k;
            }
          }
          if (hold.length - keep > 0) pushOut(Buffer.from(hold.subarray(0, hold.length - keep)));
          hold = hold.subarray(hold.length - keep);
          return;
        }
        pushOut(Buffer.from(hold.subarray(0, idx + PASTE_END.length)));
        hold = hold.subarray(idx + PASTE_END.length);
        inPaste = false;
        resetHoldFlags();
        continue;
      }
      if (hold[0] !== 0x1b) {
        if (!emitPlain(endOfStream)) return;
        if (hold.length === 0) return;
        continue;
      }
      if (hold.length === 1) {
        if (endOfStream) releaseEscapeAndText();
        return;
      }
      const b1 = hold[1];

      // Cross-read lone ESC followed by `[` or `O` stays held for a bounded window (like tmux escape-time).
      // On completion, ONLY whitelisted terminal key sequences are emitted; anything else (including `[a`,
      // `[]`, `[M`) falls back to standalone Escape (CSI-u 27u) + literal characters below.

      if (b1 === 0x5b) { // CSI
        const r = matchCsi(hold, !escCrossRead);
        if (r.kind === 'incomplete') {
          if (endOfStream) { releaseEscapeAndText(); continue; }
          return;
        }
        if (r.kind === 'abort') { releaseEscapeAndText(); continue; }
        const seq = Buffer.from(hold.subarray(0, r.len));
        // If sequence crossed read boundaries after ESC, only whitelist shapes may be synthesized.
        if (escCrossRead) {
          if (r.x10 || !isWhitelistCsi(seq.toString('latin1'))) { releaseEscapeAndText(); continue; }
        }
        hold = hold.subarray(r.len);
        resetHoldFlags();
        if (seq.equals(PASTE_START)) { pushOut(seq); inPaste = true; continue; }
        pushOut(seq);
        continue;
      }

      if (b1 === 0x4f) { // SS3 ESC O <final>
        if (hold.length < 3) {
          if (endOfStream) { releaseEscapeAndText(); continue; }
          return;
        }
        const fin = hold[2];
        if (fin < 0x40 || fin > 0x7e) { releaseEscapeAndText(); continue; }
        const seq = Buffer.from(hold.subarray(0, 3));
        if (escCrossRead && !/^\x1bO[A-Z]$/.test(seq.toString('latin1'))) {
          releaseEscapeAndText();
          continue;
        }
        pushOut(seq);
        hold = hold.subarray(3);
        resetHoldFlags();
        continue;
      }

      if (b1 === 0x1b) {
        // Consecutive ESC: emit first as standalone Escape; the second starts its own hold cycle
        // (prevents raw `\x1b\x1b` from being collapsed into a single Meta+Esc by Ink).
        pushEscape();
        hold = hold.subarray(1);
        firstHoldAt = Date.now();
        lastChunkAt = firstHoldAt;
        resetHoldFlags();
        continue;
      }

      if (b1 === 0x5d || b1 === 0x50 || b1 === 0x5f) { // OSC / DCS / APC
        if (escCrossRead && !strIntroSameBurst) {
          // `ESC` then `]` across reads: NEVER enter OSC mode (would black-hole following text).
          releaseEscapeAndText();
          continue;
        }
        const isOsc = b1 === 0x5d;
        let termIdx = -1, termLen = 0;
        for (let i = 2; i < hold.length; i++) {
          if (isOsc && hold[i] === 0x07) { termIdx = i; termLen = 1; break; }
          if (hold[i] === 0x1b && i + 1 < hold.length && hold[i + 1] === 0x5c) { termIdx = i; termLen = 2; break; }
        }
        if (termIdx !== -1) {
          pushOut(Buffer.from(hold.subarray(0, termIdx + termLen)));
          hold = hold.subarray(termIdx + termLen);
          resetHoldFlags();
          continue;
        }
        if (endOfStream) { releaseEscapeAndText(); continue; }
        return; // wait for OSC terminator (caller arms bounded timer)
      }

      // Same-burst ESC + non-ASCII character (CJK / IME commit): Ink's parseKey strips the ESC and
      // emits the character with meta=false, escape=false. Relaying both bytes together prevents
      // both OSC/CSI swallowing and a spurious draft-clearing Escape.
      if (!escCrossRead && b1 >= 0x80) {
        const need = utf8CharLen(b1);
        if (hold.length < 1 + need && !endOfStream) return;
        const take = Math.min(need, hold.length - 1);
        pushOut(Buffer.from(hold.subarray(0, 1 + take)));
        hold = hold.subarray(1 + take);
        resetHoldFlags();
        continue;
      }
      // Same-burst physical Alt+ASCII / Alt+Enter / Alt+Backspace
      if (!escCrossRead && ((b1 >= 0x20 && b1 <= 0x7e) || b1 < 0x20 || b1 === 0x7f)) {
        pushOut(Buffer.from(hold.subarray(0, 2)));
        hold = hold.subarray(2);
        resetHoldFlags();
        continue;
      }
      releaseEscapeAndText();
    }
  }

  function onTimeout() {
    timer = null;
    if (hold.length === 0) return;
    // If holding a complete CSI string (OSC) that never terminated, release cleanly via releaseEscapeAndText
    // once SEQ_HOLD_MS expired (bounded OSC stall, never 500ms Ink string timeout).
    drain(true);
    if (hold.length > 0) armTimer(SEQ_HOLD_MS);
  }

  stream.push = function (chunk, encoding) {
    if (chunk === null || chunk === undefined) {
      clearTimer();
      drain(true);
      return realPush(chunk, encoding);
    }
    const buf = Buffer.isBuffer(chunk) ? Buffer.from(chunk) : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8');
    if (buf.length === 0) return true;

    const now = Date.now();
    const prevLen = hold.length;
    hold = hold.length ? Buffer.concat([hold, buf]) : Buffer.from(buf);

    if (prevLen === 0) {
      firstHoldAt = now;
      resetHoldFlags();
      // If buffer starts with ESC followed immediately by `[` or `]`/`P`/`_` in this same chunk, record same-burst.
      if (hold.length >= 2 && hold[0] === 0x1b) {
        if (hold[1] === 0x5b) bracketSameBurst = true;
        if (hold[1] === 0x5d || hold[1] === 0x50 || hold[1] === 0x5f) strIntroSameBurst = true;
      }
    } else {
      const gap = now - lastChunkAt;
      if (hold[0] === 0x1b) {
        if (prevLen === 1) {
          // hold was a lone ESC from a previous push.
          escCrossRead = true;
          // If `[` arrived in a separate push but within SAME_BURST_MS (TCP segment split), still allow
          // holding incomplete CSI params for a short window — whitelist check still applies on completion.
          if (buf[0] === 0x5b && gap <= SAME_BURST_MS) bracketSameBurst = true;
          if ((buf[0] === 0x5d || buf[0] === 0x50 || buf[0] === 0x5f) && gap <= SAME_BURST_MS) strIntroSameBurst = true;
        } else if (escCrossRead || gap > SAME_BURST_MS) {
          // Continuing an open CSI whose bytes arrive in later reads. Preserve pure same-burst X10 framing.
          if (!(hold.length <= 6 && hold[1] === 0x5b && hold[2] === 0x4d && prevLen >= 3 && !escCrossRead && gap <= SEQ_HOLD_MS)) {
            escCrossRead = true;
          }
        }
      } else {
        // Non-ESC leading bytes (plain text or partial UTF-8). Track gap normally.
      }
    }
    lastChunkAt = now;

    drain(false);
    if (hold.length > 0) {
      let budget;
      if (hold[0] === 0x1b && hold.length === 1) {
        budget = ESC_HOLD_MS - (now - firstHoldAt);
      } else if (hold[0] === 0x1b) {
        // Open CSI / OSC started with ESC: rolling SEQ_HOLD_MS capped by absolute lifetime of ESC_HOLD_MS + SEQ_HOLD_MS.
        const absRemaining = ESC_HOLD_MS + SEQ_HOLD_MS - (now - firstHoldAt);
        budget = Math.min(SEQ_HOLD_MS, Math.max(20, absRemaining));
        if (absRemaining <= 0) budget = 20;
      } else {
        budget = SEQ_HOLD_MS;
      }
      armTimer(Math.max(1, budget));
    } else {
      clearTimer();
    }
    return true;
  };

  return true;
}

try { installStdinGuard(process.stdin); } catch {}
