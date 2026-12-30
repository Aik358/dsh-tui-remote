/*
 * Verbatim extract of Ink/dsh-TUI terminal input tokenizer and key parser
 * (src/ink/termio/ansi.ts, csi.ts, tokenize.ts, src/ink/parse-keypress.ts, and bundle parseKey helper).
 * Source: @deepseek-harness-tui/dsh-tui@0.22.2 (MIT License, https://github.com/ccch1mneyyy/dsh-TUI).
 * Vendored verbatim for deterministic offline tests with NO hardcoded machine paths.
 * Do not edit by hand; regenerate from upstream bundle if upgrading the target version.
 */
import { Buffer as Buffer2 } from "buffer";
import { fileURLToPath } from "node:url";

// src/ink/termio/ansi.ts
var C0 = {
  NUL: 0,
  SOH: 1,
  STX: 2,
  ETX: 3,
  EOT: 4,
  ENQ: 5,
  ACK: 6,
  BEL: 7,
  BS: 8,
  HT: 9,
  LF: 10,
  VT: 11,
  FF: 12,
  CR: 13,
  SO: 14,
  SI: 15,
  DLE: 16,
  DC1: 17,
  DC2: 18,
  DC3: 19,
  DC4: 20,
  NAK: 21,
  SYN: 22,
  ETB: 23,
  CAN: 24,
  EM: 25,
  SUB: 26,
  ESC: 27,
  FS: 28,
  GS: 29,
  RS: 30,
  US: 31,
  DEL: 127
};
var ESC = "\x1B";
var BEL = "\x07";
var SEP = ";";
var ESC_TYPE = {
  CSI: 91,
  // [ - Control Sequence Introducer
  OSC: 93,
  // ] - Operating System Command
  DCS: 80,
  // P - Device Control String
  APC: 95,
  // _ - Application Program Command
  PM: 94,
  // ^ - Privacy Message
  SOS: 88,
  // X - Start of String
  ST: 92
  // \ - String Terminator
};
function isC0(byte) {
  return byte < 32 || byte === 127;
}
function isEscFinal(byte) {
  return byte >= 48 && byte <= 126;
}

// src/ink/termio/csi.ts
var CSI_PREFIX = ESC + String.fromCharCode(ESC_TYPE.CSI);
var CSI_RANGE = {
  PARAM_START: 48,
  PARAM_END: 63,
  INTERMEDIATE_START: 32,
  INTERMEDIATE_END: 47,
  FINAL_START: 64,
  FINAL_END: 126
};
function isCSIParam(byte) {
  return byte >= CSI_RANGE.PARAM_START && byte <= CSI_RANGE.PARAM_END;
}
function isCSIIntermediate(byte) {
  return byte >= CSI_RANGE.INTERMEDIATE_START && byte <= CSI_RANGE.INTERMEDIATE_END;
}
function isCSIFinal(byte) {
  return byte >= CSI_RANGE.FINAL_START && byte <= CSI_RANGE.FINAL_END;
}
function csi(...args) {
  if (args.length === 0) return CSI_PREFIX;
  if (args.length === 1) return `${CSI_PREFIX}${args[0]}`;
  const params = args.slice(0, -1);
  const final = args[args.length - 1];
  return `${CSI_PREFIX}${params.join(SEP)}${final}`;
}
var CSI = {
  // Cursor movement
  CUU: 65,
  // A - Cursor Up
  CUD: 66,
  // B - Cursor Down
  CUF: 67,
  // C - Cursor Forward
  CUB: 68,
  // D - Cursor Back
  CNL: 69,
  // E - Cursor Next Line
  CPL: 70,
  // F - Cursor Previous Line
  CHA: 71,
  // G - Cursor Horizontal Absolute
  CUP: 72,
  // H - Cursor Position
  CHT: 73,
  // I - Cursor Horizontal Tab
  VPA: 100,
  // d - Vertical Position Absolute
  HVP: 102,
  // f - Horizontal Vertical Position
  // Erase
  ED: 74,
  // J - Erase in Display
  EL: 75,
  // K - Erase in Line
  ECH: 88,
  // X - Erase Character
  // Insert/Delete
  IL: 76,
  // L - Insert Lines
  DL: 77,
  // M - Delete Lines
  ICH: 64,
  // @ - Insert Characters
  DCH: 80,
  // P - Delete Characters
  // Scroll
  SU: 83,
  // S - Scroll Up
  SD: 84,
  // T - Scroll Down
  // Modes
  SM: 104,
  // h - Set Mode
  RM: 108,
  // l - Reset Mode
  // SGR
  SGR: 109,
  // m - Select Graphic Rendition
  // Other
  DSR: 110,
  // n - Device Status Report
  DECSCUSR: 113,
  // q - Set Cursor Style (with space intermediate)
  DECSTBM: 114,
  // r - Set Top and Bottom Margins
  SCOSC: 115,
  // s - Save Cursor Position
  SCORC: 117,
  // u - Restore Cursor Position
  CBT: 90
  // Z - Cursor Backward Tabulation
};
var ERASE_DISPLAY = ["toEnd", "toStart", "all", "scrollback"];
var ERASE_LINE_REGION = ["toEnd", "toStart", "all"];
var CURSOR_STYLES = [
  { style: "block", blinking: true },
  // 0 - default
  { style: "block", blinking: true },
  // 1
  { style: "block", blinking: false },
  // 2
  { style: "underline", blinking: true },
  // 3
  { style: "underline", blinking: false },
  // 4
  { style: "bar", blinking: true },
  // 5
  { style: "bar", blinking: false }
  // 6
];
function cursorStyle(ps) {
  return `${CSI_PREFIX}${ps} q`;
}
function cursorUp(n = 1) {
  return n === 0 ? "" : csi(n, "A");
}
function cursorDown(n = 1) {
  return n === 0 ? "" : csi(n, "B");
}
function cursorForward(n = 1) {
  return n === 0 ? "" : csi(n, "C");
}
function cursorBack(n = 1) {
  return n === 0 ? "" : csi(n, "D");
}
function cursorTo(col) {
  return csi(col, "G");
}
var CURSOR_LEFT = csi("G");
function cursorPosition(row, col) {
  return csi(row, col, "H");
}
var CURSOR_HOME = csi("H");
function cursorMove(x, y) {
  let result = "";
  if (x < 0) {
    result += cursorBack(-x);
  } else if (x > 0) {
    result += cursorForward(x);
  }
  if (y < 0) {
    result += cursorUp(-y);
  } else if (y > 0) {
    result += cursorDown(y);
  }
  return result;
}
var CURSOR_SAVE = csi("s");
var CURSOR_RESTORE = csi("u");
var ERASE_LINE = csi(2, "K");
function eraseToEndOfScreen() {
  return csi("J");
}
var ERASE_SCREEN = csi(2, "J");
var ERASE_SCROLLBACK = csi(3, "J");
function eraseLines(n) {
  if (n <= 0) return "";
  let result = "";
  for (let i = 0; i < n; i++) {
    result += ERASE_LINE;
    if (i < n - 1) {
      result += cursorUp(1);
    }
  }
  result += CURSOR_LEFT;
  return result;
}
var SGR_RESET = csi(0, "m");
function scrollUp(n = 1) {
  return n === 0 ? "" : csi(n, "S");
}
function scrollDown(n = 1) {
  return n === 0 ? "" : csi(n, "T");
}
function setScrollRegion(top, bottom) {
  return csi(top, bottom, "r");
}
var RESET_SCROLL_REGION = csi("r");
var PASTE_START = csi("200~");
var PASTE_END = csi("201~");
var FOCUS_IN = csi("I");
var FOCUS_OUT = csi("O");
var ENABLE_KITTY_KEYBOARD = csi(">3u");
var DISABLE_KITTY_KEYBOARD = csi("<u");
var ENABLE_MODIFY_OTHER_KEYS = csi(">4;2m");
var DISABLE_MODIFY_OTHER_KEYS = csi(">4m");
var ENABLE_WIN32_INPUT_MODE = csi("?9001h");
var DISABLE_WIN32_INPUT_MODE = csi("?9001l");



