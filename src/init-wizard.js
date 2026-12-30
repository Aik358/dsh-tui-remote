// 初始化向导与多路径选择模块：扫描本机 dsh 安装入口、探测本地 Host、持久化用户选择。
// 仅依赖 Node 内置模块与同级目录的 config.js；所有异常均降级处理，绝不因单个路径失败中断整体扫描。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { execFile as nodeExecFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { DEFAULT_CONFIG, readConfig, writeConfig, configFilePath } from './config.js';

const DEFAULT_HOST_URLS = ['http://127.0.0.1:19387', 'http://127.0.0.1:3080'];
const DESKTOP_SHIM_REASON = '桌面壳启动脚本，不含本地 @deepseek-ai/dsh 包';

// Windows 下 launcher 查找的文件名（按优先级排列，同入口去重时优先保留 .cmd）
const LAUNCHER_NAMES = ['dsh.cmd', 'dsh', 'dsh.ps1', 'dsh.exe', 'dsh-tui.cmd', 'dsh-tui', 'dsh-tui.ps1', 'dsh.bat', 'dst.cmd', 'dst'];

/** 安全判断路径是否为文件。 */
function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

/** 安全判断路径是否为目录。 */
function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

/** 规范化路径用于比较与去重（Windows 不区分大小写，统一分隔符并去末尾分隔符）。 */
function normalizeKey(p) {
  if (!p) return '';
  const resolved = path.resolve(String(p));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** 去除末尾斜杠的 URL 规范化。 */
function normalizeUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function safeHomedir() {
  try { return os.homedir(); } catch { return ''; }
}

/** 安全读取 JSON 文件，失败返回 null。 */
function readJsonSafe(file) {
  try {
    if (!isFile(file)) return null;
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** 生成稳定的安装项 id（基于规范化关键路径的短哈希，跨次扫描不变）。 */
function makeId(prefix, key) {
  return prefix + '-' + createHash('sha256').update(normalizeKey(key)).digest('hex').slice(0, 12);
}

/**
 * 纯 Node 读取 Electron app.asar 内的文件（只读、不修改任何内容）。
 * 普通 Node 的 fs 无法穿透 asar，这里按 asar 的 Pickle 头格式解析目录索引与偏移。
 */
function createAsarReader(asarPath) {
  let fd = null;
  let header = null;
  let dataOffset = 0;
  try {
    if (!isFile(asarPath)) return null;
    fd = fs.openSync(asarPath, 'r');
    const head = Buffer.alloc(16);
    if (fs.readSync(fd, head, 0, 16, 0) < 16) { fs.closeSync(fd); return null; }
    const headerPickleSize = head.readUInt32LE(4);
    const jsonLength = head.readUInt32LE(12);
    if (jsonLength <= 0 || jsonLength > 128 * 1024 * 1024) { fs.closeSync(fd); return null; }
    const hbuf = Buffer.alloc(jsonLength);
    if (fs.readSync(fd, hbuf, 0, jsonLength, 16) < jsonLength) { fs.closeSync(fd); return null; }
    header = JSON.parse(hbuf.toString('utf8'));
    dataOffset = 8 + headerPickleSize;
  } catch {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* 忽略 */ } }
    return null;
  }

  function findNode(innerPath) {
    const parts = String(innerPath || '').replace(/^[\\/]+|[\\/]+$/g, '').split(/[\\/]+/).filter(Boolean);
    let cur = header;
    for (const part of parts) {
      if (!cur || !cur.files) return null;
      cur = cur.files[part];
    }
    return cur || null;
  }

  return {
    exists(innerPath) {
      const node = findNode(innerPath);
      return !!(node && !node.files);
    },
    readJson(innerPath) {
      try {
        const node = findNode(innerPath);
        if (!node || node.files) return null;
        if (node.unpacked) return readJsonSafe(asarPath + '.unpacked' + path.sep + innerPath.replace(/\//g, path.sep));
        const buf = Buffer.alloc(node.size);
        fs.readSync(fd, buf, 0, node.size, dataOffset + Number(node.offset));
        return JSON.parse(buf.toString('utf8'));
      } catch {
        return null;
      }
    },
    close() {
      if (fd !== null) { try { fs.closeSync(fd); } catch { /* 忽略 */ } fd = null; }
    },
  };
}

/**
 * 调用外部命令读取文本输出。优先使用注入的 options.exec / options.execFile（便于测试），
 * 默认用 execFile（数组传参，绝不启用 shell 模式，避免转义问题与 .cmd 的 EINVAL）。
 */
function runCommandCapture(options, file, args, timeoutMs = 10000) {
  const custom = (options && (options.exec || options.execFile)) || null;
  if (typeof custom === 'function') {
    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => { if (!settled) { settled = true; resolve(typeof val === 'string' ? val : (val && val.stdout != null ? String(val.stdout) : '')); } };
      try {
        // 支持回调风格 exec(file, args, cb) 与 Promise/同步返回风格 exec(file, args)
        const ret = custom.length >= 3
          ? custom(file, args, (err, stdout) => done(err ? '' : String(stdout || '')))
          : custom(file, args);
        if (ret && typeof ret.then === 'function') {
          ret.then((v) => done(v)).catch(() => done(''));
        } else if (custom.length < 3) {
          done(ret);
        }
      } catch {
        done('');
      }
    });
  }
  return new Promise((resolve) => {
    try {
      nodeExecFile(file, args, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
        resolve(err ? '' : String(stdout || ''));
      });
    } catch {
      resolve('');
    }
  });
}

/**
 * 读取持久化的 Machine 与 User PATH（Windows 通过 PowerShell 读取注册表环境变量），
 * 失败或为空时回退 process.env.PATH。返回去重后的目录列表。
 */
async function readPersistentPathDirs(options = {}) {
  const env = (options && options.env) || process.env;
  const rawDirs = [];
  const isWin = (options.platform || process.platform) === 'win32';
  if (isWin) {
    const script = "[Environment]::GetEnvironmentVariable('Path','Machine'); Write-Output '---DSH_REFLECT_PATH_SPLIT---'; [Environment]::GetEnvironmentVariable('Path','User')";
    const out = await runCommandCapture(options, 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 10000);
    if (out && out.includes('---DSH_REFLECT_PATH_SPLIT---')) {
      const parts = out.split('---DSH_REFLECT_PATH_SPLIT---');
      const machinePart = parts[0];
      const userPart = parts[1] || '';
      for (const part of [machinePart, userPart]) {
        for (const item of String(part || '').split(';')) {
          const trimmed = item.trim().replace(/^"|"$/g, '');
          if (trimmed) rawDirs.push(trimmed);
        }
      }
    }
  } else {
    const out = await runCommandCapture(options, '/bin/sh', ['-lc', 'printf %s "$PATH"'], 5000);
    if (out) {
      for (const item of out.split(':')) { if (item.trim()) rawDirs.push(item.trim()); }
    }
  }
  // 回退及补充当前进程 PATH 中的目录
  if (env && typeof env.PATH === 'string') {
    for (const item of env.PATH.split(isWin ? ';' : ':')) {
      const trimmed = item.trim().replace(/^"|"$/g, '');
      if (trimmed) rawDirs.push(trimmed);
    }
  }
  const seen = new Set();
  const result = [];
  for (const dir of rawDirs) {
    // 展开 %VAR% 形式的环境变量引用
    const expanded = dir.replace(/%([^%]+)%/g, (m, name) => (env && env[name] ? env[name] : m));
    const key = normalizeKey(expanded);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(path.resolve(expanded));
  }
  return result;
}

