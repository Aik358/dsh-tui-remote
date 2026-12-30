#!/usr/bin/env node
// Interactive terminal initialization page for the reflect backend.
// Lists reachable Host addresses and all dsh/dsh-tui installation paths + versions on this machine.
// Usage: reflect-init   (or: node init-page.mjs [--non-interactive])
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanDshInstallations, probeLocalHost, discoverHostUrls, runInitWizard } from './src/init-wizard.js';
import { resolveActiveConfig, writeConfig, configFilePath } from './src/config.js';
import { installShims } from './src/shims.js';

const argv = process.argv.slice(2);
const nonInteractiveFlag = argv.includes('--non-interactive');

const COLORS = { reset: '\u001b[0m', cyan: '\u001b[36m', green: '\u001b[32m', yellow: '\u001b[33m', dim: '\u001b[2m', bold: '\u001b[1m', invert: '\u001b[7m', red: '\u001b[31m' };
const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const c = (k, s) => (useColor ? (COLORS[k] || '') + s + COLORS.reset : s);

async function main() {
  const cur = resolveActiveConfig();
  let kernelPref = '(未设置，默认 dsh)';
  try { const k = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.dsh-tui', 'kernel.json'), 'utf8')); if (k.backend) kernelPref = String(k.backend); } catch {}
  process.stdout.write(c('cyan', '\n  reflect · 后端映射与初始化选择页面\n') + c('dim', '  独立命令 reflect-init 打开 · 不修改全局 PATH，也不改动官方 kernel.json\n\n'));
  process.stdout.write('  ' + c('bold', '当前映射状态') + '\n');
  process.stdout.write('    · TUI 默认内核 (kernel.json) : ' + kernelPref + '  ' + c('dim', '(在 TUI 里可用 /kernel 或 /backend 切换映射后端)') + '\n');
  process.stdout.write('    · 用 reflect 启动时映射后端   : reflect (Remote DSH Host) → 连接 ' + c('green', cur.baseUrl) + '\n');
  process.stdout.write('    · 当前配置的 dsh 安装路径     : ' + (cur.dshBin || '(未指定，默认自动查找)') + '\n');
  process.stdout.write('    · 配置文件位置               : ' + configFilePath() + '\n\n');
  process.stdout.write('  正在扫描本机 Host 地址与 dsh 安装路径…\n');
  const [hostUrls, installs] = await Promise.all([discoverHostUrls(), scanDshInstallations()]);

  // Candidate Host URLs: discovered + current config + manual
  const hostCandidates = [...new Set([cur.baseUrl, ...hostUrls, 'http://127.0.0.1:19387'])].filter(Boolean);

  const shimFlag = argv.includes('--install-shims');
  const dirIdx = argv.indexOf('--dir');
  const targetDirArg = dirIdx !== -1 ? argv[dirIdx + 1] : undefined;
  if (shimFlag) {
    const r = installShims({ targetDir: targetDirArg });
    process.stdout.write('\n  ' + (r.ok ? c('green', r.message) : c('red', r.message)) + '\n');
    if (r.ok) {
      for (const f of r.files) process.stdout.write('    ' + f + '\n');
      process.stdout.write('  ' + c('dim', '如果该目录尚未在 PATH 中，请把此目录加入用户 PATH 后重开终端；也可以直接用 node 运行包内入口。') + '\n\n');
    }
    process.exit(r.ok ? 0 : 1);
  }
  if (nonInteractiveFlag || !process.stdin.isTTY) {
    process.stdout.write('  探测到的 Host：\n' + hostCandidates.map((h, i) => `    [${i + 1}] ${h}${h === cur.baseUrl ? ' (当前)' : ''}`).join('\n') + '\n');
    process.stdout.write('  扫描到的安装入口：\n' + installs.map((it, i) => `    [${i + 1}] ${it.worksAsHost ? 'Host包' : '启动器'} v${it.cliVersion || '?'}  ${it.binPath}`).join('\n') + '\n');
    const r = await runInitWizard({ nonInteractive: true });
    process.stdout.write('\n  已保存默认配置：\n  ' + r.message + '\n');
    process.exit(r.ok ? 0 : 1);
  }

  // Interactive raw-mode menu: two stages (Host address, then installation path/version)
  function pickOne({ title, hint, items, currentIndex = 0 }) {
    return new Promise((resolve) => {
      let sel = Math.max(0, currentIndex);
      let filterDigits = '';
      const render = (first) => {
        const up = first ? '' : '\u001b[' + (items.length + 5) + 'A';
        let out = up + '\u001b[0J';
        out += '  ' + c('bold', title) + '\n';
        out += '  ' + c('dim', hint) + '\n\n';
        items.forEach((it, i) => {
          const prefix = i === sel ? c('invert', ' ▶ ' + String(i + 1).padStart(2) + ' ') : '   ' + String(i + 1).padStart(2) + ' ';
          out += '  ' + prefix + '  ' + (i === sel ? c('cyan', it.label) : it.label) + '\n';
          if (it.sub) out += '          ' + c('dim', it.sub) + '\n';
        });
        out += '\n';
        process.stdout.write(out);
      };
      readlineCleanup();
      process.stdin.setRawMode(true);
      process.stdin.resume();
      const onData = (buf) => {
        const s = buf.toString('utf8');
        if (s === '\u0003' || s === 'q' || s === 'Q') { cleanup(); resolve(null); return; }
        if (s === '\u001b[A' || s === 'k') { sel = (sel - 1 + items.length) % items.length; render(false); return; }
        if (s === '\u001b[B' || s === 'j') { sel = (sel + 1) % items.length; render(false); return; }
        if (s === '\r' || s === '\n') { cleanup(); resolve(items[sel].value); return; }
        if (/^[0-9]$/.test(s)) {
          filterDigits = (filterDigits + s).slice(-2);
          const n = Number(filterDigits);
          if (n >= 1 && n <= items.length) { sel = n - 1; render(false); }
          return;
        }
      };
      function cleanup() { process.stdin.off('data', onData); if (process.stdin.isTTY) process.stdin.setRawMode(false); }
      function readlineCleanup() { /* noop */ }
      process.stdin.on('data', onData);
      render(true);
    });
  }

  let chosenHost = cur.baseUrl;
  while (true) {
    const items = hostCandidates.map((u) => ({ label: u + (u === cur.baseUrl ? '（当前）' : ''), sub: '远端 DSH Host 的 HTTP 地址（Web 或 Desktop 暴露端口）', value: u }));
    items.push({ label: '手动输入 Host 地址…', sub: '例如 http://100.x.x.x:3080（Tailscale 内网）', value: '__manual__' });
    const picked = await pickOne({ title: '第 1 步：选择要连接的 Host 地址', hint: '↑/↓ 方向键选择 · 数字直接跳选 · Enter 确认 · q 取消', items, currentIndex: Math.max(0, hostCandidates.indexOf(cur.baseUrl)) });
    if (!picked) return cancel();
    if (picked === '__manual__') {
      process.stdout.write('\n  请输入完整 Host 地址（回车确认）：');
      const typed = await readLineOnce();
      const norm = String(typed || '').trim().replace(/\/+$/, '');
      if (/^https?:\/\//i.test(norm)) { chosenHost = norm; break; }
      process.stdout.write(c('red', '  地址格式无效（需以 http:// 或 https:// 开头），请重新选择。\n'));
    } else { chosenHost = picked; break; }
  }

  const installItems = installs.map((it) => ({
    label: `${it.worksAsHost ? '✔' : '•'} ${it.cliVersion ? ('v' + it.cliVersion) : (it.runtimeVersion ? ('宿主 ' + it.runtimeVersion) : '未知版本')}  ${it.binPath}` + (it.binPath === cur.dshBin ? '（当前）' : ''),
    sub: (it.worksAsHost ? '可用作本地 dsh Host 包' : '提示：仅启动器/壳脚本，不能直接当 Host 包') + (it.runtimeVersion && it.runtimeVersion !== it.cliVersion ? ` · runtime ${it.runtimeVersion}` : ''),
    value: it,
  }));
  installItems.push({ label: '保持默认（自动选版本最高的可用 Host 包）', sub: '仅更新 Host 地址，不指定特定 dshBin', value: null });
  const chosenInstall = await pickOne({ title: '第 2 步：选择 dsh 安装路径与版本', hint: '↑/↓ 方向键选择 · 数字直接跳选 · Enter 确认 · q 取消', items: installItems, currentIndex: 0 });
  if (chosenInstall === undefined) return cancel(); // null is allowed (keep default)

  const r = await runInitWizard({ nonInteractive: true, baseUrl: chosenHost, installId: chosenInstall ? chosenInstall.id : undefined, dshBin: chosenInstall ? chosenInstall.binPath : undefined });
  process.stdout.write('\n' + c('green', '  ✔ 初始化配置已保存\n'));
  process.stdout.write('  ' + r.message + '\n\n');
  if (chosenInstall && !chosenInstall.worksAsHost) {
    process.stdout.write(c('yellow', '  提示：你选的条目是启动器/壳脚本（worksAsHost=false），远端 Host 的实际能力仍由第 1 步选择的 Host 地址决定。\n\n'));
  }
  const sh = installShims();
  if (sh.ok) process.stdout.write('  ' + c('dim', '启动包装命令已自动适配本机路径：' + sh.targetDir) + '\n');
  process.stdout.write('  启动此映射后端（TUI 映射到 reflect）请运行独立命令：\n    ' + c('bold', 'reflect-dsh-tui') + c('dim', '   （独立入口，不影响 dsh / dsh-tui 默认映射）') + '\n\n');
  process.exit(0);
  
  function readLineOnce() {
    return new Promise((resolve) => {
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
      let buf = '';
      const onData = (b) => {
        const s = b.toString('utf8');
        if (s.includes('\r') || s.includes('\n')) { process.stdin.off('data', onData); process.stdout.write('\n'); resolve(buf); }
        else { buf += s; process.stdout.write(s); }
      };
      process.stdin.on('data', onData);
    });
  }
  function cancel() {
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdout.write('\n  已取消，原配置保持不变。\n\n');
    process.exit(0);
  }
}

main().catch((e) => { try { if (process.stdin.isTTY) process.stdin.setRawMode(false); } catch {} process.stderr.write('reflect-init failed: ' + (e && e.stack || e) + '\n'); process.exit(1); });
