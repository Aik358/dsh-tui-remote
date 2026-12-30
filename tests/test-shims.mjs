import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { installShims } from '../src/shims.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reflect-shim-test-'));
try {
  const pkgRoot = path.join(tmp, 'fake pkg with spaces');
  fs.mkdirSync(pkgRoot, { recursive: true });
  fs.writeFileSync(path.join(pkgRoot, 'bin-reflect.mjs'), 'import fs from "node:fs"; fs.writeFileSync(process.env.SHIM_OUT, JSON.stringify(process.argv.slice(2)));');
  fs.writeFileSync(path.join(pkgRoot, 'init-page.mjs'), 'import fs from "node:fs"; fs.writeFileSync(process.env.SHIM_OUT, JSON.stringify(["init", ...process.argv.slice(2)]));');
  const targetDir = path.join(tmp, 'bin dir');
  const r = installShims({ pkgRoot, targetDir, dirs: [targetDir] });
  if (!r.ok || r.files.length === 0) throw new Error('installShims failed: ' + r.message);
  const cmdFile = r.files.find(f => f.endsWith('.cmd')) || r.files[0];
  const outFile = path.join(tmp, 'shim-out.json');
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const cmdExe = path.join(sysRoot, 'System32', 'cmd.exe');
  const env = { SystemRoot: sysRoot, ComSpec: cmdExe, PATH: process.env.PATH || '', SHIM_OUT: outFile };
  // Windows cmd.exe rule: when a .cmd path is quoted and contains spaces, wrap the whole /c command in outer quotes.
  const qCmd = '"' + cmdFile + '" "hello world" --flag';
  const run = process.platform === 'win32'
    ? spawnSync(cmdExe, ['/d', '/s', '/c', '"' + qCmd + '"'], { env, encoding: 'utf8', windowsVerbatimArguments: true })
    : spawnSync(cmdFile, ['hello world', '--flag'], { env, encoding: 'utf8' });
  if (run.status !== 0) throw new Error('shim execution failed: ' + run.stderr);
  const got = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  if (JSON.stringify(got) !== JSON.stringify(['hello world', '--flag'])) throw new Error('unexpected args: ' + JSON.stringify(got));
  const body = fs.readFileSync(cmdFile, 'utf8');
  if (!body.includes(pkgRoot)) throw new Error('shim does not point to package root');
  console.log('[PASS] shims install & execute with space-containing paths and arguments (1 PASS, 0 FAIL)');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