/** 常见固定安装目录兜底（包含 npm 全局目录、独立 standalone 目录与桌面 runtime 目录）。 */
function getFallbackDirs(env = process.env) {
  const home = (env && env.USERPROFILE) || safeHomedir();
  const appData = (env && env.APPDATA) || (home ? path.join(home, 'AppData', 'Roaming') : '');
  const dirs = [];
  // Explicit user/config overrides first
  if (env && env.DSH_TUI_REFLECT_DSH_BIN) dirs.push(path.dirname(path.resolve(env.DSH_TUI_REFLECT_DSH_BIN)));
  try {
    const cfg = readConfig();
    if (cfg && cfg.dshBin) dirs.push(path.dirname(path.resolve(cfg.dshBin)));
    if (cfg && cfg.packageDir) dirs.push(path.resolve(cfg.packageDir));
  } catch { /* ignore unreadable config during scan */ }
  // Standard npm global prefix & Node installation directories (cross-user portable)
  if (home) {
    if (appData) dirs.push(path.join(appData, 'npm'));
    dirs.push(path.join(home, '.dsh', 'npm'));
    dirs.push(path.join(home, 'AppData', 'Local', 'Programs', 'nodejs'));
  }
  if (process.platform === 'win32') {
    if (env && env.ProgramFiles) dirs.push(path.join(env.ProgramFiles, 'nodejs'));
    dirs.push('C:\\Program Files\\nodejs');
  } else {
    dirs.push('/usr/local/bin', '/usr/bin');
  }
  return dirs.filter((d) => isDir(d));
}
/**
 * 从 launcher 文本中解析 node 可执行文件路径与候选 JS 入口路径。
 * 兼容 npm 的 .cmd（%dp0%）、PowerShell（$PSScriptRoot / $basedir）与 sh（$basedir）脚本。
 */