// src/ink/termio/tokenize.ts
function createTokenizer(options) {
  let currentState = "ground";
  let currentBuffer = "";
  const x10Mouse = options?.x10Mouse ?? false;
  const splitInputControls = options?.splitInputControls ?? false;
  return {
    feed(input) {
      const result = tokenize2(
        input,
        currentState,
        currentBuffer,
        false,
        x10Mouse,
        splitInputControls
      );
      currentState = result.state.state;
      currentBuffer = result.state.buffer;
      return result.tokens;
    },
    flush() {
      const result = tokenize2(
        "",
        currentState,
        currentBuffer,
        true,
        x10Mouse,
        splitInputControls
      );
      currentState = result.state.state;
      currentBuffer = result.state.buffer;
      return result.tokens;
    },
    reset() {
      currentState = "ground";
      currentBuffer = "";
    },
    buffer() {
      return currentBuffer;
    }
  };
}
function tokenize2(input, initialState, initialBuffer, flush, x10Mouse, splitInputControls) {
  const tokens = [];
  const result = {
    state: initialState,
    buffer: ""
  };
  const data = initialBuffer + input;
  let i = 0;
  let textStart = 0;
  let seqStart = 0;
  const flushText = () => {
    if (i > textStart) {
      const text = data.slice(textStart, i);
      if (text) {
        tokens.push({ type: "text", value: text });
      }
    }
    textStart = i;
  };
  const emitSequence = (seq) => {
    if (seq) {
      tokens.push({ type: "sequence", value: seq });
    }
    result.state = "ground";
    textStart = i;
  };
  while (i < data.length) {
    const code = data.charCodeAt(i);
    switch (result.state) {
      case "ground":
        if (code === C0.ESC) {
          flushText();
          seqStart = i;
          result.state = "escape";
          i++;
        } else if (splitInputControls && isC0(code) && code !== C0.CR && code !== C0.LF) {
          flushText();
          i++;
          emitSequence(data.slice(i - 1, i));
        } else {
          i++;
        }
        break;
      case "escape":
        if (code === ESC_TYPE.CSI) {
          result.state = "csi";
          i++;
        } else if (code === ESC_TYPE.OSC) {
          result.state = "osc";
          i++;
        } else if (code === ESC_TYPE.DCS) {
          result.state = "dcs";
          i++;
        } else if (code === ESC_TYPE.APC) {
          result.state = "apc";
          i++;
        } else if (code === 79) {
          result.state = "ss3";
          i++;
        } else if (isCSIIntermediate(code)) {
          result.state = "escapeIntermediate";
          i++;
        } else if (isEscFinal(code)) {
          i++;
          emitSequence(data.slice(seqStart, i));
        } else if (code === C0.CR || code === C0.LF || code === C0.BS || code === C0.DEL) {
          i++;
          emitSequence(data.slice(seqStart, i));
        } else if (code === C0.ESC) {
          emitSequence(data.slice(seqStart, i));
          seqStart = i;
          result.state = "escape";
          i++;
        } else {
          result.state = "ground";
          textStart = seqStart;
        }
        break;
      case "escapeIntermediate":
        if (isCSIIntermediate(code)) {
          i++;
        } else if (isEscFinal(code)) {
          i++;
          emitSequence(data.slice(seqStart, i));
        } else {
          result.state = "ground";
          textStart = seqStart;
        }
        break;
      case "csi":
        if (x10Mouse && code === 77 && i - seqStart === 2 && (i + 1 >= data.length || data.charCodeAt(i + 1) >= 32) && (i + 2 >= data.length || data.charCodeAt(i + 2) >= 32) && (i + 3 >= data.length || data.charCodeAt(i + 3) >= 32)) {
          if (i + 4 <= data.length) {
            i += 4;
            emitSequence(data.slice(seqStart, i));
          } else {
            i = data.length;
          }
          break;
        }
        if (isCSIFinal(code)) {
          i++;
          emitSequence(data.slice(seqStart, i));
        } else if (isCSIParam(code) || isCSIIntermediate(code)) {
          i++;
        } else {
          result.state = "ground";
          textStart = seqStart;
        }
        break;
      case "ss3":
        if (code >= 64 && code <= 126) {
          i++;
          emitSequence(data.slice(seqStart, i));
        } else {
          result.state = "ground";
          textStart = seqStart;
        }
        break;
      case "osc":
        if (code === C0.BEL) {
          i++;
          emitSequence(data.slice(seqStart, i));
        } else if (code === C0.ESC && i + 1 < data.length && data.charCodeAt(i + 1) === ESC_TYPE.ST) {
          i += 2;
          emitSequence(data.slice(seqStart, i));
        } else {
          i++;
        }
        break;
      case "dcs":
      case "apc":
        if (code === C0.BEL) {
          i++;
          emitSequence(data.slice(seqStart, i));
        } else if (code === C0.ESC && i + 1 < data.length && data.charCodeAt(i + 1) === ESC_TYPE.ST) {
          i += 2;
          emitSequence(data.slice(seqStart, i));
        } else {
          i++;
        }
        break;
    }
  }
  if (result.state === "ground") {
    flushText();
  } else if (flush) {
    const remaining = data.slice(seqStart);
    if (remaining) tokens.push({ type: "sequence", value: remaining });
    result.state = "ground";
  } else {
    result.buffer = data.slice(seqStart);
  }
  return { tokens, state: result };
}

