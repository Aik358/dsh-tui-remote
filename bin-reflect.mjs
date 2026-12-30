#!/usr/bin/env node
// Scoped launcher for `reflect-dsh-tui`:
// - Global PATH and official `dsh` stay untouched.
// - Only inside this child process we prepend a discovered Host-capable `dsh` directory so official dsh-tui's
//   local host precheck finds a real @deepseek-ai/dsh package.
// - Preloads ./src/stdin-guard.mjs (resolved relative to this file) into child node processes for SSH/IME resilience.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { resolveActiveConfig } from './src/config.js';

const cfg = resolveActiveConfig();
const env = { ...process.env };
const homeDir = (() => { try { return os.homedir(); } catch { return env.USERPROFILE || env.HOME || ''; } })();
const dshHome = env.DSH_HOME || (homeDir ? path.join(homeDir, '.dsh') : '');
const pathSep = process.platform === 'win32' ? ';' : ':';

function isHostBinDir(dir) {
  if (!dir || typeof dir !== 'string') return false;
  try {
    const pkgFile = path.join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
    if (!fs.existsSync(pkgFile)) return false;
    const j = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
    return Boolean(j && j.name === '@deepseek-ai/dsh');
  } catch { return false; }
}

function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }

// Collect candidate directories that may contain a host-capable dsh installation.
const curPath = env.PATH || env.Path || '';
const pathDirs = curPath.split(pathSep).map(s => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
const candidates = [];
const seenCand = new Set();
function addCandidate(dir) {
  if (!dir) return;
  const abs = path.resolve(dir);
  const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
  if (seenCand.has(key)) return;
  seenCand.add(key);
  candidates.push(abs);
}
if (cfg.dshBin) {
  const d = path.dirname(path.resolve(cfg.dshBin));
  addCandidate(d);
  if (path.basename(d).toLowerCase() === '.bin') addCandidate(path.dirname(d));
}
if (cfg.packageDir) {
  addCandidate(cfg.packageDir);
  addCandidate(path.join(cfg.packageDir, 'node_modules', '.bin'));
  if (path.basename(path.resolve(cfg.packageDir)).toLowerCase() === 'dsh') {
    addCandidate(path.resolve(cfg.packageDir, '..', '..', '..'));
  }
}
if (env.DSH_TUI_REFLECT_DSH_BIN) addCandidate(path.dirname(path.resolve(env.DSH_TUI_REFLECT_DSH_BIN)));
for (const d of pathDirs) {
  addCandidate(d);
  if (path.basename(d).toLowerCase() === '.bin') addCandidate(path.dirname(d));
}
if (homeDir) {
  addCandidate(path.join(dshHome, 'npm'));
  if (process.platform === 'win32') addCandidate(path.join(env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'), 'npm'));
  else { addCandidate('/usr/local/lib'); addCandidate(path.join(homeDir, '.npm-global', 'lib')); }
}
// Resolve via require from local/global node_modules locations
try {
  const require = createRequire(import.meta.url);
  const reqPkg = createRequire(path.join(homeDir || '.', 'package.json'));
  for (const req of [require, reqPkg]) {
    try {
      const pj = req.resolve('@deepseek-ai/dsh/package.json');
      addCandidate(path.dirname(path.dirname(path.dirname(path.dirname(pj))))); // package dir root
      addCandidate(path.resolve(pj, '..', '..', '..'));
    } catch {}
  }
} catch {}

// Find a dir that contains node_modules/@deepseek-ai/dsh (search dir itself, its parent if .bin, and dir/node_modules)
function resolveHostPackageRoot(dir) {
  if (isHostBinDir(dir)) return dir;
  // check dir/node_modules/.bin
  const binSub = path.join(dir, 'node_modules', '.bin');
  if (isHostBinDir(binSub)) return binSub;
  return null;
}
let hostDir = candidates.find(isHostBinDir) || null;
if (!hostDir) {
  // Walk up from candidate dirs (handles choosing a subdirectory)
  for (const c of candidates) {
    if (isHostBinDir(c)) { hostDir = c; break; }
    if (path.basename(c).toLowerCase() === 'node_modules') {
      const parent = path.dirname(c);
      if (isHostBinDir(parent)) { hostDir = parent; break; }
    }
  }
}

// Scoped child PATH: put hostDir first only if found; otherwise keep original PATH unchanged.
let childPath = curPath;
if (hostDir) {
  const hostKey = hostDir.replace(/[\\/]+$/, '').toLowerCase();
  const cleanPath = pathDirs.filter(seg => seg.replace(/[\\/]+$/, '').toLowerCase() !== hostKey).join(pathSep);
  childPath = cleanPath ? hostDir + pathSep + cleanPath : hostDir;
}

const guardUrl = new URL('./src/stdin-guard.mjs', import.meta.url).href;
const prevNodeOptions = String(env.NODE_OPTIONS || '');
const nodeOptions = (prevNodeOptions.includes('stdin-guard') ? prevNodeOptions : (prevNodeOptions ? prevNodeOptions + ' ' : '') + '--import=' + guardUrl).trim();

const childEnv = {
  ...env,
  PATH: childPath,
  DSH_TUI_BACKEND: 'reflect',
  // Avoid ConPTY win32-input-mode & kitty/modifyOtherKeys rewriting arrows into multi-record frames over remote SSH hops
  DSH_TUI_DISABLE_WIN32_INPUT_MODE: '1',
  DSH_TUI_DISABLE_EXTENDED_KEYS: '1',
  NODE_OPTIONS: nodeOptions,
};
if (dshHome && !childEnv.DSH_HOME) childEnv.DSH_HOME = dshHome;

// Locate official dsh-tui bin script dynamically across standard locations
const tuiRel = path.join('node_modules', '@deepseek-harness-tui', 'dsh-tui', 'bin', 'dsh-tui.js');
const tuiCandidates = [];
if (dshHome) {
  tuiCandidates.push(path.join(dshHome, 'profiles', 'dsh-tui', tuiRel));
  tuiCandidates.push(path.join(dshHome, 'profiles', 'tui', tuiRel));
}
if (cfg.dshTuiBin) tuiCandidates.push(path.resolve(cfg.dshTuiBin));
for (const dir of pathDirs) {
  tuiCandidates.push(path.join(dir, tuiRel));
  if (path.basename(dir).toLowerCase() === '.bin') {
    tuiCandidates.push(path.join(path.dirname(dir), '@deepseek-harness-tui', 'dsh-tui', 'bin', 'dsh-tui.js'));
  }
}
if (hostDir) {
  tuiCandidates.push(path.join(hostDir, tuiRel));
  tuiCandidates.push(path.join(hostDir, 'node_modules', '@deepseek-harness-tui', 'dsh-tui', 'bin', 'dsh-tui.js'));
}
// Also try resolving @deepseek-harness-tui/dsh-tui package via Node resolution from global/home paths
try {
  const reqHome = createRequire(path.join(dshHome || homeDir || '', 'profiles', 'dsh-tui', 'package.json'));
  const pj = reqHome.resolve('@deepseek-harness-tui/dsh-tui/package.json');
  tuiCandidates.unshift(path.join(path.dirname(pj), 'bin', 'dsh-tui.js'));
} catch {}

const binToRun = tuiCandidates.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;

const args = process.argv.slice(2);
if (args[0] === 'reflect' || args[0] === 'reflect-dsh-tui') args.shift();

if (binToRun) {
  const hasBackendFlag = args.some((a) => a === '--backend' || a.startsWith('--backend='));
  const finalArgs = hasBackendFlag ? [binToRun, ...args] : [binToRun, '--backend', 'reflect', ...args];
  const r = spawnSync(process.execPath, finalArgs, { stdio: 'inherit', env: childEnv });
  process.exit(r.status === null ? 1 : r.status);
}
console.error('reflect-dsh-tui: official dsh-tui (bin/dsh-tui.js) not found under ~/.dsh/profiles/dsh-tui or PATH node_modules.\nInstall @deepseek-harness-tui/dsh-tui first, or run `reflect-init` to configure.');
process.exit(1);
