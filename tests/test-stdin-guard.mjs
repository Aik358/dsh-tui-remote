// Guard regression test: drives stdin-guard.mjs into the VERBATIM upstream Ink key parser
// (tests/fixtures/ink-parse-verbatim.mjs, MIT, extracted from @deepseek-harness-tui/dsh-tui@0.22.2)
// and replays key events through a faithful PromptInput draft/history model (plugin.js rules).
// Pure Node ESM, zero test framework, zero machine-specific paths. Exit code = fail count.

import { PassThrough } from 'node:stream';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
import * as ink from './fixtures/ink-parse-verbatim.mjs';
const guardModulePath = process.env.DSH_TUI_GUARD_UNDER_TEST
  ? path.resolve(process.env.DSH_TUI_GUARD_UNDER_TEST)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/stdin-guard.mjs');
const { installStdinGuard } = await import(pathToFileURL(guardModulePath).href);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const NORMAL_TIMEOUT = 50; // App.tsx NORMAL_TIMEOUT

function createGuard(env = {}) {
  const saved = {};
  for (const [k, v] of Object.entries(env)) { saved[k] = process.env[k]; process.env[k] = v; }
  const pt = new PassThrough();
  pt.isTTY = true;
  const chunks = [];
  pt.push = (chunk, enc) => {
    if (chunk !== null && chunk !== undefined) {
      chunks.push(Buffer.isBuffer(chunk) ? Buffer.from(chunk) : Buffer.from(String(chunk), enc || 'utf8'));
    }
    return true;
  };
  const ok = installStdinGuard(pt);
  for (const k of Object.keys(env)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  return {
    ok,
    push(buf) { pt.push(buf); },
    drain() { const out = Buffer.concat(chunks.splice(0, chunks.length)); return out.length ? out : null; },
    close() { try { pt.push(null); } catch {} },
  };
}

function fmtKey(key, input, ev) {
  if (ev.kind === 'response') return null;
  if (ev.kind !== 'key') return 'MOUSE';
  const mods = (key.ctrl ? 'C-' : '') + (key.meta && !key.escape ? 'M-' : '') + (key.shift ? 'S-' : '');
  if (key.upArrow) return mods + 'UP';
  if (key.downArrow) return mods + 'DOWN';
  if (key.leftArrow) return mods + 'LEFT';
  if (key.rightArrow) return mods + 'RIGHT';
  if (key.home) return mods + 'HOME';
  if (key.end) return mods + 'END';
  if (key.escape) return 'ESC';
  if (key.return) return mods + 'ENTER';
  if (key.backspace) return mods + 'BACKSPACE';
  if (key.tab) return mods + 'TAB';
  if (input) return key.meta || key.ctrl ? mods + JSON.stringify(input) : JSON.stringify(input);
  return 'KEY_OTHER';
}

function createSession(initialDraft = '', env = {}) {
  const guard = createGuard(env);
  let st = { ...ink.INITIAL_STATE, mouseReportingActive: false, win32Capable: false };
  let inkTimer = null;
  const events = [];
  let draft = initialDraft;
  let cursor = draft.length;
  let escPending = false;
  let escTimer = null;
  let rewinds = 0;
  const history = ['历史消息一：请勿覆盖我', '历史消息二'];
  let historyIndex = -1;

  function applyPromptKey(key, input) {
    if (key.escape) {
      if (draft.length > 0) { draft = ''; cursor = 0; return; }
      if (escPending) { escPending = false; if (escTimer) clearTimeout(escTimer); rewinds += 1; return; }
      escPending = true;
      escTimer = setTimeout(() => { escPending = false; }, 3000);
      if (escTimer.unref) escTimer.unref();
      return;
    }
    if (key.upArrow) {
      if (!draft.slice(0, cursor).includes('\n')) {
        historyIndex = historyIndex < 0 ? 0 : Math.max(0, historyIndex - 1);
        draft = history[historyIndex]; cursor = draft.length;
        return;
      }
      cursor = Math.max(0, cursor - 1); return;
    }
    if (key.downArrow) { if (historyIndex < 0) return; draft = ''; historyIndex = -1; cursor = 0; return; }
    if (key.home) { cursor = 0; return; }
    if (key.end) { cursor = draft.length; return; }
    if (key.leftArrow) { cursor = Math.max(0, cursor - 1); return; }
    if (key.rightArrow) { cursor = Math.min(draft.length, cursor + 1); return; }
    if (key.backspace) { if (cursor > 0) { draft = draft.slice(0, cursor - 1) + draft.slice(cursor); cursor -= 1; } return; }
    if (key.return) { draft += '\n'; cursor += 1; return; }
    if (input && !key.ctrl && !key.meta && !key.super && !key.tab) {
      draft = draft.slice(0, cursor) + input + draft.slice(cursor);
      cursor += input.length;
    }
  }

  function handleParsed(list) {
    for (const k of list) {
      if (k.kind !== 'key') { if (k.kind === 'mouse') events.push('MOUSE'); continue; }
      const [key, input] = ink.parseKey(k);
      const label = fmtKey(key, input, k);
      if (label) events.push(label);
      applyPromptKey(key, input);
    }
  }

  function armInkTimer() {
    if (inkTimer) { clearTimeout(inkTimer); inkTimer = null; }
    if (!st.incomplete) return;
    const inPaste = st.mode === 'IN_PASTE';
    inkTimer = setTimeout(() => {
      inkTimer = null;
      if (!st.incomplete) return;
      const [ks, ns] = ink.parseMultipleKeypresses(st, null);
      st = ns;
      handleParsed(ks);
      armInkTimer();
    }, inPaste ? 500 : NORMAL_TIMEOUT);
  }

  function pumpOut() {
    const data = guard.drain();
    if (data === null) return;
    const [ks, ns] = ink.parseMultipleKeypresses(st, data);
    st = ns;
    handleParsed(ks);
    armInkTimer();
  }

  return {
    get draft() { return draft; },
    get cursor() { return cursor; },
    events,
    get rewinds() { return rewinds; },
    send(chunk) { guard.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8')); pumpOut(); },
    async wait(ms) { await new Promise(r => setTimeout(r, ms)); pumpOut(); },
    dispose() { if (inkTimer) clearTimeout(inkTimer); if (escTimer) clearTimeout(escTimer); guard.close(); },
  };
}

let passCount = 0;
let failCount = 0;
function assert(cond, msg) { if (!cond) throw new Error(msg); }
async function runCase(name, fn) {
  try { await fn(); passCount += 1; console.log('[PASS] ' + name); }
  catch (e) { failCount += 1; console.log('[FAIL] ' + name + ' -> ' + e.message); }
}

async function expectDraft(steps, expected, opts = {}) {
  const s = createSession(opts.initial || '', opts.env || {});
  try {
    for (const step of steps) {
      if (typeof step === 'number') await s.wait(step);
      else { s.send(step); await s.wait(opts.stepSettleMs ?? 6); }
    }
    await s.wait(opts.finalWaitMs ?? 520);
    assert(s.draft === expected, 'expected draft=' + JSON.stringify(expected) + ' got ' + JSON.stringify(s.draft) + ' events=[' + s.events.join(', ') + '] rewinds=' + s.rewinds);
    if (opts.check) opts.check(s);
  } finally { s.dispose(); }
}

async function main() {
  await runCase('A1. Split LEFT (ESC | 115ms [D) moves cursor 1 left, then 中 inserts at cursor', async () => {
    await expectDraft(['原来重要信息ABC', '\x1b', 115, '[D', '中'], '原来重要信息AB中C');
  });
  await runCase('A2. Split LEFT (ESC | 3ms [ | 90ms D within burst) still reassembles', async () => {
    await expectDraft(['abcdef', '\x1b', 30, '[', 90, 'D', 'X'], 'abcdeXf', { stepSettleMs: 2 });
  });
  await runCase('A3. Split UP (ESC | 180ms [A) on draft recalls history (genuine UP arrow, never ESC)', async () => {
    await expectDraft(['草稿文本', '\x1b', 180, '[A'], '历史消息一：请勿覆盖我');
  });
  await runCase('A4. Split Ctrl+Left (\x1b[1; | 120ms 5D) keeps Ctrl modifier', async () => {
    await expectDraft(['\x1b[1;', 120, '5D'], '', { check: s => assert(s.events.includes('C-LEFT'), 'expected C-LEFT in ' + s.events) });
  });
  await runCase('A5. Split SGR mouse (<0;10;20M) stays MOUSE, never leaks text', async () => {
    await expectDraft(['\x1b[<0;10;', 120, '20M'], '', { check: s => assert(s.events.includes('MOUSE'), 'expected MOUSE') });
  });

  await runCase('B1. IME Esc then 80ms later type Chinese 中文测试 -> inserts all Chinese', async () => {
    await expectDraft(['旧草稿', '\x1b', 80, '中文测试'], '中文测试');
  });
  await runCase('B2. IME Esc then 80ms later type pinyin nihao -> literal nihao (NO Alt+n swallowing)', async () => {
    await expectDraft(['\x1b', 80, 'nihao'], 'nihao');
  });
  await runCase('B3. Esc then 100ms later [abc] -> MUST NOT become UP arrow', async () => {
    await expectDraft(['\x1b', 100, '[', 50, 'a', 40, 'bc]'], '[abc]', { check: s => assert(!s.events.some(e => e.includes('UP')), 'unexpected UP arrow!') });
  });
  await runCase('B4. Esc then 80ms later [ then 40ms later a -> literal [a, NO UP', async () => {
    await expectDraft(['\x1b', 80, '[', 40, 'a'], '[a', { check: s => assert(!s.events.includes('UP'), 'UP arrow leaked!') });
  });
  await runCase('B5. Esc then 60ms later ] then 你好世界 -> literal ]你好世界 (NO OSC black hole!)', async () => {
    await expectDraft(['\x1b', 60, ']', 30, '你好世界'], ']你好世界');
  });
  await runCase('B6. Esc then 60ms later [ then 20ms later ] -> literal [] (no unknown CSI swallow)', async () => {
    await expectDraft(['\x1b', 60, '[', 20, ']'], '[]');
  });
  await runCase('B7. Esc then 60ms later [M then abc -> NO X10 mouse swallowing of abc', async () => {
    await expectDraft(['\x1b', 60, '[M', 30, 'abc'], '[Mabc', { check: s => assert(!s.events.includes('MOUSE'), 'spurious mouse event!') });
  });
  await runCase('B8. Esc then 100ms later ESC on empty draft -> rewinds once, never hangs', async () => {
    await expectDraft(['\x1b', 100, '\x1b'], '', { check: s => assert(s.rewinds === 1, 'expected 1 rewind, got ' + s.rewinds) });
  });
  await runCase('B9. Esc then 100ms later ESC on non-empty draft -> first Esc clears draft, no immediate rewind', async () => {
    await expectDraft(['草稿', '\x1b', 100, '\x1b'], '', { check: s => assert(s.rewinds === 0, 'unexpected immediate rewind on non-empty draft') });
  });

  await runCase('C1. Plain brackets [D, [abc], ] without prior Esc are 100% untouched', async () => {
    await expectDraft(['[abc] [D 中文 ]'], '[abc] [D 中文 ]');
  });
  await runCase('C2. Chinese UTF-8 bytes split into individual 1-byte pushes with 40ms gaps', async () => {
    const bytes = Buffer.from('中文测试', 'utf8');
    const steps = [];
    for (const b of bytes) { steps.push(Buffer.from([b]), 40); }
    await expectDraft(steps, '中文测试');
  });
  await runCase('C3. Bracketed paste containing ESC[D, [abc] and Chinese is verbatim', async () => {
    const body = 'line1\n[D]\x1b[D 中文 ]';
    await expectDraft(['\x1b[200~' + body + '\x1b[201~'], body);
  });
  await runCase('C4. Bracketed paste split across 120ms chunks', async () => {
    await expectDraft(['\x1b[200~hello ', 120, '[D] ', 120, '中文\x1b[201~'], 'hello [D] 中文');
  });
  await runCase('C5. Physical Alt+Enter in same burst works (M-ENTER)', async () => {
    await expectDraft(['\x1b\r'], '\n', { check: s => assert(s.events.includes('M-ENTER'), 'got ' + s.events) });
  });
  await runCase('C6. Physical Home/End split (\x1b | [H, \x1b | [F) reassembles', async () => {
    await expectDraft(['abcdef', '\x1b', 90, '[H', '中', '\x1b', 90, '[F', '文'], '中abcdef文');
  });
  await runCase('C7. Shift+Tab split (\x1b[ | Z 110ms) works', async () => {
    await expectDraft(['\x1b[', 110, 'Z'], '', { check: s => assert(s.events.some(e => e.startsWith('S-') && e.includes('TAB')), 'got ' + s.events) });
  });
  await runCase('C8. Genuine lone Esc still works: single Esc clears non-empty draft', async () => {
    await expectDraft(['重要草稿', '\x1b'], '', { check: s => assert(s.events.includes('ESC'), 'lone Esc must still be delivered') });
  });
  await runCase('C9. Same-burst ESC+Chinese (IME commit) -> Ink strips ESC and inserts Chinese cleanly', async () => {
    await expectDraft(['\x1b中', '\x1b文'], '中文');
  });

  await runCase('B10. Esc then 500ms later [D (outside ESC_HOLD_MS=350) -> Escape + literal [D, no arrow', async () => {
    await expectDraft(['\x1b', 500, '[D'], '[D', { check: s => assert(!s.events.includes('LEFT'), 'unexpected LEFT from stale ESC') });
  });
  await runCase('B11. Same-read X10 mouse \x1b[M + 3 payload bytes still passes through as MOUSE', async () => {
    await expectDraft([Buffer.from([0x1b, 0x5b, 0x4d, 0x20, 0x41, 0x42])], '', { check: s => assert(s.events.includes('MOUSE'), 'expected MOUSE got ' + s.events) });
  });
  await runCase('D1. Fuzz 80 runs (ASCII + CJK + [ ] + ESC): pure typing exact, mixed ESC never hangs', async () => {
    let seed = 1234567;
    const rand = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    const tokens = ['a', 'b', 'c', 'd', '[', ']', '中', '文', '你', ' ', '1', ';'];
    let runs = 0;
    for (let r = 0; r < 40; r++) {
      let expected = '';
      const s = createSession();
      for (let k = 0; k < 14; k++) {
        const t = tokens[rand(tokens.length)];
        expected += t;
        s.send(t);
        await s.wait(rand(20));
      }
      await s.wait(100);
      s.dispose();
      assert(s.draft === expected, 'pure typing run ' + r + ' mutated! expected=' + JSON.stringify(expected) + ' got=' + JSON.stringify(s.draft));
      runs++;
      const s2 = createSession();
      for (let k = 0; k < 8; k++) {
        const t = rand(3) === 0 ? '\x1b' : tokens[rand(tokens.length)];
        s2.send(t);
        await s2.wait(10 + rand(35));
      }
      await s2.wait(500);
      s2.dispose();
      runs++;
    }
    assert(runs === 80, 'expected 80 fuzz runs');
  });

  console.log('\n==================== stdin-guard 回归汇总 ====================');
  console.log('PASS = ' + passCount + '，FAIL = ' + failCount);
  for (const rel of ['src/stdin-guard.mjs', 'tests/test-stdin-guard.mjs', 'tests/fixtures/ink-parse-verbatim.mjs']) {
    const fp = path.join(pkgRoot, rel);
    const buf = fs.readFileSync(fp);
    const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
    console.log(rel + ' | ' + buf.length + ' 字节 | BOM=' + (hasBom ? '有' : '无'));
    if (hasBom) process.exitCode = 1;
  }
  console.log('=================================================================');
  if (failCount > 0) process.exitCode = 1;
}

main().catch(err => { console.error(err); process.exit(1); });