// src/ink/parse-keypress.ts
var META_KEY_CODE_RE = /^(?:\x1b)([a-zA-Z0-9])$/;
var FN_KEY_RE = (
  // eslint-disable-next-line no-control-regex
  /^(?:\x1b+)(O|N|\[|\[\[)(?:(\d+)(?:;(\d+)(?::(\d+))?)?([~^$])|(?:1;)?(\d+)?(?::(\d+))?([a-zA-Z]))/
);
var COMPLETE_CSI_RE = /^\x1b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]$/;
var CSI_U_RE = /^\x1b\[(\d+)(?::[0-9:]*)?(?:;(\d*)(?::(\d+))?(?:;[0-9:]*)?)?u$/;
var MODIFY_OTHER_KEYS_RE = /^\x1b\[27;(\d+);(\d+)~/;
var WIN32_INPUT_RE = /^\x1b\[([\d;]*)_$/;
var WIN32_INPUT_TAIL_RE = /\[\d*;\d*;\d*;[01](?:;\d*){0,2}_/g;
var WIN32_INPUT_TAILS_RE = /^(?:\[\d*;\d*;\d*;[01](?:;\d*){0,2}_)+$/;
var WIN32_INPUT_PREFIX_RE = /^\x1b\[[\d;]*$/;
var WIN32_INPUT_BODY_PREFIX_RE = /^\x1b\[\d*;\d*;\d*;[01]?(?:;\d*){0,2}$/;
var WIN32_INPUT_MAX_LENGTH = 64;
var WIN32_INPUT_GRACE_MS = 1e3;
var KITTY_CSI_PREFIX_RE = /^\x1b\[\d+[0-9:;]*:[0-9:;]*$/;
var KITTY_CSI_NUMERIC_PREFIX_RE = /^\x1b\[\d+(?:;\d*(?::\d*)?(?:;[0-9:]*)?)?$/;
var KITTY_CSI_MAX_LENGTH = 64;
var KITTY_CSI_GRACE_MS = 1e3;
var SGR_MOUSE_PREFIX_RE = /^\[<\d+(?:;\d*){0,2}$/;
var SGR_MOUSE_TAIL_RE = /^\[<\d+;\d+;\d+[Mm]$/;
var SGR_MOUSE_TAIL_PREFIX_RE = /^\[<\d+;\d+;\d+[Mm]/;
var SGR_MOUSE_HEAD_PREFIX_RE = /^\[(?:<(?:\d+(?:;\d*){0,2})?)?$/;
var MOUSE_REPORT_ACTIVITY_MS = 5e3;
var MOUSE_HEAD_HOLD_MAX_LENGTH = 64;
var MOUSE_TAIL_HOLD_GRACE_MS = 1e3;
var TERMINAL_RESPONSE_TAIL_GRACE_MS = 1e3;
var TERMINAL_RESPONSE_MAX_LENGTH = 64;
var WIN32_CS_ALT = 1 | 2;
var WIN32_CS_CTRL = 4 | 8;
var WIN32_CS_SHIFT = 16;
var WIN32_VK_MODIFIER = /* @__PURE__ */ new Set([16, 17, 18]);
var WIN32_VK_PACKET = 231;
var WIN32_VK_NAMES = {
  8: "backspace",
  // VK_BACK
  9: "tab",
  // VK_TAB
  13: "return",
  // VK_RETURN
  27: "escape",
  // VK_ESCAPE
  32: "space",
  // VK_SPACE
  33: "pageup",
  // VK_PRIOR
  34: "pagedown",
  // VK_NEXT
  35: "end",
  // VK_END
  36: "home",
  // VK_HOME
  37: "left",
  // VK_LEFT
  38: "up",
  // VK_UP
  39: "right",
  // VK_RIGHT
  40: "down",
  // VK_DOWN
  45: "insert",
  // VK_INSERT
  46: "delete"
  // VK_DELETE
};
for (let i = 0; i < 12; i++) WIN32_VK_NAMES[112 + i] = `f${i + 1}`;
var WIN32_VK_OEM_CHARS = {
  186: ";",
  // VK_OEM_1
  187: "=",
  // VK_OEM_PLUS
  188: ",",
  // VK_OEM_COMMA
  189: "-",
  // VK_OEM_MINUS
  190: ".",
  // VK_OEM_PERIOD
  191: "/",
  // VK_OEM_2
  192: "`",
  // VK_OEM_3
  219: "[",
  // VK_OEM_4
  220: "\\",
  // VK_OEM_5
  221: "]",
  // VK_OEM_6
  222: "'",
  // VK_OEM_7
  226: "\\"
  // VK_OEM_102
};
var DECRPM_RE = /^\x1b\[\?(\d+);(\d+)\$y$/;
var DA1_RE = /^\x1b\[\?([\d;]*)c$/;
var DA2_RE = /^\x1b\[>([\d;]*)c$/;
var KITTY_FLAGS_RE = /^\x1b\[\?(\d+)u$/;
var KITTY_GRAPHICS_RE = /^\x1b_G([^;]*);([^\x1b]*)\x1b\\$/;
var CURSOR_POSITION_RE = /^\x1b\[\?(\d+);(\d+)(?:;(\d+))?R$/;
var TERMINAL_PIXEL_SIZE_RE = /^\x1b\[([46]);(\d+);(\d+)t$/;
var OSC_RESPONSE_RE = /^\x1b\](\d+);(.*?)(?:\x07|\x1b\\)$/s;
var XTVERSION_RE = /^\x1bP>\|(.*?)(?:\x07|\x1b\\)$/s;
var SGR_MOUSE_RE = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/;
var OSC_IN_PASTE = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/gu;
function cleanPastePayload(content) {
  return content.replace(OSC_IN_PASTE, "");
}
var WIN32_RECORD_TEXT_RE = /\u001b?\[(\d*);(\d*);(\d*);(\d*);(\d*);(\d*)_/gu;
var WIN32_RECORD_FRAME_RE = /\u001b\[\d*(?:;\d*){5}_/u;
function decodedRecordChar(uc) {
  if (uc >= 55296 && uc <= 57343) return String.fromCharCode(uc);
  if (uc === 27) return "\x1B";
  if (uc === 9) return "	";
  if (uc === 8 || uc === 127) return "\x7F";
  if (uc === 32) return " ";
  if (uc > 32 && !(uc >= 127 && uc <= 159)) return String.fromCharCode(uc);
  return void 0;
}
function recordField(match, index) {
  const raw = match[index + 1];
  return raw === void 0 || raw === "" ? 0 : Number(raw);
}
function recordCarriesText(match) {
  const vk = recordField(match, 0);
  const uc = recordField(match, 2);
  if (recordField(match, 3) !== 1) return false;
  if (WIN32_VK_MODIFIER.has(vk)) return false;
  if (uc === 13 || uc === 10) return true;
  return decodedRecordChar(uc) !== void 0;
}
function appendDecodedRecord(fold, match) {
  const vk = recordField(match, 0);
  const uc = recordField(match, 2);
  const keydown = recordField(match, 3) === 1;
  const altNumpadRelease = !keydown && vk === 18 && uc !== 0;
  if (!keydown && !altNumpadRelease) return fold;
  if (keydown && WIN32_VK_MODIFIER.has(vk)) return fold;
  if (uc === 13 || uc === 10) return foldNewline(fold, uc);
  const ch = decodedRecordChar(uc);
  if (ch === void 0) return fold;
  return { text: `${fold.text}${ch}`, lastWasCarriageReturn: false };
}
function decodeWin32RecordText(payload, carriageReturnBreaks = []) {
  if (!WIN32_RECORD_FRAME_RE.test(payload)) return payload;
  let breakCursor = 0;
  const carriageReturnIn = (from, to) => {
    while (breakCursor < carriageReturnBreaks.length && carriageReturnBreaks[breakCursor] < from) {
      breakCursor++;
    }
    const at = carriageReturnBreaks[breakCursor];
    return at !== void 0 && at < to ? at - from : -1;
  };
  let cursor = 0;
  let fold = { text: "", lastWasCarriageReturn: false };
  for (const match of payload.matchAll(WIN32_RECORD_TEXT_RE)) {
    const start = match.index;
    if (start > cursor) {
      fold = appendPayloadText(fold, payload.slice(cursor, start), carriageReturnIn(cursor, start));
    }
    cursor = start + match[0].length;
    fold = appendDecodedRecord(fold, match);
  }
  return appendPayloadText(fold, payload.slice(cursor), carriageReturnIn(cursor, payload.length)).text;
}
function decodeLiteralRecordText(payload) {
  if (!payload.includes("\x1B[")) return payload;
  const records = [...payload.matchAll(WIN32_RECORD_TEXT_RE)];
  let cursor = 0;
  let fold = { text: "", lastWasCarriageReturn: false };
  for (let i = 0; i < records.length; i++) {
    const first = records[i];
    const second = records[i + 1];
    if (second === void 0) continue;
    const transition = recordTransition(first, second);
    if (transition === null) continue;
    if (!recordCarriesText(transition)) continue;
    const start = first.index ?? 0;
    if (start > cursor) fold = appendPayloadText(fold, payload.slice(cursor, start));
    cursor = (second.index ?? 0) + second[0].length;
    const gap = payload.slice(start + first[0].length, second.index);
    if (first === transition) {
      fold = appendDecodedRecord(fold, transition);
      if (gap !== "") fold = appendPayloadText(fold, gap);
    } else {
      if (gap !== "") fold = appendPayloadText(fold, gap);
      fold = appendDecodedRecord(fold, transition);
    }
    i++;
  }
  return appendPayloadText(fold, payload.slice(cursor)).text;
}
function recordTransition(a, b) {
  if (!a[0].startsWith("\x1B") || !b[0].startsWith("\x1B")) return null;
  const aIsDown = recordField(a, 3) === 1;
  const bIsDown = recordField(b, 3) === 1;
  if (aIsDown === bIsDown) return null;
  const down = aIsDown ? a : b;
  const up = aIsDown ? b : a;
  return recordField(down, 2) === recordField(up, 2) ? down : null;
}
function createPasteKey(content, assembledFromKeyRecords = false, carriageReturnBreaks = []) {
  const dropPath = osc8DropPath(content);
  const text = dropPath === null ? cleanPastePayload(
    assembledFromKeyRecords ? decodeWin32RecordText(content, carriageReturnBreaks) : decodeLiteralRecordText(content)
  ) : pastePayloadForPath(dropPath);
  return {
    kind: "key",
    name: "",
    fn: false,
    ctrl: false,
    meta: false,
    shift: false,
    option: false,
    super: false,
    sequence: text,
    raw: text,
    isPasted: true
  };
}
var OSC8_FRAME_PREFIX = "\x1B]8;";
var OSC8_FRAME_MAX_LENGTH = 4096;
function readOsc8Frame(payload, offset) {
  if (!payload.startsWith(OSC8_FRAME_PREFIX, offset)) return null;
  const paramsEnd = payload.indexOf(";", offset + OSC8_FRAME_PREFIX.length);
  if (paramsEnd === -1) return null;
  const uriStart = paramsEnd + 1;
  let uriEnd = uriStart;
  while (uriEnd < payload.length && payload[uriEnd] !== "\x07" && payload[uriEnd] !== "\x1B") {
    uriEnd++;
  }
  const uri = payload.slice(uriStart, uriEnd);
  if (payload[uriEnd] === "\x07") return { uri, end: uriEnd + 1 };
  if (payload.startsWith("\x1B\\", uriEnd)) return { uri, end: uriEnd + 2 };
  if (payload.startsWith(OSC8_FRAME_PREFIX, uriEnd)) return { uri, end: uriEnd };
  return null;
}
function osc8DropPath(payload) {
  let offset = 0;
  let uri;
  while (offset < payload.length) {
    const frame = readOsc8Frame(payload, offset);
    if (frame === null || frame.end <= offset) return null;
    if (frame.uri !== "") {
      if (uri !== void 0 && uri !== frame.uri) return null;
      uri = frame.uri;
    }
    offset = frame.end;
  }
  if (uri === void 0 || /\s/u.test(uri)) return null;
  return localPathOfFileUri(uri);
}
function localPathOfFileUri(uri) {
  if (!/^file:\/\//iu.test(uri)) return null;
  let url;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.host !== "" && url.host !== "localhost") return null;
  try {
    return fileURLToPath(url);
  } catch {
    return null;
  }
}
function pastePayloadForPath(path) {
  if (!/[\s"]/u.test(path)) return path;
  return path.includes('"') ? path : `"${path}"`;
}
var TERMINAL_RESPONSE_PREFIX_RE = /^(?:\x1b\[\?[\d;]*\$?|\x1b\[>[\d;]*|\x1b\[[\d;]*\$|\x1b\[\d+(?:;\d+)*|\x1bP>\|)/;
function parseTerminalResponse(s) {
  if (s.startsWith("\x1B[")) {
    let m;
    if (m = DECRPM_RE.exec(s)) {
      return {
        type: "decrpm",
        mode: parseInt(m[1], 10),
        status: parseInt(m[2], 10)
      };
    }
    if (m = DA1_RE.exec(s)) {
      return { type: "da1", params: splitNumericParams(m[1]) };
    }
    if (m = DA2_RE.exec(s)) {
      return { type: "da2", params: splitNumericParams(m[1]) };
    }
    if (m = KITTY_FLAGS_RE.exec(s)) {
      return { type: "kittyKeyboard", flags: parseInt(m[1], 10) };
    }
    if (m = CURSOR_POSITION_RE.exec(s)) {
      return {
        type: "cursorPosition",
        row: parseInt(m[1], 10),
        col: parseInt(m[2], 10),
        ...m[3] === void 0 ? {} : { page: parseInt(m[3], 10) }
      };
    }
    if (m = TERMINAL_PIXEL_SIZE_RE.exec(s)) {
      return {
        type: "terminalPixelSize",
        scope: m[1] === "6" ? "cell" : "window",
        height: parseInt(m[2], 10),
        width: parseInt(m[3], 10)
      };
    }
    return null;
  }
  if (s.startsWith("\x1B]")) {
    const m = OSC_RESPONSE_RE.exec(s);
    if (m) {
      return { type: "osc", code: parseInt(m[1], 10), data: m[2] };
    }
  }
  if (s.startsWith("\x1BP")) {
    const m = XTVERSION_RE.exec(s);
    if (m) {
      return { type: "xtversion", name: m[1] };
    }
  }
  if (s.startsWith("\x1B_G")) {
    const m = KITTY_GRAPHICS_RE.exec(s);
    if (m) {
      const imageId = m[1].split(",").map((field) => field.split("=", 2)).find(([key]) => key === "i")?.[1];
      if (imageId !== void 0 && /^\d+$/u.test(imageId)) {
        return {
          type: "kittyGraphics",
          imageId: parseInt(imageId, 10),
          status: m[2]
        };
      }
    }
  }
  return null;
}
var INCOMPLETE_RESPONSE_PREFIXES = [
  // DA1: any `?`-parameter list (including the bare introducer).
  ["da1", /^\x1b\[\?[\d;]*$/],
  // DECRPM: `?mode;status` before the `$` intermediate, then the same before
  // `$` + final.
  ["decrpm", /^\x1b\[\?\d*(?:;\d*)?$/],
  ["decrpm", /^\x1b\[\?\d+;\d+\$$/],
  // Kitty flags take one parameter; DECXCPR permits an optional third page.
  ["kittyKeyboard", /^\x1b\[\?\d*$/],
  ["cursorPosition", /^\x1b\[\?\d*(?:;\d*){0,2}$/],
  // DA2: any `>`-parameter list.
  ["da2", /^\x1b\[>[\d;]*$/],
  // XTWINOPS: `6;h;w t` / `4;h;w t`, up to the final byte.
  ["terminalPixelSize", /^\x1b\[[46](?:;\d*){0,2}$/],
  // XTVERSION: `P>` can still gain `|` and a payload; ST's ESC may flush.
  ["xtversion", /^\x1bP>(?:\|[^\x1b]*(?:\x1b)?)?$/]
];
function possibleResponseTypes(candidate) {
  const types = /* @__PURE__ */ new Set();
  for (const [type, pattern] of INCOMPLETE_RESPONSE_PREFIXES) {
    if (pattern.test(candidate)) types.add(type);
  }
  return types;
}
function expectsResponseType(candidate, expected) {
  for (const type of possibleResponseTypes(candidate)) {
    if (expected.has(type)) return true;
  }
  return false;
}
function claimExpectedResponseHead(tail, expected) {
  const limit = Math.min(tail.length, TERMINAL_RESPONSE_MAX_LENGTH);
  for (let consumed = 2; consumed <= limit; consumed++) {
    const head = "\x1B" + tail.slice(0, consumed);
    const response = parseTerminalResponse(head);
    if (response) {
      return expected.has(response.type) ? { response, consumed } : void 0;
    }
    if (!expectsResponseType(head, expected)) return void 0;
  }
  return void 0;
}
function splitNumericParams(params) {
  if (!params) return [];
  return params.split(";").map((p) => parseInt(p, 10));
}
function win32TextKey(raw, name, sequence = name) {
  return {
    kind: "key",
    name,
    fn: false,
    ctrl: false,
    meta: false,
    shift: false,
    option: false,
    super: false,
    sequence,
    raw,
    isPasted: false
  };
}
function parseWin32KeyEvent(s, ctx) {
  const m = WIN32_INPUT_RE.exec(s);
  if (!m) return void 0;
  const fields = m[1].split(";");
  const num = (i, dflt) => {
    const f = fields[i];
    return f === void 0 || f === "" ? dflt : parseInt(f, 10);
  };
  const vk = num(0, 0);
  const sc = num(1, 0);
  const uc = num(2, 0);
  const keydown = num(3, 0) === 1;
  const cs = num(4, 0);
  const repeat = Math.max(1, Math.min(num(5, 1) || 1, 64));
  const isSurrogate = uc >= 55296 && uc <= 57343;
  const keyId = vk !== 0 && vk !== WIN32_VK_PACKET && !isSurrogate ? `${vk}:${sc}` : void 0;
  if (!keydown) {
    if (keyId !== void 0) ctx.held?.delete(keyId);
    if (vk !== 18 || uc === 0) return null;
    if (uc >= 55296 && uc <= 56319) {
      ctx.altHigh = uc;
      return null;
    }
    if (uc >= 56320 && uc <= 57343) {
      const high = ctx.altHigh;
      ctx.altHigh = void 0;
      if (high === void 0) return null;
      return { key: win32TextKey(s, String.fromCharCode(high, uc)), repeat: 1 };
    }
    ctx.altHigh = void 0;
    if (uc === 32) {
      return { key: win32TextKey(s, "space", " "), repeat: 1 };
    }
    if (uc > 32 && !(uc >= 127 && uc <= 159)) {
      return { key: win32TextKey(s, String.fromCharCode(uc)), repeat: 1 };
    }
    return null;
  }
  const highSurrogate = ctx.high;
  ctx.high = void 0;
  const altHeld = (cs & WIN32_CS_ALT) !== 0;
  const isSynthesisFiller = vk === 18 && uc === 0 || vk >= 96 && vk <= 105 && uc === 0 && altHeld;
  if (!isSynthesisFiller) {
    ctx.altHigh = void 0;
  }
  if (WIN32_VK_MODIFIER.has(vk)) return null;
  const wasHeld = keyId !== void 0 && ctx.held?.has(keyId) === true;
  if (keyId !== void 0) {
    ctx.held ??= /* @__PURE__ */ new Set();
    ctx.held.add(keyId);
  }
  const shift = (cs & WIN32_CS_SHIFT) !== 0;
  let ctrl = (cs & WIN32_CS_CTRL) !== 0;
  let meta = (cs & WIN32_CS_ALT) !== 0;
  const base = {
    kind: "key",
    fn: false,
    ctrl,
    meta,
    shift,
    option: false,
    super: false,
    raw: s,
    isPasted: false,
    ...keyId === void 0 ? {} : { isRepeat: wasHeld }
  };
  let char;
  if (uc >= 55296 && uc <= 56319) {
    ctx.high = uc;
    return null;
  }
  if (uc >= 56320 && uc <= 57343) {
    if (highSurrogate === void 0) return null;
    char = String.fromCharCode(highSurrogate, uc);
  } else if (uc > 32 && !(uc >= 127 && uc <= 159)) {
    char = String.fromCharCode(uc);
  }
  if (uc === 32) {
    return { key: { ...base, name: "space", sequence: " " }, repeat };
  }
  if (char !== void 0) {
    if (ctrl && meta) {
      ctrl = false;
      meta = false;
    }
    return { key: { ...base, ctrl, meta, name: char, sequence: char }, repeat };
  }
  if (vk === 0 || vk === WIN32_VK_PACKET) {
    if (uc === 27) return { key: { ...base, name: "escape", sequence: s }, repeat };
    if (uc === 13 || uc === 10) return { key: { ...base, name: "return", sequence: s }, repeat };
    if (uc === 9) return { key: { ...base, name: "tab", sequence: s }, repeat };
    if (uc === 8 || uc === 127) return { key: { ...base, name: "backspace", sequence: s }, repeat };
    return null;
  }
  const named = WIN32_VK_NAMES[vk];
  if (named) {
    return {
      key: { ...base, name: named, sequence: named === "space" ? " " : s },
      repeat
    };
  }
  if (ctrl) {
    if (uc === 27) {
      return { key: { ...base, name: "escape", sequence: s }, repeat };
    }
    const baseChar = vk >= 65 && vk <= 90 ? String.fromCharCode(vk + 32) : vk >= 48 && vk <= 57 ? String.fromCharCode(vk) : WIN32_VK_OEM_CHARS[vk];
    if (baseChar !== void 0) {
      return { key: { ...base, name: baseChar, sequence: baseChar }, repeat };
    }
  }
  return null;
}
var WIN32_PASTE_START_CHARS = ["\x1B", "[", "2", "0", "0", "~"];
var WIN32_PASTE_END_CHARS = ["\x1B", "[", "2", "0", "1", "~"];
function win32RecordChar(key) {
  switch (key.name) {
    case "escape":
      return "\x1B";
    case "space":
      return " ";
    case "tab":
      return "	";
    case "return":
      return "\n";
    case "backspace":
      return "\x7F";
    default:
      return key.sequence === key.name ? key.name : void 0;
  }
}
function win32RecordUc(key) {
  const match = WIN32_INPUT_RE.exec(key.raw ?? "");
  if (!match) return void 0;
  const field = match[1].split(";")[2];
  return field === void 0 || field === "" ? 0 : parseInt(field, 10);
}
function foldNewline(fold, uc) {
  if (uc === 10 && fold.lastWasCarriageReturn) {
    return { text: fold.text, lastWasCarriageReturn: false };
  }
  return { text: `${fold.text}
`, lastWasCarriageReturn: uc === 13 };
}
function appendPayloadText(fold, text, carriageReturnAt = -1) {
  let out = fold.text;
  let lastWasCarriageReturn = fold.lastWasCarriageReturn;
  let at = 0;
  for (const ch of text) {
    if (ch !== "\n") {
      out += ch;
      lastWasCarriageReturn = false;
      at += ch.length;
      continue;
    }
    const folded = foldNewline(
      { text: out, lastWasCarriageReturn },
      at === carriageReturnAt ? 13 : 10
    );
    out = folded.text;
    lastWasCarriageReturn = folded.lastWasCarriageReturn;
    at += 1;
  }
  return { text: out, lastWasCarriageReturn };
}
function appendWin32PasteChar(state2, key) {
  const ch = win32RecordChar(key);
  if (ch === void 0) return;
  if (ch !== "\n") {
    state2.lastWasCarriageReturn = false;
    state2.buffer += ch;
    return;
  }
  const uc = win32RecordUc(key);
  const closesCarriageReturnBreak = uc === 10 && state2.lastWasCarriageReturn;
  const folded = foldNewline(
    { text: state2.buffer, lastWasCarriageReturn: state2.lastWasCarriageReturn },
    uc
  );
  state2.buffer = folded.text;
  state2.lastWasCarriageReturn = folded.lastWasCarriageReturn;
  if (closesCarriageReturnBreak) {
    state2.carriageReturnBreaks.pop();
  } else if (uc === 13) {
    state2.carriageReturnBreaks.push(state2.buffer.length - 1);
  }
}
function feedWin32Paste(state2, key) {
  const pattern = state2.active ? WIN32_PASTE_END_CHARS : WIN32_PASTE_START_CHARS;
  const ch = key.ctrl || key.meta ? void 0 : win32RecordChar(key);
  if (ch !== void 0 && ch === pattern[state2.matched]) {
    state2.held.push(key);
    state2.matched++;
    if (state2.matched === pattern.length) {
      state2.matched = 0;
      state2.held = [];
      if (!state2.active) {
        state2.active = true;
        state2.buffer = "";
        state2.lastWasCarriageReturn = false;
        state2.carriageReturnBreaks = [];
        return [];
      }
      const paste = createPasteKey(state2.buffer, true, state2.carriageReturnBreaks);
      state2.active = false;
      state2.buffer = "";
      state2.lastWasCarriageReturn = false;
      state2.carriageReturnBreaks = [];
      return [paste];
    }
    return [];
  }
  if (state2.matched > 0) {
    const held = state2.held;
    state2.held = [];
    state2.matched = 0;
    if (state2.active) {
      for (const k of held) appendWin32PasteChar(state2, k);
      return feedWin32Paste(state2, key);
    }
    return [...held, ...feedWin32Paste(state2, key)];
  }
  if (state2.active) {
    appendWin32PasteChar(state2, key);
    return [];
  }
  return [key];
}
function synthesizedWin32Char(key) {
  const match = WIN32_INPUT_RE.exec(key.raw ?? "");
  if (!match) return void 0;
  const fields = match[1].split(";");
  const num = (index, dflt) => {
    const field = fields[index];
    return field === void 0 || field === "" ? dflt : parseInt(field, 10);
  };
  if (num(0, 0) !== 0 || num(1, 0) !== 0 || num(3, 0) !== 1 || num(4, 0) !== 0) {
    return void 0;
  }
  return win32RecordChar(key);
}
function claimProtocolSequence(sequence) {
  const dropPath = osc8DropPath(sequence);
  if (dropPath !== null) {
    return createPasteKey(pastePayloadForPath(dropPath));
  }
  const response = parseTerminalResponse(sequence);
  if (response) return { kind: "response", sequence, response };
  return parseMouseEvent(sequence) ?? parseX10MouseEvent(sequence);
}
function parseReassembledWin32Protocol(sequence) {
  const claimed = claimProtocolSequence(sequence);
  if (claimed) return claimed;
  if (SGR_MOUSE_RE.test(sequence) || sequence.length === 6 && sequence.startsWith("\x1B[M")) {
    return parseKeypress(sequence);
  }
  return null;
}
function releaseWin32ProtocolHold(state2) {
  const held = state2.held;
  state2.held = [];
  state2.sequence = "";
  return held;
}
function resolveWin32ProtocolCandidate(state2, sequence, ch) {
  if (sequence === "\x1B" || sequence === "\x1B[") return [];
  if (sequence.startsWith("\x1B]")) {
    const terminated = sequence.endsWith("\x07") || sequence.endsWith("\x1B\\");
    if (!terminated) return sequence.length <= OSC8_FRAME_MAX_LENGTH ? [] : null;
    const held = releaseWin32ProtocolHold(state2);
    const parsed = parseReassembledWin32Protocol(sequence);
    return parsed ? [parsed] : held;
  }
  if (!sequence.startsWith("\x1B[") || sequence.length > 64) return null;
  if (sequence.startsWith("\x1B[M")) {
    if (sequence.length < 6) return [];
    const held = releaseWin32ProtocolHold(state2);
    const parsed = sequence.length === 6 ? parseReassembledWin32Protocol(sequence) : null;
    return parsed ? [parsed] : held;
  }
  const code = ch.charCodeAt(0);
  if (code >= 32 && code <= 63) return [];
  if (code >= 64 && code <= 126) {
    const held = releaseWin32ProtocolHold(state2);
    const parsed = parseReassembledWin32Protocol(sequence);
    return parsed ? [parsed] : held;
  }
  return null;
}
function feedWin32Protocol(state2, key) {
  const ch = synthesizedWin32Char(key);
  if (state2.held.length === 0) {
    if (ch !== "\x1B") return [key];
    state2.held.push(key);
    state2.sequence = ch;
    return [];
  }
  if (ch === void 0) {
    const held = releaseWin32ProtocolHold(state2);
    return [...held, ...feedWin32Protocol(state2, key)];
  }
  state2.held.push(key);
  state2.sequence += ch;
  return resolveWin32ProtocolCandidate(state2, state2.sequence, ch) ?? releaseWin32ProtocolHold(state2);
}
function feedWin32Input(pasteState, protocolState, key) {
  const inputs = [];
  for (const pasteKey of feedWin32Paste(pasteState, key)) {
    inputs.push(...feedWin32Protocol(protocolState, pasteKey));
  }
  return inputs;
}
function expandWin32Key(win32) {
  if (win32.repeat <= 1) return [win32.key];
  const out = [win32.key];
  for (let i = 1; i < win32.repeat; i++) {
    out.push({ ...win32.key, isRepeat: true });
  }
  return out;
}
var INITIAL_STATE = {
  mode: "NORMAL",
  incomplete: "",
  pasteBuffer: ""
};
function inputToString(input) {
  if (Buffer2.isBuffer(input)) {
    if (input[0] > 127 && input[1] === void 0) {
      ;
      input[0] -= 128;
      return "\x1B" + String(input);
    } else {
      return String(input);
    }
  } else if (input !== void 0 && typeof input !== "string") {
    return String(input);
  } else if (!input) {
    return "";
  } else {
    return input;
  }
}
function parseMultipleKeypresses(prevState, input = "") {
  const isFlush = input === null;
  let inputString = isFlush ? "" : inputToString(input);
  const tokenizer = prevState._tokenizer ?? createTokenizer({
    x10Mouse: true,
    splitInputControls: true
  });
  let win32InputMode = prevState.win32InputMode ?? false;
  let win32InputStartedAt = prevState.win32InputStartedAt;
  let win32EscFlushedAt = prevState.win32EscFlushedAt;
  let kittyEventTypes = prevState.kittyEventTypes ?? false;
  let kittyCsiHoldAt = prevState.kittyCsiHoldAt;
  let inPaste = prevState.mode === "IN_PASTE";
  const now = Date.now();
  const win32HoldAllowed = (prevState.win32Capable ?? true) && win32InputMode;
  const isRecordPrefix = (value) => !inPaste && WIN32_INPUT_PREFIX_RE.test(value) && (WIN32_INPUT_BODY_PREFIX_RE.test(value) || win32HoldAllowed);
  const isKittyCsiPrefix = (value) => !inPaste && !isRecordPrefix(value) && (KITTY_CSI_PREFIX_RE.test(value) || kittyEventTypes && KITTY_CSI_NUMERIC_PREFIX_RE.test(value));
  const expectedResponseTypes = new Set(
    prevState.terminalExpectedResponseTypes ?? []
  );
  const hasQueryEvidence = expectedResponseTypes.size > 0;
  const isResponsePrefix = (value) => !isRecordPrefix(value) && !inPaste && TERMINAL_RESPONSE_PREFIX_RE.test(value);
  if (win32InputStartedAt !== void 0 && now - win32InputStartedAt >= WIN32_INPUT_GRACE_MS) {
    tokenizer.reset();
    win32InputStartedAt = void 0;
  }
  if (win32EscFlushedAt !== void 0 && now - win32EscFlushedAt >= WIN32_INPUT_GRACE_MS) {
    win32EscFlushedAt = void 0;
  }
  let win32EscPrepended = false;
  let terminalResponseHoldAt = prevState.terminalResponseHoldAt;
  if (terminalResponseHoldAt !== void 0 && now - terminalResponseHoldAt >= TERMINAL_RESPONSE_TAIL_GRACE_MS) {
    if (isResponsePrefix(tokenizer.buffer())) tokenizer.reset();
    terminalResponseHoldAt = void 0;
  }
  if (kittyCsiHoldAt !== void 0 && now - kittyCsiHoldAt >= KITTY_CSI_GRACE_MS) {
    if (isKittyCsiPrefix(tokenizer.buffer())) tokenizer.reset();
    kittyCsiHoldAt = void 0;
  }
  if (inputString && win32EscFlushedAt !== void 0) {
    if (prevState.mode !== "IN_PASTE" && tokenizer.buffer() === "" && /^\[(?:[\d;]|$)/.test(inputString) && (WIN32_INPUT_BODY_PREFIX_RE.test("\x1B" + inputString) || win32HoldAllowed)) {
      inputString = "\x1B" + inputString;
      win32EscPrepended = true;
    }
    win32EscFlushedAt = void 0;
  }
  const pending = tokenizer.buffer();
  if ((isRecordPrefix(pending) || isKittyCsiPrefix(pending)) && inputString) {
    const continuation = /^[\d;:]*/.exec(inputString)[0];
    const final = inputString[continuation.length];
    const code = final?.charCodeAt(0);
    if (code !== void 0 && !isCSIParam(code) && !isCSIIntermediate(code) && !isCSIFinal(code)) {
      tokenizer.reset();
      win32InputStartedAt = void 0;
      kittyCsiHoldAt = void 0;
      if (final === "\x1B") inputString = inputString.slice(continuation.length);
    }
  }
  const recordPrefix = isRecordPrefix(tokenizer.buffer());
  const claimsResponsePrefix = hasQueryEvidence && isResponsePrefix(tokenizer.buffer()) && expectsResponseType(tokenizer.buffer(), expectedResponseTypes);
  const claimsKittyCsiPrefix = !claimsResponsePrefix && isKittyCsiPrefix(tokenizer.buffer());
  let deferFlush = isFlush && (recordPrefix || claimsResponsePrefix || claimsKittyCsiPrefix);
  if (deferFlush && tokenizer.buffer().length > (recordPrefix ? WIN32_INPUT_MAX_LENGTH : claimsResponsePrefix ? TERMINAL_RESPONSE_MAX_LENGTH : KITTY_CSI_MAX_LENGTH)) {
    tokenizer.reset();
    deferFlush = false;
  }
  const pendingBeforeFeed = tokenizer.buffer();
  if (deferFlush && claimsResponsePrefix) terminalResponseHoldAt ??= now;
  if (deferFlush && claimsKittyCsiPrefix) kittyCsiHoldAt ??= now;
  const releaseResponseHold = isFlush && terminalResponseHoldAt !== void 0 && isResponsePrefix(tokenizer.buffer()) && !claimsResponsePrefix;
  if (releaseResponseHold) {
    tokenizer.reset();
    terminalResponseHoldAt = void 0;
  }
  const tokens = isFlush ? deferFlush || releaseResponseHold ? [] : tokenizer.flush() : tokenizer.feed(inputString);
  const mouseHeadSingleRead = !isFlush && !win32EscPrepended && pendingBeforeFeed === "" && tokenizer.buffer() === "\x1B[" ? "\x1B[" : void 0;
  if (isFlush && !inPaste && tokens.some((token) => token.value === "\x1B")) {
    win32EscFlushedAt = now;
  }
  const keys = [];
  let pasteBuffer = prevState.pasteBuffer;
  const win32Ctx = {
    high: prevState.win32HighSurrogate,
    altHigh: prevState.win32AltHighSurrogate,
    held: prevState.win32HeldKeys && prevState.win32HeldKeys.size > 0 ? new Set(prevState.win32HeldKeys) : void 0
  };
  const win32Paste = prevState.win32Paste ?? {
    active: false,
    matched: 0,
    held: [],
    buffer: "",
    lastWasCarriageReturn: false,
    carriageReturnBreaks: []
  };
  const win32Protocol = prevState.win32Protocol ?? {
    held: [],
    sequence: ""
  };
  let mouseTailHold = prevState.mouseTailHold;
  let mouseTailHoldAt = prevState.mouseTailHoldAt;
  const terminalResponseTailAfterEscFlushAt = prevState.terminalResponseTailAfterEscFlushAt;
  let terminalResponseReattachTail = prevState.terminalResponseReattachTail;
  const mayRecoverTerminalResponseTail = hasQueryEvidence && terminalResponseTailAfterEscFlushAt !== void 0 && Date.now() - terminalResponseTailAfterEscFlushAt <= TERMINAL_RESPONSE_TAIL_GRACE_MS;
  const carryTailAfterEscFlush = mayRecoverTerminalResponseTail ? terminalResponseTailAfterEscFlushAt : void 0;
  if (carryTailAfterEscFlush === void 0) terminalResponseReattachTail = void 0;
  let mouseTailHoldReleasable = prevState.mouseTailHoldReleasable;
  let lastMouseReportAt = prevState.lastMouseReportAt;
  const clearMouseTailHold = () => {
    mouseTailHold = void 0;
    mouseTailHoldAt = void 0;
    mouseTailHoldReleasable = void 0;
  };
  const mouseClaim = prevState.mouseReportingActive === true ? "gated" : prevState.mouseReportingActive === false ? "closed" : "legacy";
  const mouseReportActivityLive = () => lastMouseReportAt !== void 0 && now - lastMouseReportAt <= MOUSE_REPORT_ACTIVITY_MS;
  const claimSgrHead = (body, singleReadHead = false) => {
    if (mouseClaim === "closed") return void 0;
    if (SGR_MOUSE_PREFIX_RE.test(body))
      return { releasable: mouseClaim === "gated" };
    if (mouseClaim !== "gated") return void 0;
    if (body === "[<") return { releasable: true };
    if (body === "[")
      return mouseReportActivityLive() || singleReadHead ? { releasable: true } : void 0;
    return void 0;
  };
  const releaseHeldMouseHead = () => {
    if (mouseTailHold === void 0) return;
    if (mouseTailHoldReleasable === true) keys.push(parseKeypress(mouseTailHold));
    clearMouseTailHold();
  };
  const shouldReleaseHold = () => mouseTailHold !== void 0 && (now - (mouseTailHoldAt ?? 0) > MOUSE_TAIL_HOLD_GRACE_MS || mouseTailHoldReleasable === true && mouseTailHold.length > MOUSE_HEAD_HOLD_MAX_LENGTH);
  if (shouldReleaseHold()) releaseHeldMouseHead();
  const tokenQueue = [...tokens];
  for (let qi = 0; qi < tokenQueue.length; qi++) {
    const token = tokenQueue[qi];
    if (token.type === "sequence") {
      const heldTail = terminalResponseReattachTail;
      if (heldTail !== void 0 && heldTail.startsWith("P>|") && mayRecoverTerminalResponseTail && expectedResponseTypes.has("xtversion")) {
        if (token.value === "\x1B" && heldTail.length + 3 <= TERMINAL_RESPONSE_MAX_LENGTH) {
          terminalResponseReattachTail = heldTail + "\x1B";
          win32EscFlushedAt = void 0;
          continue;
        }
        if (token.value === "\x1B\\" || token.value === "\x07") {
          const sequence = "\x1B" + heldTail + token.value;
          const response = sequence.length <= TERMINAL_RESPONSE_MAX_LENGTH ? parseTerminalResponse(sequence) : null;
          if (response?.type === "xtversion") {
            terminalResponseReattachTail = void 0;
            keys.push({ kind: "response", sequence, response });
            continue;
          }
        }
      }
      terminalResponseReattachTail = void 0;
      if (token.value === PASTE_START) {
        inPaste = true;
        pasteBuffer = "";
        releaseHeldMouseHead();
      } else if (token.value === PASTE_END) {
        keys.push(createPasteKey(pasteBuffer));
        inPaste = false;
        pasteBuffer = "";
        releaseHeldMouseHead();
      } else if (inPaste) {
        pasteBuffer += token.value;
      } else {
        const win32 = parseWin32KeyEvent(token.value, win32Ctx);
        if (win32 !== void 0) {
          win32InputMode = true;
          releaseHeldMouseHead();
          if (win32 !== null) {
            for (const key of expandWin32Key(win32)) {
              keys.push(...feedWin32Input(win32Paste, win32Protocol, key));
            }
          }
        } else {
          const claimed = claimProtocolSequence(token.value);
          if (claimed !== null) {
            if (claimed.kind === "mouse") lastMouseReportAt = now;
            releaseHeldMouseHead();
            keys.push(claimed);
          } else {
            const head = token.value.replace(/^\x1b/, "");
            const singleReadHead = token.value === "\x1B[" && prevState.mouseHeadSingleRead === token.value;
            const claim = claimSgrHead(head, singleReadHead);
            if (claim !== void 0 && (!claim.releasable || head.length <= MOUSE_HEAD_HOLD_MAX_LENGTH)) {
              releaseHeldMouseHead();
              mouseTailHold = head;
              mouseTailHoldAt = now;
              mouseTailHoldReleasable = claim.releasable;
            } else if (claim !== void 0 && claim.releasable) {
              releaseHeldMouseHead();
              keys.push(parseKeypress(head));
            } else {
              releaseHeldMouseHead();
              if (token.value === FOCUS_OUT) win32Ctx.held?.clear();
              const parsedKey = parseKeypress(token.value, kittyEventTypes);
              if (!kittyEventTypes && (parsedKey.isRepeat !== void 0 || parsedKey.isRelease === true)) {
                kittyEventTypes = true;
              }
              keys.push(parsedKey);
            }
          }
        }
      }
    } else if (token.type === "text") {
      if (inPaste) {
        pasteBuffer += token.value;
      } else if (WIN32_INPUT_TAILS_RE.test(token.value)) {
        releaseHeldMouseHead();
        terminalResponseReattachTail = void 0;
        for (const tail of token.value.match(WIN32_INPUT_TAIL_RE) ?? []) {
          const win32 = parseWin32KeyEvent("\x1B" + tail, win32Ctx);
          if (win32 !== void 0) win32InputMode = true;
          if (win32 !== void 0 && win32 !== null) {
            for (const key of expandWin32Key(win32)) {
              keys.push(...feedWin32Input(win32Paste, win32Protocol, key));
            }
          }
        }
      } else if (SGR_MOUSE_TAIL_RE.test(token.value) || /^\[M[\x60-\x7f][\x20-\uffff]{2}$/.test(token.value)) {
        releaseHeldMouseHead();
        terminalResponseReattachTail = void 0;
        const resynthesized = "\x1B" + token.value;
        const mouse = parseMouseEvent(resynthesized);
        if (mouse) lastMouseReportAt = now;
        keys.push(mouse ?? parseKeypress(resynthesized));
      } else if (mouseTailHold !== void 0 && SGR_MOUSE_TAIL_PREFIX_RE.test(mouseTailHold + token.value)) {
        terminalResponseReattachTail = void 0;
        const combined = mouseTailHold + token.value;
        const m = combined.match(SGR_MOUSE_TAIL_PREFIX_RE);
        const reportEnd = m[0].length;
        if (reportEnd < combined.length) {
          const suffix = combined.slice(reportEnd);
          tokenQueue.splice(qi + 1, 0, { type: "text", value: suffix });
        }
        const resynthesized = "\x1B" + combined.slice(0, reportEnd);
        clearMouseTailHold();
        const mouse = parseMouseEvent(resynthesized);
        if (mouse) lastMouseReportAt = now;
        keys.push(mouse ?? parseKeypress(resynthesized));
      } else {
        const replyCandidate = (terminalResponseReattachTail ?? "") + token.value;
        const claimedResponse = mayRecoverTerminalResponseTail ? claimExpectedResponseHead(replyCandidate, expectedResponseTypes) : void 0;
        if (claimedResponse) {
          terminalResponseReattachTail = void 0;
          releaseHeldMouseHead();
          keys.push({
            kind: "response",
            sequence: "\x1B" + replyCandidate.slice(0, claimedResponse.consumed),
            response: claimedResponse.response
          });
          const suffix = replyCandidate.slice(claimedResponse.consumed);
          if (suffix) tokenQueue.splice(qi + 1, 0, { type: "text", value: suffix });
        } else {
          const replyStillOpen = mayRecoverTerminalResponseTail && replyCandidate.length <= TERMINAL_RESPONSE_MAX_LENGTH && expectsResponseType("\x1B" + replyCandidate, expectedResponseTypes);
          const freshReplyPrefix = mayRecoverTerminalResponseTail && token.value.length <= TERMINAL_RESPONSE_MAX_LENGTH && expectsResponseType("\x1B" + token.value, expectedResponseTypes);
          if (replyStillOpen) {
            releaseHeldMouseHead();
            terminalResponseReattachTail = replyCandidate;
          } else if (freshReplyPrefix) {
            releaseHeldMouseHead();
            terminalResponseReattachTail = token.value;
          } else {
            terminalResponseReattachTail = void 0;
            const combined = (mouseTailHold ?? "") + token.value;
            const claim = claimSgrHead(token.value);
            const canExtend = mouseTailHold !== void 0 && SGR_MOUSE_HEAD_PREFIX_RE.test(combined);
            if (canExtend && (mouseTailHoldReleasable !== true || combined.length <= MOUSE_HEAD_HOLD_MAX_LENGTH)) {
              mouseTailHold = combined;
            } else if (claim !== void 0 && (!claim.releasable || token.value.length <= MOUSE_HEAD_HOLD_MAX_LENGTH)) {
              releaseHeldMouseHead();
              mouseTailHold = token.value;
              mouseTailHoldAt = now;
              mouseTailHoldReleasable = claim.releasable;
            } else {
              releaseHeldMouseHead();
              keys.push(parseKeypress(token.value));
            }
          }
        }
      }
    }
  }
  if (tokens.length > 0) win32InputStartedAt = void 0;
  if (isRecordPrefix(tokenizer.buffer())) {
    if (tokenizer.buffer().length > WIN32_INPUT_MAX_LENGTH) {
      tokenizer.reset();
      win32InputStartedAt = void 0;
    } else {
      win32InputStartedAt ??= now;
    }
  } else {
    win32InputStartedAt = void 0;
  }
  if (isFlush && inPaste && pasteBuffer) {
    keys.push(createPasteKey(pasteBuffer));
    inPaste = false;
    pasteBuffer = "";
  }
  if (isFlush && !deferFlush && win32Paste.active) {
    let content = win32Paste.buffer;
    for (const k of win32Paste.held) content += win32RecordChar(k) ?? "";
    keys.push(createPasteKey(content, true, win32Paste.carriageReturnBreaks));
    win32Paste.active = false;
    win32Paste.buffer = "";
    win32Paste.held = [];
    win32Paste.matched = 0;
    win32Paste.lastWasCarriageReturn = false;
    win32Paste.carriageReturnBreaks = [];
  } else if (isFlush && !deferFlush && win32Paste.held.length > 0) {
    keys.push(...win32Paste.held);
    win32Paste.held = [];
    win32Paste.matched = 0;
    win32Paste.lastWasCarriageReturn = false;
    win32Paste.carriageReturnBreaks = [];
  }
  if (isFlush && !deferFlush && win32Protocol.held.length > 0) {
    const isMouseCandidate = win32Protocol.sequence.startsWith("\x1B[<") || win32Protocol.sequence.startsWith("\x1B[M");
    if (!isMouseCandidate) keys.push(...win32Protocol.held);
    win32Protocol.held = [];
    win32Protocol.sequence = "";
  }
  if (terminalResponseHoldAt !== void 0 && !isResponsePrefix(tokenizer.buffer())) {
    terminalResponseHoldAt = void 0;
  }
  if (kittyCsiHoldAt !== void 0 && !isKittyCsiPrefix(tokenizer.buffer())) {
    kittyCsiHoldAt = void 0;
  }
  const dispatchableKeys = keys.filter(
    (item) => !(item.kind === "key" && item.isRelease === true)
  );
  const escapeFlushedNow = isFlush && dispatchableKeys.some(
    (key) => key.kind === "key" && key.name === "escape" && key.sequence === "\x1B"
  );
  if (escapeFlushedNow) terminalResponseReattachTail = void 0;
  const newState = {
    mode: inPaste ? "IN_PASTE" : "NORMAL",
    // App.tsx arms its flush timer whenever `incomplete` is non-empty. The
    // tokenizer only reports raw bytes there, so paste-matcher holds (a
    // marker prefix in flight, or an active paste) set a sentinel to get the
    // same 50ms release — a lone Escape stays as responsive as in VT mode.
    // A held mouse prefix rides the same mechanism so its grace window
    // actually opens.
    incomplete: tokenizer.buffer() || (win32Paste.held.length > 0 || win32Paste.active || win32Protocol.held.length > 0 || mouseTailHold !== void 0 ? "\x1B" : ""),
    pasteBuffer,
    // The host gate rides along: App replaces its state with this object on
    // every read, and the hold must stay closed for the whole session.
    win32Capable: prevState.win32Capable,
    // Same host-injected contract for the query evidence: read-only here,
    // re-injected by App on every input call, so it is never stale.
    terminalExpectedResponseTypes: prevState.terminalExpectedResponseTypes,
    win32InputMode,
    win32InputStartedAt,
    win32EscFlushedAt,
    win32HeldKeys: win32Ctx.held && win32Ctx.held.size > 0 ? win32Ctx.held : void 0,
    kittyEventTypes: kittyEventTypes || void 0,
    kittyCsiHoldAt,
    win32HighSurrogate: win32Ctx.high,
    win32AltHighSurrogate: win32Ctx.altHigh,
    win32Paste,
    win32Protocol,
    // The host gate rides along as well: App replaces its state with this
    // object on every read, and re-injects the latest evidence each call.
    mouseReportingActive: prevState.mouseReportingActive,
    lastMouseReportAt,
    mouseTailHold,
    mouseTailHoldAt,
    mouseTailHoldReleasable,
    // Parser-internal transport evidence: set by the read that buffered the
    // head, consumed by the next call (the flush that emits `ESC[`), then
    // cleared because that call feeds nothing.
    mouseHeadSingleRead,
    terminalResponseHoldAt,
    terminalResponseReattachTail,
    // A fresh lone-Escape flush re-arms the window; otherwise the carried
    // stamp keeps it open (see carryTailAfterEscFlush above).
    terminalResponseTailAfterEscFlushAt: escapeFlushedNow ? Date.now() : carryTailAfterEscFlush,
    _tokenizer: tokenizer
  };
  return [dispatchableKeys, newState];
}
var keyName = {
  /* xterm/gnome ESC O letter */
  OP: "f1",
  OQ: "f2",
  OR: "f3",
  OS: "f4",
  /* Application keypad mode (numpad digits 0-9) */
  Op: "0",
  Oq: "1",
  Or: "2",
  Os: "3",
  Ot: "4",
  Ou: "5",
  Ov: "6",
  Ow: "7",
  Ox: "8",
  Oy: "9",
  /* Application keypad mode (numpad operators) */
  Oj: "*",
  Ok: "+",
  Ol: ",",
  Om: "-",
  On: ".",
  Oo: "/",
  OM: "return",
  /* xterm/rxvt ESC [ number ~ */
  "[11~": "f1",
  "[12~": "f2",
  "[13~": "f3",
  "[14~": "f4",
  /* from Cygwin and used in libuv */
  "[[A": "f1",
  "[[B": "f2",
  "[[C": "f3",
  "[[D": "f4",
  "[[E": "f5",
  /* common */
  "[15~": "f5",
  "[17~": "f6",
  "[18~": "f7",
  "[19~": "f8",
  "[20~": "f9",
  "[21~": "f10",
  "[23~": "f11",
  "[24~": "f12",
  /* xterm ESC [ letter */
  "[A": "up",
  "[B": "down",
  "[C": "right",
  "[D": "left",
  "[E": "clear",
  "[F": "end",
  "[H": "home",
  /* xterm/gnome ESC O letter */
  OA: "up",
  OB: "down",
  OC: "right",
  OD: "left",
  OE: "clear",
  OF: "end",
  OH: "home",
  /* xterm/rxvt ESC [ number ~ */
  "[1~": "home",
  "[2~": "insert",
  "[3~": "delete",
  "[4~": "end",
  "[5~": "pageup",
  "[6~": "pagedown",
  /* putty */
  "[[5~": "pageup",
  "[[6~": "pagedown",
  /* rxvt */
  "[7~": "home",
  "[8~": "end",
  /* rxvt keys with modifiers */
  "[a": "up",
  "[b": "down",
  "[c": "right",
  "[d": "left",
  "[e": "clear",
  "[2$": "insert",
  "[3$": "delete",
  "[5$": "pageup",
  "[6$": "pagedown",
  "[7$": "home",
  "[8$": "end",
  Oa: "up",
  Ob: "down",
  Oc: "right",
  Od: "left",
  Oe: "clear",
  "[2^": "insert",
  "[3^": "delete",
  "[5^": "pageup",
  "[6^": "pagedown",
  "[7^": "home",
  "[8^": "end",
  /* misc. */
  "[Z": "tab"
};
var nonAlphanumericKeys = [
  // Filter out single-character values (digits, operators from numpad) since
  // those are printable characters that should produce input
  ...Object.values(keyName).filter((v) => v.length > 1),
  // escape and backspace are assigned directly in parseKeypress (not via the
  // keyName map), so the spread above misses them. Without these, ctrl+escape
  // via Kitty/modifyOtherKeys leaks the literal word "escape" as input text
  // (input-event.ts:58 assigns keypress.name when ctrl is set).
  "escape",
  "backspace",
  "wheelup",
  "wheeldown",
  "wheelleft",
  "wheelright",
  "mouse"
];
var isShiftKey = (code) => {
  return [
    "[a",
    "[b",
    "[c",
    "[d",
    "[e",
    "[2$",
    "[3$",
    "[5$",
    "[6$",
    "[7$",
    "[8$",
    "[Z"
  ].includes(code);
};
var isCtrlKey = (code) => {
  return [
    "Oa",
    "Ob",
    "Oc",
    "Od",
    "Oe",
    "[2^",
    "[3^",
    "[5^",
    "[6^",
    "[7^",
    "[8^"
  ].includes(code);
};
function decodeModifier(modifier) {
  const m = modifier - 1;
  return {
    shift: !!(m & 1),
    meta: !!(m & 2),
    ctrl: !!(m & 4),
    super: !!(m & 8)
  };
}
function keycodeToName(keycode) {
  switch (keycode) {
    case 9:
      return "tab";
    case 13:
      return "return";
    case 27:
      return "escape";
    case 32:
      return "space";
    case 127:
      return "backspace";
    // Kitty keyboard protocol numpad keys (KP_0 through KP_9)
    case 57399:
      return "0";
    case 57400:
      return "1";
    case 57401:
      return "2";
    case 57402:
      return "3";
    case 57403:
      return "4";
    case 57404:
      return "5";
    case 57405:
      return "6";
    case 57406:
      return "7";
    case 57407:
      return "8";
    case 57408:
      return "9";
    case 57409:
      return ".";
    case 57410:
      return "/";
    case 57411:
      return "*";
    case 57412:
      return "-";
    case 57413:
      return "+";
    case 57414:
      return "return";
    case 57415:
      return "=";
    case 57416:
      return ",";
    // Kitty keyboard protocol numpad navigation. Without these, enabling the
    // protocol turns the numpad's arrow/home/end cluster into undefined names
    // that no keybinding (and no scroll or list navigation) can match.
    case 57417:
      return "left";
    case 57418:
      return "right";
    case 57419:
      return "up";
    case 57420:
      return "down";
    case 57421:
      return "pageup";
    case 57422:
      return "pagedown";
    case 57423:
      return "home";
    case 57424:
      return "end";
    case 57425:
      return "insert";
    case 57426:
      return "delete";
    default:
      if (keycode >= 32 && keycode <= 126) {
        return String.fromCharCode(keycode).toLowerCase();
      }
      return void 0;
  }
}
function parseMouseEvent(s) {
  const match = SGR_MOUSE_RE.exec(s);
  if (!match) return null;
  const button = parseInt(match[1], 10);
  if ((button & 64) !== 0) return null;
  return {
    kind: "mouse",
    button,
    action: match[4] === "M" ? "press" : "release",
    col: parseInt(match[2], 10),
    row: parseInt(match[3], 10),
    sequence: s
  };
}
function parseX10MouseEvent(s) {
  if (s.length !== 6 || !s.startsWith("\x1B[M")) return null;
  const button = s.charCodeAt(3) - 32;
  if ((button & 64) !== 0) return null;
  const release = (button & 3) === 3 && (button & 32) === 0;
  return {
    kind: "mouse",
    button,
    action: release ? "release" : "press",
    // X10 coords are 1-indexed like SGR (charCode - 32).
    col: s.charCodeAt(4) - 32,
    row: s.charCodeAt(5) - 32,
    sequence: s
  };
}
function parseKeypress(s = "", kittyEventTypes = false) {
  let parts;
  const key = {
    kind: "key",
    name: "",
    fn: false,
    ctrl: false,
    meta: false,
    shift: false,
    option: false,
    super: false,
    sequence: s,
    raw: s,
    isPasted: false
  };
  key.sequence = key.sequence || s || key.name;
  let match;
  if (match = CSI_U_RE.exec(s)) {
    const codepoint = parseInt(match[1], 10);
    const modifier = match[2] ? parseInt(match[2], 10) || 1 : 1;
    const eventType = match[3] === void 0 ? void 0 : parseInt(match[3], 10);
    const mods = decodeModifier(modifier);
    const name = keycodeToName(codepoint);
    return {
      kind: "key",
      name,
      fn: false,
      ctrl: mods.ctrl,
      meta: mods.meta,
      shift: mods.shift,
      option: false,
      super: mods.super,
      sequence: s,
      raw: s,
      isPasted: false,
      ...eventType === 1 ? { isRepeat: false } : eventType === 2 ? { isRepeat: true } : eventType === 3 ? { isRelease: true } : kittyEventTypes && name !== void 0 ? { isRepeat: false } : {}
    };
  }
  if (match = MODIFY_OTHER_KEYS_RE.exec(s)) {
    const mods = decodeModifier(parseInt(match[1], 10));
    const name = keycodeToName(parseInt(match[2], 10));
    return {
      kind: "key",
      name,
      fn: false,
      ctrl: mods.ctrl,
      meta: mods.meta,
      shift: mods.shift,
      option: false,
      super: mods.super,
      sequence: s,
      raw: s,
      isPasted: false
    };
  }
  if (match = SGR_MOUSE_RE.exec(s)) {
    const button = parseInt(match[1], 10);
    const col = parseInt(match[2], 10) - 1;
    const row = parseInt(match[3], 10) - 1;
    const dir = button & 67;
    if (dir === 64) return createWheelKey(s, "wheelup", col, row, button);
    if (dir === 65) return createWheelKey(s, "wheeldown", col, row, button);
    if (dir === 66) return createWheelKey(s, "wheelleft", col, row, button);
    if (dir === 67) return createWheelKey(s, "wheelright", col, row, button);
    return createNavKey(s, "mouse", false);
  }
  if (s.length === 6 && s.startsWith("\x1B[M")) {
    const button = s.charCodeAt(3) - 32;
    const col = s.charCodeAt(4) - 32 - 1;
    const row = s.charCodeAt(5) - 32 - 1;
    const dir = button & 67;
    if (dir === 64) return createWheelKey(s, "wheelup", col, row, button);
    if (dir === 65) return createWheelKey(s, "wheeldown", col, row, button);
    if (dir === 66) return createWheelKey(s, "wheelleft", col, row, button);
    if (dir === 67) return createWheelKey(s, "wheelright", col, row, button);
    return createNavKey(s, "mouse", false);
  }
  if (s === "\r") {
    key.raw = void 0;
    key.name = "return";
  } else if (s === "\x1B\r" || s === "\x1B\n") {
    key.raw = void 0;
    key.name = "return";
    key.meta = true;
  } else if (s === "\n") {
    key.name = "enter";
  } else if (s === "	") {
    key.name = "tab";
  } else if (s === "\b" || s === "\x1B\b") {
    key.name = "backspace";
    key.meta = s.charAt(0) === "\x1B";
  } else if (s === "\x7F" || s === "\x1B\x7F") {
    key.name = "backspace";
    key.meta = s.charAt(0) === "\x1B";
  } else if (s === "\x1B" || s === "\x1B\x1B") {
    key.name = "escape";
    key.meta = s.length === 2;
  } else if (s === " " || s === "\x1B ") {
    key.name = "space";
    key.meta = s.length === 2;
  } else if (s === "") {
    key.name = "_";
    key.ctrl = true;
  } else if (s <= "" && s.length === 1) {
    key.name = String.fromCharCode(s.charCodeAt(0) + "a".charCodeAt(0) - 1);
    key.ctrl = true;
  } else if (s.length === 1 && s >= "0" && s <= "9") {
    key.name = "number";
  } else if (s.length === 1 && s >= "a" && s <= "z") {
    key.name = s;
  } else if (s.length === 1 && s >= "A" && s <= "Z") {
    key.name = s.toLowerCase();
    key.shift = true;
  } else if (parts = META_KEY_CODE_RE.exec(s)) {
    key.meta = true;
    key.shift = /^[A-Z]$/.test(parts[1]);
  } else if (parts = FN_KEY_RE.exec(s)) {
    const segs = [...s];
    if (segs[0] === "\x1B" && segs[1] === "\x1B") {
      key.option = true;
    }
    const code = [parts[1], parts[2], parts[5], parts[8]].filter(Boolean).join("");
    const modifier = (parts[3] || parts[6] || 1) - 1;
    const eventRaw = parts[4] ?? parts[7];
    const eventType = eventRaw === void 0 ? void 0 : parseInt(eventRaw, 10);
    key.ctrl = !!(modifier & 4);
    key.meta = !!(modifier & 2);
    key.super = !!(modifier & 8);
    key.shift = !!(modifier & 1);
    key.code = code;
    key.name = keyName[code];
    key.shift = isShiftKey(code) || key.shift;
    key.ctrl = isCtrlKey(code) || key.ctrl;
    if (eventType === 1) key.isRepeat = false;
    else if (eventType === 2) key.isRepeat = true;
    else if (eventType === 3) key.isRelease = true;
    else if (kittyEventTypes && key.name !== void 0) key.isRepeat = false;
  }
  if (key.raw === "\x1Bb") {
    key.meta = true;
    key.name = "left";
  } else if (key.raw === "\x1Bf") {
    key.meta = true;
    key.name = "right";
  }
  switch (s) {
    case "\x1B[1~":
      return createNavKey(s, "home", false, kittyEventTypes);
    case "\x1B[4~":
      return createNavKey(s, "end", false, kittyEventTypes);
    case "\x1B[5~":
      return createNavKey(s, "pageup", false, kittyEventTypes);
    case "\x1B[6~":
      return createNavKey(s, "pagedown", false, kittyEventTypes);
    case "\x1B[1;5D":
      return createNavKey(s, "left", true, kittyEventTypes);
    case "\x1B[1;5C":
      return createNavKey(s, "right", true, kittyEventTypes);
  }
  if (!key.name && !key.code && COMPLETE_CSI_RE.test(s)) {
    key.code = s.slice(1);
  }
  return key;
}
function createNavKey(s, name, ctrl, kittyEventTypes = false) {
  return {
    kind: "key",
    name,
    ctrl,
    meta: false,
    shift: false,
    option: false,
    super: false,
    fn: false,
    sequence: s,
    raw: s,
    isPasted: false,
    ...kittyEventTypes ? { isRepeat: false } : {}
  };
}
function createWheelKey(s, name, col, row, button) {
  return {
    kind: "key",
    name,
    ctrl: (button & 16) !== 0,
    meta: (button & 8) !== 0,
    shift: (button & 4) !== 0,
    option: false,
    super: false,
    fn: false,
    sequence: s,
    raw: s,
    isPasted: false,
    mouseCol: col,
    mouseRow: row,
    mouseButton: button
  };
}

// src/ink/events/input-event.ts
function parseKey(keypress) {
  const key = {
    upArrow: keypress.name === "up",
    downArrow: keypress.name === "down",
    leftArrow: keypress.name === "left",
    rightArrow: keypress.name === "right",
    pageDown: keypress.name === "pagedown",
    pageUp: keypress.name === "pageup",
    wheelUp: keypress.name === "wheelup",
    wheelDown: keypress.name === "wheeldown",
    wheelLeft: keypress.name === "wheelleft",
    wheelRight: keypress.name === "wheelright",
    home: keypress.name === "home",
    end: keypress.name === "end",
    return: keypress.name === "return",
    escape: keypress.name === "escape",
    fn: keypress.fn,
    ctrl: keypress.ctrl,
    shift: keypress.shift,
    tab: keypress.name === "tab",
    backspace: keypress.name === "backspace",
    delete: keypress.name === "delete",
    // `parseKeypress` parses \u001B\u001B[A (meta + up arrow) as meta = false
    // but with option = true, so we need to take this into account here
    // to avoid breaking changes in Ink.
    // TODO(vadimdemedes): consider removing this in the next major version.
    meta: keypress.meta || keypress.name === "escape" || keypress.option,
    // Super (Cmd on macOS / Win key) — only arrives via kitty keyboard
    // protocol CSI u sequences. Distinct from meta (Alt/Option) so
    // bindings like cmd+c can be expressed separately from opt+c.
    super: keypress.super,
    isPasted: keypress.isPasted === true,
    ...keypress.isRepeat === void 0 ? {} : { isRepeat: keypress.isRepeat },
    mouseCol: keypress.mouseCol,
    mouseRow: keypress.mouseRow
  };
  let input = keypress.ctrl ? keypress.name : keypress.sequence;
  if (input === void 0) {
    input = "";
  }
  if (keypress.ctrl && input === "space") {
    input = " ";
  }
  if (keypress.code && !keypress.name) {
    input = "";
  }
  if (!keypress.name && /^\[<\d+;\d+;\d+[Mm]/.test(input)) {
    input = "";
  }
  if (input.startsWith("\x1B")) {
    input = input.slice(1);
  }
  let processedAsSpecialSequence = false;
  if (/^\[\d/.test(input) && input.endsWith("u")) {
    if (!keypress.name) {
      input = "";
    } else {
      input = keypress.name === "space" ? " " : nonAlphanumericKeys.includes(keypress.name) ? "" : keypress.name;
    }
    processedAsSpecialSequence = true;
  }
  if (input.startsWith("[27;") && input.endsWith("~")) {
    if (!keypress.name) {
      input = "";
    } else {
      input = keypress.name === "space" ? " " : nonAlphanumericKeys.includes(keypress.name) ? "" : keypress.name;
    }
    processedAsSpecialSequence = true;
  }
  if (input.startsWith("O") && input.length === 2 && keypress.name && keypress.name.length === 1) {
    input = keypress.name;
    processedAsSpecialSequence = true;
  }
  if (!processedAsSpecialSequence && keypress.name && nonAlphanumericKeys.includes(keypress.name)) {
    input = "";
  }
  if (input.length === 1 && typeof input[0] === "string" && input[0] >= "A" && input[0] <= "Z") {
    key.shift = true;
  }
  return [key, input];
}
var InputEvent = class extends Event {
  /**
   * The raw parsed keypress this event was built from.
   */
  keypress;
  /**
   * Named-key flags describing which keys the keypress reports as pressed.
   */
  key;
  /**
   * The text input produced by this keypress ('' for non-printing keys).
   */
  input;
  /** True when this input arrived as a bracketed paste (terminal paste —
   *  Ctrl+Shift+V / right-click) rather than typed characters. Handlers use
   *  this to insert paste content verbatim instead of treating newlines as
   *  Enter/submit. */
  isPasted;
  constructor(keypress) {
    super();
    const [key, input] = parseKey(keypress);
    this.keypress = keypress;
    this.key = key;
    this.input = input;
    this.isPasted = keypress.isPasted === true;
  }
};



export { parseMultipleKeypresses, parseKey, createTokenizer, INITIAL_STATE };