function extractFromLauncherText(text, binDir) {
  const jsCandidates = [];
  let nodeCandidate = '';
  // 统一把 %~dp0 / %dp0% / $basedir / $PSScriptRoot 展开为 binDir（末尾带分隔符）
  const expanded = String(text || '')
    .replace(/%~dp0%|%~dp0|%dp0%/gi, binDir + path.sep)
    .replace(/\$\(dirname[^)]*\)|\$basedir|\$PSScriptRoot/gi, binDir + path.sep);

  const pushCandidate = (rawInput) => {
    let raw = String(rawInput || '').trim();
    if (!raw) return;
    // 若残留了命令拼接符（如 %COMSPEC% & ），从最后一个引号或盘符或 .\ / ..\ 之后截取
    const driveMatch = /[A-Za-z]:[\\/]/.exec(raw);
    if (driveMatch) {
      raw = raw.slice(driveMatch.index);
    } else {
      // 剥离 cmd 中 `title ... & ` 等命令残留：寻找第一个看起来是路径起点的片段
      const relMatch = /(?:^|\s|\"|\')(\.\.?[\\/]|[A-Za-z0-9_.@-]+[\\/][^\s]*)$/i.exec(raw);
      if (relMatch && !raw.startsWith(binDir)) raw = relMatch[1];
    }
    // 去掉末尾可能粘连的非路径字符
    raw = raw.replace(/[\s;&|)]+$/u, '');
    if (!/\.m?c?js$/i.test(raw)) return;
    const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(binDir, raw);
    if (!jsCandidates.includes(abs)) jsCandidates.push(abs);
  };

  // 1) 优先提取引号包裹的完整路径（支持含空格的用户目录）
  const quotedRegex = /"([^"\r\n]+\.m?c?js)"|\'([^\'\r\n]+\.m?c?js)\'/gi;
  let m;
  while ((m = quotedRegex.exec(expanded)) !== null) {
    pushCandidate(m[1] || m[2]);
  }
  // 2) 补充未加引号的路径（例如部分 .cmd 不带引号）
  if (jsCandidates.length === 0) {
    const bareRegex = /([^\s"';&|]+\.m?c?js)/gi;
    while ((m = bareRegex.exec(expanded)) !== null) pushCandidate(m[1]);
  }

  // 提取 node.exe 线索（支持盘符绝对路径与正斜杠展开后的路径）
  const nodeMatch = /([A-Za-z]:[\\/][^"'\r\n]*?node\.exe)/i.exec(expanded);
  if (nodeMatch) {
    const p = path.resolve(nodeMatch[1]);
    if (isFile(p)) nodeCandidate = p;
  }
  if (!nodeCandidate && isFile(path.join(binDir, 'node.exe'))) {
    nodeCandidate = path.join(binDir, 'node.exe');
  }
  return { jsCandidates, nodePath: nodeCandidate };
}

/**
 * 推断纯 Node 可执行文件路径：避免在 Electron 宿主内把 DeepSeek Harness.exe 误当作 node.exe 传给子进程。
 * 优先使用当前进程的 node（非 Electron 时），否则在 PATH 与常见安装目录中寻找 node.exe。
 */
function resolveDefaultNodePath() {
  if (!process.versions.electron && isFile(process.execPath)) return process.execPath;
  const env = process.env;
  const pathVal = env && typeof env.PATH === 'string' ? env.PATH : '';
  const dirs = pathVal.split(';').map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
  if (process.platform === 'win32') dirs.push('C:\\Program Files\\nodejs');
  else dirs.push('/usr/local/bin', '/usr/bin');
  try { const cfg = readConfig(); if (cfg && cfg.dshBin) dirs.push(path.dirname(path.resolve(cfg.dshBin))); } catch {}
  for (const d of dirs) {
    const candidate = path.join(d, 'node.exe');
    if (isFile(candidate)) return candidate;
  }
  return process.execPath;
}
/** 在候选 JS 中优先挑选最匹配入口名称的脚本。 */
function pickEntryJs(candidates, binName) {
  if (candidates.length === 0) return '';
  const wantTui = /^dsh-tui|^dst/i.test(binName);
  const existing = candidates.filter((p) => isFile(p));
  const pool = existing.length > 0 ? existing : candidates;
  if (wantTui) {
    const tui = pool.find((p) => /dsh-tui\.js$/i.test(p)) || pool.find((p) => /dsh-tui/i.test(p));
    if (tui) return tui;
  } else {
    const dsh = pool.find((p) => /@deepseek-ai[\\/]dsh[\\/]lib[\\/]bin\.js$/i.test(p)) || pool.find((p) => /[\\/]bin\.js$/i.test(p));
    if (dsh) return dsh;
  }
  return pool[0];
}

/**
 * 从某个包目录向上/向旁边查找 @deepseek-ai/dsh-app-boot 版本（尽力而为，找不到返回空串）。
 */
function findRuntimeVersion(packageDir, options = {}) {
  if (!packageDir) return '';
  const checked = new Set();
  let cur = path.resolve(packageDir);
  for (let depth = 0; depth < 8; depth += 1) {
    const key = normalizeKey(cur);
    if (checked.has(key)) break;
    checked.add(key);
    const candidates = [
      path.join(cur, 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'package.json'),
      path.join(cur, '@deepseek-ai', 'dsh-app-boot', 'package.json'),
    ];
    for (const c of candidates) {
      const j = readJsonSafe(c);
      if (j && typeof j.version === 'string' && j.version) return j.version;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return '';
}

/** 向上查找指定包名（name 精确匹配）的 package.json 所在目录。 */
function findPackageDirByName(startDir, pkgName, maxDepth = 8) {
  let cur = path.resolve(startDir);
  for (let i = 0; i < maxDepth; i += 1) {
    const pkgFile = path.join(cur, 'package.json');
    const j = readJsonSafe(pkgFile);
    if (j && j.name === pkgName) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return '';
}

/**
 * 解析单个入口文件（.cmd/.ps1/sh/js），返回统一的安装项结构。
 */
function inspectEntryFile(binPath, context = {}) {
  const asarReader = context.asarReader || null;
  const rawBinPath = path.resolve(binPath);
  const binName = path.basename(rawBinPath);

  // 处理软链接：解析真实目标文件辅助解析内容，但 binPath 保留用户入口
  let realBin = rawBinPath;
  try {
    const st = fs.lstatSync(rawBinPath);
    if (st.isSymbolicLink()) realBin = fs.realpathSync(rawBinPath);
  } catch { /* 忽略 */ }
  const effectiveDir = path.dirname(realBin);

  // 若入口本身是 .js（例如直接定位到 lib/bin.js 的 host-package 项）
  if (/\.m?c?js$/i.test(realBin)) {
    return buildFromJsEntry(rawBinPath, realBin, context);
  }

  let text = '';
  try {
    text = fs.readFileSync(realBin, 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  } catch {
    return makeItem({
      kind: 'launcher',
      binPath: rawBinPath,
      entryJs: '',
      packageDir: '',
      cliVersion: '',
      runtimeVersion: '',
      nodePath: context.nodePath || resolveDefaultNodePath(),
      worksAsHost: false,
      reason: '无法读取启动脚本内容或不是文本脚本',
    });
  }

  const { jsCandidates, nodePath } = extractFromLauncherText(text, effectiveDir);
  const resolvedNodePath = nodePath || context.nodePath || process.execPath;

  // 1) 桌面壳 shim 判定：包含 ELECTRON_RUN_AS_NODE、app.asar、dsh-desktop-host，或位于桌面 runtime/cli/bin 下
  const lowerBin = normalizeKey(rawBinPath);
  const looksDesktopShim =
    /electron_run_as_node/i.test(text) ||
    /app\.asar/i.test(text) ||
    /dsh-desktop-host/i.test(text) ||
    /deepseek harness\.exe/i.test(text) ||
    /[\\/]resources[\\/]runtime[\\/]cli[\\/]bin/i.test(rawBinPath) ||
    /dsh_desktop[\\/]resources[\\/]runtime/i.test(lowerBin);

  if (looksDesktopShim) {
    const shimEntry = jsCandidates[0] || '';
    const runtimeVersion = (asarReader && (
      (asarReader.readJson('dsh/package.json') || {}).version ||
      (asarReader.readJson('package.json') || {}).version
    )) || '';
    return makeItem({
      kind: 'app-shim',
      binPath: rawBinPath,
      entryJs: shimEntry,
      packageDir: '',
      cliVersion: '',
      runtimeVersion: runtimeVersion || '',
      nodePath: resolvedNodePath || resolveDefaultNodePath(),
      worksAsHost: false,
      reason: DESKTOP_SHIM_REASON,
    });
  }

  // 2) 常规 launcher：寻找追踪到的 JS 入口
  const entryJs = pickEntryJs(jsCandidates, binName);
  if (entryJs) {
    return buildFromJsEntry(rawBinPath, entryJs, { ...context, nodePath: resolvedNodePath || resolveDefaultNodePath(), fromLauncher: true });
  }

  return makeItem({
    kind: 'launcher',
    binPath: rawBinPath,
    entryJs: '',
    packageDir: '',
    cliVersion: '',
    runtimeVersion: '',
    nodePath: resolvedNodePath || resolveDefaultNodePath(),
    worksAsHost: false,
    reason: '未能从启动脚本中解析到目标 JS 入口，不能确认是本地 @deepseek-ai/dsh 包',
  });
}

/** 根据已定位的 JS 入口文件回溯 package.json 与版本，并计算 worksAsHost。 */
function buildFromJsEntry(binPath, entryJs, context = {}) {
  const absEntry = path.resolve(entryJs);
  const asarReader = context.asarReader || null;
  let pkgDir = findPackageDirByName(path.dirname(absEntry), '@deepseek-ai/dsh', 6);
  if (!pkgDir) pkgDir = findPackageDirByName(path.dirname(absEntry), '@deepseek-harness-tui/dsh-tui', 4);
  if (!pkgDir) {
    let cur = path.dirname(absEntry);
    for (let i = 0; i < 5; i += 1) {
      const j = readJsonSafe(path.join(cur, 'package.json'));
      if (j) { pkgDir = cur; break; }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }

  // 若路径位于 app.asar 归档内：读取版本元数据用纯 Node asar 解析器（保证在独立 node.exe 下同样准确），
  // 且内部文件不作为 worksAsHost=true 的独立本地包入口（独立 node.exe 不能直接用普通 fs 执行 asar 内文件）。
  const asarMatch = /^(.*app\.asar)[\\/](.+)$/i.exec(absEntry);
  if (asarMatch) {
    const asarPath = asarMatch[1];
    const innerPath = asarMatch[2].replace(/\\/g, '/');
    const reader = asarReader || createAsarReader(asarPath);
    const ownReader = !asarReader && reader;
    let version = '';
    let rtVersion = '';
    try {
      if (reader) {
        const parts = innerPath.split('/');
        // 向上寻找 package.json
        for (let i = parts.length - 2; i >= 0; i -= 1) {
          const candidate = parts.slice(0, i + 1).join('/') + '/package.json';
          const pj = reader.readJson(candidate);
          if (pj) { version = pj.version || ''; break; }
        }
        const boot = reader.readJson('dsh/node_modules/@deepseek-ai/dsh-app-boot/package.json');
        rtVersion = (boot && boot.version) || '';
      }
    } finally {
      if (ownReader) reader.close();
    }
    return makeItem({
      kind: 'app-shim',
      binPath: context.binPath || binPath,
      entryJs: absEntry,
      packageDir: '',
      cliVersion: version,
      runtimeVersion: rtVersion || version,
      nodePath: context.nodePath || resolveDefaultNodePath(),
      worksAsHost: false,
      reason: '入口位于桌面 app.asar 归档内部，独立 node.exe 无法直接以普通文件路径执行；如需连接桌面 Host 请直接使用 Host URL',
    });
  }

  const pkgJson = pkgDir ? readJsonSafe(path.join(pkgDir, 'package.json')) : null;
  const pkgName = pkgJson && typeof pkgJson.name === 'string' ? pkgJson.name : '';
  const cliVersion = pkgJson && typeof pkgJson.version === 'string' ? pkgJson.version : '';
  const libBinJs = pkgDir ? path.join(pkgDir, 'lib', 'bin.js') : '';
  const entryExists = isFile(absEntry);
  const libBinExists = !!(libBinJs && isFile(libBinJs));

  const isDshPkg = pkgName === '@deepseek-ai/dsh';
  const isHostEntryJs = /[\\/]lib[\\/]bin\.js$/i.test(absEntry);
  // worksAsHost：包目录下存在 lib/bin.js，且从 launcher 追踪到的就是 @deepseek-ai/dsh 的 lib/bin.js
  const worksAsHost = isDshPkg && libBinExists && isHostEntryJs && entryExists;

  let reason = '';
  if (worksAsHost) {
    reason = '本地 @deepseek-ai/dsh 包入口（含 lib/bin.js），可作为 Host CLI 启动';
  } else if (pkgName === '@deepseek-harness-tui/dsh-tui' || /dsh-tui\.js$/i.test(absEntry)) {
    reason = 'dsh-tui 前端委托启动器，非 @deepseek-ai/dsh 的 lib/bin.js 宿主入口（请选用同目录的 dsh.cmd 或本地 dsh 包）';
  } else if (!isDshPkg) {
    reason = '追踪到的脚本不属于 @deepseek-ai/dsh 包，不能作为本地 Host 包入口';
  } else if (!libBinExists) {
    reason = '包目录下缺少 lib/bin.js，无法作为本地 Host 启动';
  } else {
    reason = '入口脚本未直接指向包内 lib/bin.js，不能确认可直接作为 Host 入口';
  }

  const nodePath = context.nodePath || resolveDefaultNodePath();
  return makeItem({
    kind: context.kind || (context.fromLauncher ? 'launcher' : 'host-package'),
    binPath: path.resolve(binPath),
    entryJs: absEntry,
    packageDir: pkgDir || '',
    cliVersion,
    runtimeVersion: findRuntimeVersion(pkgDir, { asarReader }),
    nodePath,
    worksAsHost,
    reason,
  });
}

/** 构造字段顺序统一的对象。 */
function makeItem(fields) {
  const idKey = (fields.binPath || '') + '|' + (fields.entryJs || '');
  return {
    id: makeId(fields.kind === 'app-shim' ? 'app' : 'dsh', fields.kind + ':' + idKey),
    label: buildLabel(fields),
    kind: fields.kind || 'launcher',
    binPath: fields.binPath || '',
    entryJs: fields.entryJs || '',
    packageDir: fields.packageDir || '',
    cliVersion: fields.cliVersion || '',
    runtimeVersion: fields.runtimeVersion || '',
    nodePath: fields.nodePath || resolveDefaultNodePath(),
    worksAsHost: !!fields.worksAsHost,
    reason: fields.reason || '',
  };
}

function buildLabel(fields) {
  const base = path.basename(fields.packageDir || fields.binPath || '');
  if (fields.kind === 'app-shim') return '桌面版启动壳' + (fields.runtimeVersion ? '（宿主 runtime ' + fields.runtimeVersion + '）' : '') + '（' + fields.binPath + '）';
  const ver = fields.cliVersion ? ('v' + fields.cliVersion) : (fields.runtimeVersion ? ('runtime ' + fields.runtimeVersion) : '未知版本');
  return base + ' [' + ver + '] ' + fields.binPath;
}

/** 比较版本号数字段：返回正数表示 va 较新，负数表示 vb 较新，相等返回 0。 */
function compareVersions(va, vb) {
  const pa = String(va || '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(vb || '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da - db;
  }
  return 0;
}

/** 排序比较：可作 Host 的优先（其中版本较新的优先），其次普通 launcher 优先于 app-shim / TUI 委托脚本。 */
function compareItems(a, b) {
  if (a.worksAsHost !== b.worksAsHost) return a.worksAsHost ? -1 : 1;
  if (a.worksAsHost) {
    const vc = compareVersions(b.cliVersion, a.cliVersion);
    if (vc !== 0) return vc;
  }
  const rank = (it) => (it.kind === 'launcher' ? 0 : it.kind === 'host-package' ? 1 : 2);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  return a.binPath.localeCompare(b.binPath, 'zh-Hans-CN');
}

/**
 * 扫描本机所有 dsh 安装与启动入口。
 * @param {object} [options] 可注入 exec / execFile 用于测试；可选 pathDirs、extraDirs、includeFallback、includeHostPackages
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
export async function scanDshInstallations(options = {}) {
  const opts = options || {};
  const asarReader = null /* 按需按实际 app.asar 路径惰性打开，跨用户安装目录自适应 */;
  try {
    const dirs = [];
    if (Array.isArray(opts.pathDirs)) {
      dirs.push(...opts.pathDirs.map((d) => path.resolve(String(d))));
    } else {
      dirs.push(...await readPersistentPathDirs(opts));
    }
    if (opts.includeFallback !== false) dirs.push(...getFallbackDirs(opts.env || process.env));
    if (Array.isArray(opts.extraDirs)) dirs.push(...opts.extraDirs.map((d) => path.resolve(String(d))));

    // 额外扫描 node_modules/.bin 目录：standalone 安装常把 dsh.cmd 放在 .bin 下而不在根目录
    const initialSnapshot = [...dirs];
    for (const orig of initialSnapshot) {
      const binSub = path.join(orig, 'node_modules', '.bin');
      if (isDir(binSub)) dirs.push(binSub);
      const innerBin = path.join(orig, '.bin');
      if (path.basename(orig) === 'node_modules' && isDir(innerBin)) dirs.push(innerBin);
    }

    const seenDir = new Set();
    const uniqueDirs = [];
    for (const d of dirs) {
      const k = normalizeKey(d);
      if (!k || seenDir.has(k) || !isDir(d)) continue;
      seenDir.add(k);
      uniqueDirs.push(d);
    }

    const rawItems = [];
    for (const dir of uniqueDirs) {
      for (const name of LAUNCHER_NAMES) {
        const full = path.join(dir, name);
        if (isFile(full)) {
          try {
            rawItems.push(inspectEntryFile(full, { asarReader }));
          } catch (err) {
            rawItems.push(makeItem({
              kind: 'launcher', binPath: full, worksAsHost: false,
              reason: '解析入口时出错：' + (err && err.message ? err.message : String(err)),
            }));
          }
        }
      }
    }

    // 补充 host-package 候选：寻找 node_modules/@deepseek-ai/dsh 包（含没有 .cmd 的独立安装）
    if (opts.includeHostPackages !== false) {
      const pkgDirsMap = new Map();
      const addPkgCandidate = (p) => {
        if (isDir(p)) pkgDirsMap.set(normalizeKey(p), p);
      };
      for (const dir of uniqueDirs) {
        if (path.basename(dir) === '.bin' && path.basename(path.dirname(dir)) === 'node_modules') {
          addPkgCandidate(path.join(path.dirname(dir), '@deepseek-ai', 'dsh'));
        } else if (path.basename(dir) === 'node_modules') {
          addPkgCandidate(path.join(dir, '@deepseek-ai', 'dsh'));
        } else {
          addPkgCandidate(path.join(dir, 'node_modules', '@deepseek-ai', 'dsh'));
        }
      }
      if (opts.includeFallback !== false || !Array.isArray(opts.pathDirs)) {
        const extraRoots = getFallbackDirs();
        for (const fixedRoot of extraRoots) {
          addPkgCandidate(path.join(fixedRoot, 'node_modules', '@deepseek-ai', 'dsh'));
        }
      }
      for (const pkgDir of pkgDirsMap.values()) {
        if (/\.asar[\\/]/i.test(pkgDir)) continue;
        const libBin = path.join(pkgDir, 'lib', 'bin.js');
        if (!isFile(libBin)) continue;
        // 若已有可用的 launcher 指向同一 lib/bin.js，优先用 launcher（用户可直接执行的 .cmd）
        const hasLauncher = rawItems.some((it) => it.worksAsHost && normalizeKey(it.entryJs) === normalizeKey(libBin));
        if (!hasLauncher) {
          rawItems.push(buildFromJsEntry(libBin, libBin, { asarReader, kind: 'host-package', fromLauncher: false }));
        }
      }
    }

    // 去重：优先 worksAsHost=true，其次 .cmd 扩展名，再次 launcher > host-package
    const byKey = new Map();
    const ranked = [...rawItems].sort((a, b) => {
      if (a.worksAsHost !== b.worksAsHost) return a.worksAsHost ? -1 : 1;
      const extScore = (it) => (/\.cmd$/i.test(it.binPath) ? 0 : (/\.ps1$/i.test(it.binPath) ? 2 : 1));
      const s = extScore(a) - extScore(b);
      if (s !== 0) return s;
      const kRank = (it) => (it.kind === 'launcher' ? 0 : it.kind === 'host-package' ? 1 : 2);
      if (kRank(a) !== kRank(b)) return kRank(a) - kRank(b);
      return a.binPath.localeCompare(b.binPath);
    });

    for (const it of ranked) {
      const key = (it.entryJs && isFile(it.entryJs))
        ? 'js:' + normalizeKey(it.entryJs)
        : 'bin:' + normalizeKey(it.binPath);
      if (!byKey.has(key)) byKey.set(key, it);
    }
    const result = [...byKey.values()].sort(compareItems);
    return result;
  } finally {
    if (asarReader) asarReader.close();
  }
}
/**
 * 用全局 fetch 探测给定 URL 是否在运行 DSH Web/Desktop Host。
 * GET / 返回 200/302/303/401 等状态均视为可达，并记录是否需要登录。
 * @param {string} url
 * @param {number} [timeoutMs=3000]
 * @returns {Promise<{ url: string, reachable: boolean, httpStatus?: number, requiresAuth?: boolean, error?: string, latencyMs?: number }>}
 */
export async function probeLocalHost(url, timeoutMs = 3000) {
  const cleanUrl = normalizeUrl(url);
  const started = Date.now();
  if (!/^https?:\/\//i.test(cleanUrl)) {
    return { url: cleanUrl, reachable: false, error: '无效的 Host 地址（需以 http:// 或 https:// 开头）' };
  }
  try {
    const signal = (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function')
      ? AbortSignal.timeout(Math.max(100, Number(timeoutMs) || 3000))
      : undefined;
    const res = await fetch(cleanUrl + '/', {
      method: 'GET',
      redirect: 'manual',
      signal,
      headers: { accept: 'text/html,application/json,*/*;q=0.8' },
    });
    const status = res.status;
    try { if (res.body && typeof res.body.cancel === 'function') await res.body.cancel(); } catch { /* 忽略 */ }
    const reachableStatuses = [200, 201, 204, 301, 302, 303, 307, 308, 401, 403];
    const reachable = reachableStatuses.includes(status);
    let requiresAuth = status === 401 || status === 403;
    if (status === 302 || status === 303 || status === 301 || status === 307) {
      const loc = String(res.headers.get('location') || '');
      if (/login|auth|signin/i.test(loc)) requiresAuth = true;
    }
    const out = {
      url: cleanUrl,
      reachable,
      httpStatus: status,
      requiresAuth,
      latencyMs: Date.now() - started,
    };
    if (!reachable) out.error = 'Host 返回非预期 HTTP 状态码 ' + status;
    return out;
  } catch (err) {
    const msg = err && err.name === 'TimeoutError' ? '连接超时' : (err && err.message ? err.message : String(err));
    return { url: cleanUrl, reachable: false, error: '无法连接到 Host（' + msg + '）', latencyMs: Date.now() - started };
  }
}

/**
 * 探测本地候选 Host 地址，返回可达的 URL 列表（保持固定候选顺序，稳定可预期）。
 * @param {{ configFile?: string, timeoutMs?: number, extraUrls?: string[] }} [options]
 * @returns {Promise<string[]>}
 */
export async function discoverHostUrls(options = {}) {
  const opts = options || {};
  const candidates = [...DEFAULT_HOST_URLS];
  try {
    const cfg = readConfig(opts.configFile ? { file: opts.configFile } : {});
    if (cfg && cfg.baseUrl) candidates.push(cfg.baseUrl);
  } catch { /* 配置读取失败时仅用默认候选 */ }
  if (Array.isArray(opts.extraUrls)) candidates.push(...opts.extraUrls.filter(Boolean));

  const seen = new Set();
  const ordered = [];
  for (const c of candidates) {
    const n = normalizeUrl(c);
    if (!n || seen.has(n.toLowerCase())) continue;
    seen.add(n.toLowerCase());
    ordered.push(n);
  }
  const probes = await Promise.all(ordered.map((u) => probeLocalHost(u, opts.timeoutMs || 2500)));
  return ordered.filter((u, i) => probes[i].reachable);
}

/**
 * 渲染纯文本菜单（不使用 ANSI 颜色码，支持非 TTY 输出）。
 * @param {object} state { hostUrls, installations, selectedBaseUrl, selectedInstallId, selectedDshBin }
 * @returns {string}
 */
export function renderWizardText(state = {}) {
  const s = state || {};
  const urls = Array.isArray(s.hostUrls) ? s.hostUrls : (Array.isArray(s.urls) ? s.urls : []);
  const installs = Array.isArray(s.installations) ? s.installations : (Array.isArray(s.installs) ? s.installs : []);
  const selectedBaseUrl = s.selectedBaseUrl || (s.selected && s.selected.baseUrl) || '';
  const selectedInstallId = s.selectedInstallId || (s.selected && s.selected.installId) || '';
  const selectedDshBin = s.selectedDshBin || (s.selected && s.selected.dshBin) || '';

  const lines = [];
  lines.push('============================================================');
  lines.push('  dsh-tui-reflect 初始化向导 —— 选择 Host 地址与 dsh 安装路径');
  lines.push('============================================================');
  lines.push('');
  lines.push('【第 1 步】可选 Host 地址（本机 DeepSeek Harness Web / Desktop）：');
  if (urls.length === 0) {
    lines.push('  （暂未探测到可达的 Host，可手动输入 http://127.0.0.1:19387 等地址）');
  } else {
    urls.forEach((u, i) => {
      const isSel = selectedBaseUrl && normalizeUrl(u) === normalizeUrl(selectedBaseUrl);
      lines.push('  ' + (i + 1) + '. ' + u + (isSel ? '  [当前已选]' : ''));
    });
  }
  lines.push('');
  lines.push('【第 2 步】本机扫描到的 dsh 安装入口与版本：');
  if (installs.length === 0) {
    lines.push('  （未扫描到 dsh 安装入口，可手动输入路径）');
  } else {
    installs.forEach((it, i) => {
      const isSel = (selectedInstallId && it.id === selectedInstallId) || (selectedDshBin && it.binPath === selectedDshBin);
      const kindLabel = it.kind === 'app-shim' ? '桌面壳脚本' : (it.kind === 'host-package' ? 'Host 包' : '启动脚本');
      const hostFlag = 'worksAsHost=' + (it.worksAsHost ? 'true' : 'false');
      const cliVer = it.cliVersion ? ('CLI ' + it.cliVersion) : 'CLI 未知';
      const rtVer = it.runtimeVersion ? ('运行时 ' + it.runtimeVersion) : '运行时未知';
      lines.push('  ' + (i + 1) + '. [' + kindLabel + '] ' + it.binPath);
      lines.push('       版本: ' + cliVer + ' / ' + rtVer + ' | ' + hostFlag + (isSel ? '  [当前已选]' : ''));
      if (!it.worksAsHost && it.reason) {
        lines.push('       注意: ' + it.reason);
      }
    });
  }
  lines.push('');
  lines.push('操作说明：输入编号回车选择；也可直接粘贴完整 URL 或文件路径；输入 q 取消。');
  return lines.join('\n');
}

/** 去掉路径两端可能包裹的引号并规范化。 */
function cleanInputPath(raw) {
  return String(raw || '').trim().replace(/^['"]|['"]$/g, '').trim();
}

/** 对手动输入的路径做尽力解析（文件按 launcher 解析；目录按包目录解析）。 */
function inspectManualPath(rawPath) {
  const clean = cleanInputPath(rawPath);
  const asarReader = null /* 按需按实际 app.asar 路径惰性打开，跨用户安装目录自适应 */;
  try {
    if (isFile(clean)) {
      if (/\.m?c?js$/i.test(clean)) return buildFromJsEntry(clean, clean, { asarReader, kind: 'host-package' });
      return inspectEntryFile(clean, { asarReader });
    }
    if (isDir(clean)) {
      const directPkgJson = readJsonSafe(path.join(clean, 'package.json'));
      let actualPkg = '';
      if (directPkgJson && directPkgJson.name === '@deepseek-ai/dsh') actualPkg = clean;
      else if (isDir(path.join(clean, 'node_modules', '@deepseek-ai', 'dsh'))) actualPkg = path.join(clean, 'node_modules', '@deepseek-ai', 'dsh');
      else {
        const found = findPackageDirByName(clean, '@deepseek-ai/dsh', 4);
        if (found) actualPkg = found;
      }
      if (actualPkg) {
        const libBin = path.join(actualPkg, 'lib', 'bin.js');
        if (isFile(libBin)) return buildFromJsEntry(libBin, libBin, { asarReader, kind: 'host-package' });
      }
    }
    return makeItem({
      kind: 'launcher',
      binPath: path.resolve(clean || rawPath),
      entryJs: '',
      packageDir: '',
      cliVersion: '',
      runtimeVersion: '',
      nodePath: resolveDefaultNodePath(),
      worksAsHost: false,
      reason: (isFile(clean) || isDir(clean)) ? '未能确认该路径对应 @deepseek-ai/dsh 宿主包' : '路径不存在或无法访问，请确认后使用',
    });
  } finally {
    if (asarReader) asarReader.close();
  }
}

const EOF_TOKEN = Symbol('readline-eof');

/**
 * 基于 readline 行缓冲队列的提问器：即使 Readable.from(["1\n1\n"]) 一次性推送多行也不丢行；
 * 当输入流提前关闭（EOF/中断）时立即返回 EOF_TOKEN，绝不挂起死等 stdin。
 */
function createAsker(input, output) {
  const rl = readline.createInterface({ input, terminal: false });
  const queue = [];
  const waiters = [];
  let closed = false;
  rl.on('line', (line) => {
    if (waiters.length > 0) {
      const w = waiters.shift();
      w(line);
    } else {
      queue.push(line);
    }
  });
  rl.on('close', () => {
    closed = true;
    while (waiters.length > 0) {
      const w = waiters.shift();
      w(EOF_TOKEN);
    }
  });
  return {
    ask(promptText) {
      if (output && typeof output.write === 'function') output.write(promptText);
      if (queue.length > 0) return Promise.resolve(queue.shift());
      if (closed) return Promise.resolve(EOF_TOKEN);
      return new Promise((resolve) => waiters.push(resolve));
    },
    close() {
      try { rl.close(); } catch { /* 已关闭时忽略 */ }
    },
  };
}

function isCancelWord(text) {
  return /^\s*(q|quit|exit|cancel)\s*$/i.test(text) || /^\s*取消\s*$/.test(text);
}

/** 保存补丁并返回统一结果（含备份路径说明）。 */
function persistConfig(patch, configFile, extraMessage = '') {
  const opts = configFile ? { file: configFile } : {};
  const written = writeConfig(patch, opts);
  const backupPath = written && written.backupPath ? written.backupPath : '';
  const fileLabel = configFile || configFilePath();
  let msg = '配置已保存到 ' + fileLabel + '；当前 Host=' + written.baseUrl + (written.dshBin ? '，dshBin=' + written.dshBin : '');
  if (backupPath) msg += '。原配置已备份到 ' + backupPath;
  else msg += '。（首次写入新配置文件，无需备份）';
  if (extraMessage) msg += '。' + extraMessage;
  return { ok: true, cancelled: false, config: written, backupPath, message: msg };
}

/**
 * 运行初始化向导。
 * 交互模式：使用 readline 逐步提问 Host 地址与 dsh 安装入口（对 worksAsHost=false 二次确认）。
 * 非交互模式：nonInteractive=true、显式给了 baseUrl/dshBin/installId，或 stdin 非 TTY 且未提供 input 流时，直接合并保存，绝不死等 stdin。
 * @param {object} [options]
 * @returns {Promise<{ ok: boolean, cancelled?: boolean, config?: object, backupPath?: string, message: string }>}
 */
export async function runInitWizard(options = {}) {
  const opts = options || {};
  const configFile = opts.configFile ? String(opts.configFile) : undefined;
  const hasExplicitArgs = Boolean(
    (typeof opts.baseUrl === 'string' && opts.baseUrl.trim() !== '') ||
    (typeof opts.dshBin === 'string' && opts.dshBin.trim() !== '') ||
    (typeof opts.installId === 'string' && opts.installId.trim() !== '')
  );
  const hasProvidedInput = !!(opts.input && typeof opts.input.on === 'function');
  let isNonInteractive = false;
  if (opts.nonInteractive === true) isNonInteractive = true;
  else if (opts.nonInteractive === false) isNonInteractive = false;
  else if (hasExplicitArgs) isNonInteractive = true;
  else if (!hasProvidedInput && !process.stdin.isTTY) isNonInteractive = true;
  else if (hasProvidedInput) isNonInteractive = false;
  else isNonInteractive = true;

  const existingCfg = readConfig(configFile ? { file: configFile } : {});

  // ---------------- 非交互分支 ----------------
  if (isNonInteractive) {
    try {
      let baseUrl = normalizeUrl(opts.baseUrl || '');
      let chosenItem = null;
      const wantInstallId = typeof opts.installId === 'string' ? opts.installId.trim() : '';
      const wantDshBin = cleanInputPath(opts.dshBin || '');

      const needScan = !wantDshBin || Boolean(wantInstallId);
      let installations = Array.isArray(opts.installations) ? opts.installations : null;
      if (!installations && needScan) {
        try { installations = await scanDshInstallations(opts.scanOptions || {}); } catch { installations = []; }
      }
      installations = installations || [];

      if (wantInstallId) {
        chosenItem = installations.find((it) => it.id === wantInstallId) || null;
        if (!chosenItem) {
          return { ok: false, cancelled: false, message: '未找到 installId 对应的安装项：' + wantInstallId + '，配置未修改' };
        }
      } else if (wantDshBin) {
        chosenItem = installations.find((it) => normalizeKey(it.binPath) === normalizeKey(wantDshBin)) || null;
        if (!chosenItem) chosenItem = inspectManualPath(wantDshBin);
      } else {
        // 缺参数时用扫描到的第一个 worksAsHost=true 作为默认
        chosenItem = installations.find((it) => it.worksAsHost) || null;
      }

      if (!baseUrl) {
        let reachable = [];
        try {
          reachable = Array.isArray(opts.hostUrls) ? opts.hostUrls : await discoverHostUrls({ configFile, timeoutMs: opts.probeTimeoutMs || 2000 });
        } catch { reachable = []; }
        baseUrl = reachable.length > 0 ? normalizeUrl(reachable[0]) : normalizeUrl(existingCfg.baseUrl || DEFAULT_CONFIG.baseUrl);
      }

      const patch = {
        baseUrl,
        dshBin: chosenItem ? (wantDshBin || chosenItem.binPath) : '',
        packageDir: chosenItem ? chosenItem.packageDir : (opts.packageDir || existingCfg.packageDir || ''),
        runtimeVersion: chosenItem ? chosenItem.runtimeVersion : (opts.runtimeVersion || existingCfg.runtimeVersion || ''),
        cliVersion: chosenItem ? chosenItem.cliVersion : (opts.cliVersion || existingCfg.cliVersion || ''),
        credHome: opts.credHome !== undefined ? String(opts.credHome) : (existingCfg.credHome || ''),
        timeoutMs: Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : (existingCfg.timeoutMs || DEFAULT_CONFIG.timeoutMs),
      };
      let extra = '（非交互模式）';
      if (chosenItem && !chosenItem.worksAsHost) {
        extra += ' 警告：所选入口 worksAsHost=false（' + chosenItem.reason + '），可能无法直接作为本地 Host 启动。';
      }
      return persistConfig(patch, configFile, extra);
    } catch (err) {
      return { ok: false, cancelled: false, message: '非交互保存配置失败：' + (err && err.message ? err.message : String(err)) };
    }
  }

  // ---------------- 交互分支 ----------------
  const input = opts.input || process.stdin;
  const output = opts.output || process.stdout;
  const writeOut = (s) => { try { if (output && typeof output.write === 'function') output.write(s); } catch { /* 输出失败忽略 */ } };
  writeOut('正在扫描本机 dsh 安装入口并探测本地 Host，请稍候...\n');

  let installations = Array.isArray(opts.installations) ? opts.installations : [];
  let reachableUrls = Array.isArray(opts.hostUrls) ? opts.hostUrls : null;
  try {
    const tasks = [];
    if (!Array.isArray(opts.installations)) tasks.push(scanDshInstallations(opts.scanOptions || {}).then((r) => { installations = r; }).catch(() => { installations = []; }));
    if (!reachableUrls) tasks.push(discoverHostUrls({ configFile, timeoutMs: opts.probeTimeoutMs || 2000 }).then((r) => { reachableUrls = r; }).catch(() => { reachableUrls = []; }));
    await Promise.all(tasks);
  } catch { /* 忽略扫描异常，下面用手动输入兜底 */ }

  const hostCandidates = [];
  const pushUrl = (u) => {
    const n = normalizeUrl(u);
    if (n && !hostCandidates.some((x) => x.toLowerCase() === n.toLowerCase())) hostCandidates.push(n);
  };
  (reachableUrls || []).forEach(pushUrl);
  pushUrl(opts.baseUrl || existingCfg.baseUrl || DEFAULT_CONFIG.baseUrl);
  DEFAULT_HOST_URLS.forEach(pushUrl);

  // 默认安装序号：优先第一个 worksAsHost=true 的项
  const defaultInstallIndex = (() => {
    const idx = installations.findIndex((it) => it.worksAsHost);
    return idx >= 0 ? idx : 0;
  })();

  writeOut('\n' + renderWizardText({
    hostUrls: hostCandidates,
    installations,
    selectedBaseUrl: opts.baseUrl || existingCfg.baseUrl,
    selectedInstallId: opts.installId || '',
  }) + '\n');

  const asker = createAsker(input, output);
  try {
    // 第 1 步：选/输入 Host 地址
    let baseUrl = '';
    for (let attempt = 0; attempt < 5; attempt += 1) {
      writeOut('【第 1 步】请选择 Host 地址编号（默认 1，或直接输入 http:// 地址，q 取消）：\n');
      hostCandidates.forEach((u, i) => writeOut('  ' + (i + 1) + '. ' + u + (i === 0 ? '（推荐）' : '') + '\n'));
      const ans = await asker.ask('Host 选择 > ');
      if (ans === EOF_TOKEN || isCancelWord(ans)) {
        writeOut('\n已取消初始化（用户取消或输入流结束），配置文件未做任何修改。\n');
        return { ok: false, cancelled: true, message: '已取消初始化，配置文件未做任何修改' };
      }
      const trimmed = String(ans).trim();
      if (trimmed === '') {
        baseUrl = hostCandidates[0];
        break;
      }
      if (/^\d+$/.test(trimmed)) {
        const idx = Number(trimmed) - 1;
        if (idx >= 0 && idx < hostCandidates.length) {
          baseUrl = hostCandidates[idx];
          break;
        }
        writeOut('编号超出范围，请重新输入。\n');
        continue;
      }
      if (/^https?:\/\//i.test(trimmed)) {
        baseUrl = normalizeUrl(trimmed);
        break;
      }
      writeOut('无法识别的输入，请输入数字编号或 http(s):// 开头的地址，或输入 q 取消。\n');
    }
    if (!baseUrl) {
      writeOut('多次输入无效，已取消初始化，配置文件未修改。\n');
      return { ok: false, cancelled: true, message: '多次输入无效，已取消初始化，配置文件未修改' };
    }

    // 第 2 步：选/输入 dsh 安装路径与版本（worksAsHost=false 二次确认）
    let selectedItem = null;
    for (let outer = 0; outer < 5; outer += 1) {
      writeOut('\n【第 2 步】请选择 dsh 安装路径与版本号（默认 ' + (defaultInstallIndex + 1) + '，或直接输入路径，q 取消）：\n');
      if (installations.length === 0) writeOut('  （未扫描到候选项，请直接输入 dsh.cmd / lib/bin.js 或安装目录的完整路径）\n');
      installations.forEach((it, i) => {
        const flag = 'worksAsHost=' + (it.worksAsHost ? 'true' : 'false');
        writeOut('  ' + (i + 1) + '. ' + it.binPath + '（CLI ' + (it.cliVersion || '未知') + ' / 运行时 ' + (it.runtimeVersion || '未知') + '，' + flag + '）' + (i === defaultInstallIndex ? '【默认】' : '') + '\n');
        if (!it.worksAsHost && it.reason) writeOut('     风险说明：' + it.reason + '\n');
      });

      const ans = await asker.ask('安装选择 > ');
      if (ans === EOF_TOKEN || isCancelWord(ans)) {
        writeOut('\n已取消初始化（用户取消或输入流结束），配置文件未做任何修改。\n');
        return { ok: false, cancelled: true, message: '已取消初始化，配置文件未做任何修改' };
      }
      const trimmed = String(ans).trim();
      let candidate = null;
      if (trimmed === '') {
        candidate = installations[defaultInstallIndex] || null;
        if (!candidate) { writeOut('当前无默认候选项，请输入完整路径。\n'); continue; }
      } else if (/^\d+$/.test(trimmed)) {
        const idx = Number(trimmed) - 1;
        if (idx < 0 || idx >= installations.length) {
          writeOut('编号超出范围，请重新输入。\n');
          continue;
        }
        candidate = installations[idx];
      } else {
        candidate = inspectManualPath(trimmed);
      }

      if (!candidate) continue;
      if (!candidate.worksAsHost) {
        writeOut('\n⚠ 风险警告：您选择的入口 worksAsHost=false。\n');
        writeOut('   原因：' + (candidate.reason || '该脚本不能确认为本地 @deepseek-ai/dsh 宿主包') + '\n');
        writeOut('   后果：用它作为 Host 包启动可能导致 reflect 后端无法建立本地 Host 会话。\n');
        if (opts.assumeYes === true) {
          writeOut('   （assumeYes=true，已自动确认接受此风险）\n');
        } else {
          const confirmAns = await asker.ask('   确定仍要使用该入口吗？输入 y 确认，其他任意键返回重选（q 取消） [y/N] > ');
          if (confirmAns === EOF_TOKEN || isCancelWord(confirmAns)) {
            writeOut('\n已取消初始化，配置文件未做任何修改。\n');
            return { ok: false, cancelled: true, message: '已取消初始化，配置文件未做任何修改' };
          }
          if (!/^\s*(y|yes)\s*$/i.test(String(confirmAns))) {
            writeOut('   已取消使用该风险入口，请重新选择。\n');
            continue;
          }
        }
      }
      selectedItem = candidate;
      break;
    }

    if (!selectedItem) {
      writeOut('\n未能确认有效的安装入口，已取消初始化，配置文件未修改。\n');
      return { ok: false, cancelled: true, message: '未能确认有效的安装入口，已取消初始化，配置文件未修改' };
    }

    const patch = {
      baseUrl,
      dshBin: selectedItem.binPath,
      packageDir: selectedItem.packageDir || '',
      runtimeVersion: selectedItem.runtimeVersion || '',
      cliVersion: selectedItem.cliVersion || '',
      credHome: opts.credHome !== undefined ? String(opts.credHome) : (existingCfg.credHome || ''),
      timeoutMs: Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : (existingCfg.timeoutMs || DEFAULT_CONFIG.timeoutMs),
    };
    writeOut('\n正在保存配置（覆盖前自动备份并原子写入）...\n');
    const result = persistConfig(patch, configFile, selectedItem.worksAsHost ? '' : '注意：当前所选入口 worksAsHost=false，请留意启动风险');
    writeOut(result.message + '\n');
    return result;
  } finally {
    asker.close();
  }
}

/**
 * 一行人类可读的当前生效配置摘要（供 TUI 内 /reflect 或启动提示使用）。
 * @param {Record<string, unknown>} [cfg] 未传时读取当前生效配置
 * @returns {string}
 */
export function formatStatusLine(cfg) {
  const c = (cfg && typeof cfg === 'object') ? cfg : readConfig();
  const baseUrl = c.baseUrl || DEFAULT_CONFIG.baseUrl;
  const dshBin = c.dshBin ? String(c.dshBin) : '（未指定，使用默认 dsh）';
  const cliVer = c.cliVersion ? String(c.cliVersion) : '未知';
  const rtVer = c.runtimeVersion ? String(c.runtimeVersion) : '未知';
  const cred = c.credHome ? String(c.credHome) : '默认凭据目录';
  const timeout = Number(c.timeoutMs) > 0 ? Number(c.timeoutMs) : DEFAULT_CONFIG.timeoutMs;
  return 'reflect Host=' + baseUrl + ' | dsh=' + dshBin + ' | CLI=' + cliVer + ' / 运行时=' + rtVer + ' | 凭据=' + cred + ' | 超时=' + timeout + 'ms';
}
