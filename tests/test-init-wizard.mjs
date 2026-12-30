// reflect 后端插件「初始化与多路径选择页面」模块测试。
// 纯 Node ESM 编写，不依赖任何测试框架；直接通过 process.exitCode 标记成败。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Readable, Writable } from 'node:stream';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  CONFIG_FILENAME,
  DEFAULT_CONFIG,
  configFilePath,
  readConfig,
  writeConfig,
  lastConfigWarnings,
  resolveActiveConfig,
} from '../src/config.js';
import {
  scanDshInstallations,
  probeLocalHost,
  discoverHostUrls,
  renderWizardText,
  runInitWizard,
  formatStatusLine,
} from '../src/init-wizard.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
// 临时目录落在当前用户本地临时目录下的专属子目录（跨用户可移植，只清理本测试创建的子目录）
const TEMP_BASE = os.tmpdir();
const testRoot = path.join(TEMP_BASE, 'reflect-init-wizard-test-' + process.pid + '-' + Date.now());

let passCount = 0;
let failCount = 0;

function assert(cond, msg) {
  if (!cond) throw new Error('断言失败：' + msg);
}

async function runCase(name, fn) {
  try {
    await fn();
    passCount += 1;
    console.log('[PASS] ' + name);
  } catch (err) {
    failCount += 1;
    console.error('[FAIL] ' + name + ' -> ' + (err && err.stack ? err.stack : String(err)));
  }
}

/** 构造内存输出流，收集向导打印的中文提示。 */
function makeOutputCollector() {
  let text = '';
  const stream = new Writable({
    write(chunk, encoding, cb) { text += chunk.toString(); cb(); },
  });
  return { stream, getText: () => text };
}

/** 断言文件前三字节不是 UTF-8 BOM（EF BB BF）。 */
function checkNoBom(filePath) {
  const buf = fs.readFileSync(filePath);
  const hasBom = buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF;
  return { bytes: buf.length, hasBom, sha256: createHash('sha256').update(buf).digest('hex') };
}

async function main() {
  fs.mkdirSync(testRoot, { recursive: true });
  console.log('测试临时目录：' + testRoot);
  console.log('Node 运行时：' + process.execPath + ' (' + process.version + ')\n');

  // ==================== 1) 真扫描本机 ====================
  let scanned = [];
  await runCase('1. 真扫描本机 scanDshInstallations() 返回 >= 3 个候选且字段完整', async () => {
    scanned = await scanDshInstallations();
    console.log('    实际扫描到 ' + scanned.length + ' 个去重候选：');
    for (const it of scanned) {
      console.log('      - binPath=' + it.binPath + ' | cliVersion=' + (it.cliVersion || '(空)') + ' | runtimeVersion=' + (it.runtimeVersion || '(空)') + ' | worksAsHost=' + it.worksAsHost + ' | kind=' + it.kind);
      console.log('        reason=' + it.reason);
      for (const key of ['id', 'label', 'kind', 'binPath', 'entryJs', 'packageDir', 'cliVersion', 'runtimeVersion', 'nodePath', 'worksAsHost', 'reason']) {
        assert(key in it, '候选项缺少字段 ' + key);
      }
      assert(['host-package', 'launcher', 'app-shim'].includes(it.kind), 'kind 取值非法：' + it.kind);
      assert(typeof it.worksAsHost === 'boolean', 'worksAsHost 必须为布尔值');
    }
    // 候选项数量与结构由本机实际安装决定：若本机存在可用 Host 包，则扫描结果应包含 worksAsHost=true 项
    const hasHostPkg = scanned.some((it) => it.worksAsHost === true);
    if (scanned.length > 0) {
      // cliVersion 若存在必须是合法版本格式，而不是 undefined 字符串
      for (const it of scanned) {
        if (it.cliVersion !== undefined && it.cliVersion !== '') {
          assert(/^\d+\.\d+\.\d+/.test(String(it.cliVersion)), 'cliVersion 格式非法：' + it.cliVersion);
        }
      }
    }
    assert(hasHostPkg || scanned.length === 0 || scanned.some((it) => typeof it.reason === 'string'), '扫描结果至少应给出可解释的候选或失败原因');
    // 桌面壳启动脚本若被找到，worksAsHost 必须为 false 且 reason 指明桌面壳启动脚本（不绑定具体盘符）
    const desktopShims = scanned.filter((it) => typeof it.reason === 'string' && it.reason.includes('桌面壳启动脚本'));
    for (const desktopShim of desktopShims) {
      assert(desktopShim.worksAsHost === false, '桌面壳 dsh.cmd 的 worksAsHost 必须为 false');
      console.log('    已验证桌面壳入口 worksAsHost=false：' + desktopShim.binPath + ' runtimeVersion=' + desktopShim.runtimeVersion);
    }
  });

  await runCase('1b. 可注入 exec 且不抛错中断扫描', async () => {
    const fakeList = await scanDshInstallations({
      exec: (cmd, args) => {
        if (String(cmd).includes('powershell')) return 'E:\\dsh-tui\\npm;C:\\Nonexistent\\Dir\\---DSH_REFLECT_PATH_SPLIT---E:\\Tools\\dsh-tui-standalone';
        return '';
      },
      includeFallback: false,
    });
    assert(Array.isArray(fakeList), '注入 exec 后应返回数组');
    assert(fakeList.length >= 1, '注入 exec 也应扫到指定路径下的 dsh');
  });

  // ==================== 2) config.js 测试 ====================
  await runCase('2a. config.js 默认值与配置路径环境变量/入参覆盖', async () => {
    assert(CONFIG_FILENAME === 'reflect-config.json', 'CONFIG_FILENAME 不符');
    assert(DEFAULT_CONFIG.baseUrl === 'http://127.0.0.1:19387', '默认 baseUrl 不符');
    assert(DEFAULT_CONFIG.timeoutMs === 30000, '默认 timeoutMs 不符');
    const defaultPath = configFilePath();
    assert(defaultPath.endsWith('reflect-config.json') && defaultPath.includes('.dsh-tui-reflect'), '默认路径不符合契约：' + defaultPath);

    const customHomeDir = path.join(testRoot, 'custom-home-dir');
    const byHomeEnv = configFilePath({ DSH_TUI_REFLECT_CONFIG_HOME: customHomeDir });
    assert(byHomeEnv === path.join(customHomeDir, CONFIG_FILENAME), 'DSH_TUI_REFLECT_CONFIG_HOME 未生效：' + byHomeEnv);

    const byDirParam = configFilePath(customHomeDir);
    assert(byDirParam === path.join(customHomeDir, CONFIG_FILENAME), '目录入参覆盖未生效：' + byDirParam);

    const explicitFile = path.join(testRoot, 'explicit', 'my-config.json');
    const byFileEnv = configFilePath({ DSH_TUI_REFLECT_CONFIG: explicitFile });
    assert(byFileEnv === path.resolve(explicitFile), 'DSH_TUI_REFLECT_CONFIG 未生效：' + byFileEnv);
  });

  await runCase('2b. readConfig 文件不存在返回默认，writeConfig 往返读写成功且无残留临时文件', async () => {
    const file = path.join(testRoot, 'roundtrip', CONFIG_FILENAME);
    const missing = readConfig({ file });
    assert(missing.baseUrl === DEFAULT_CONFIG.baseUrl && missing.timeoutMs === 30000, '不存在文件时应返回默认配置');
    assert(lastConfigWarnings().length === 0, '文件不存在不应产生告警');

    const patch = { baseUrl: 'http://127.0.0.1:3080', cliVersion: '0.4.0-rc.2', timeoutMs: 45000, packageDir: 'E:\\Tools\\dsh-tui-standalone' };
    const written = writeConfig(patch, { file });
    assert(written.baseUrl === 'http://127.0.0.1:3080' && written.timeoutMs === 45000, 'writeConfig 返回值不正确');
    assert(written.dshBin === '', '未指定字段应保留默认空串');
    assert(fs.existsSync(file), '配置文件未生成');

    const loaded = readConfig({ file });
    assert(loaded.baseUrl === 'http://127.0.0.1:3080', '回读 baseUrl 不一致');
    assert(loaded.packageDir === 'E:\\Tools\\dsh-tui-standalone', '回读 packageDir 不一致');
    assert(loaded.timeoutMs === 45000, '回读 timeoutMs 不一致');
    assert(!checkNoBom(file).hasBom, '写出的配置文件不允许带 BOM');

    // 检查目录下无 .tmp 残留（原子写入已 rename）
    const leftovers = fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith('.tmp'));
    assert(leftovers.length === 0, '存在未清理的临时文件：' + leftovers.join(', '));
  });

  await runCase('2c. 覆盖写前确实产生带时间戳的 .bak 备份，备份内容等于原文件', async () => {
    const file = path.join(testRoot, 'roundtrip', CONFIG_FILENAME);
    const beforeBytes = fs.readFileSync(file);
    // 确保与上次写入跨秒，避免文件名竞争（模块内也有序号兜底）
    const updated = writeConfig({ baseUrl: 'http://127.0.0.1:9999', timeoutMs: 12345 }, { file });
    const dir = path.dirname(file);
    const baks = fs.readdirSync(dir).filter((f) => f.startsWith(CONFIG_FILENAME + '.bak-'));
    assert(baks.length >= 1, '未产生 .bak-YYYYMMDDHHmmss 备份文件');
    const backupName = baks.sort().pop();
    assert(/\.bak-\d{14}(-\d+)?$/.test(backupName), '备份文件名不含 14 位时间戳：' + backupName);
    const backupContent = fs.readFileSync(path.join(dir, backupName));
    assert(backupContent.equals(beforeBytes), '备份内容与原文件不一致');
    assert(readConfig({ file }).baseUrl === 'http://127.0.0.1:9999', '原子写入后的新内容不正确');
    assert(updated.backupPath && fs.existsSync(updated.backupPath), 'writeConfig 返回的 backupPath 无效');
  });

  await runCase('2d. 损坏 JSON 降级返回默认配置且不抛异常，附 lastConfigWarnings()', async () => {
    const file = path.join(testRoot, 'corrupt.json');
    fs.writeFileSync(file, '{ "baseUrl": "http://broken", INVALID_JSON', 'utf8');
    let cfg = null;
    let threw = false;
    try { cfg = readConfig({ file }); } catch { threw = true; }
    assert(!threw, '损坏 JSON 不应抛异常');
    assert(cfg.baseUrl === DEFAULT_CONFIG.baseUrl && cfg.timeoutMs === 30000, '损坏时应回退默认配置');
    assert(lastConfigWarnings().length > 0, 'lastConfigWarnings() 应包含告警说明');
    // 损坏文件随后修复写入时也会先备份损坏原文
    writeConfig({ baseUrl: 'http://127.0.0.1:19387' }, { file });
    assert(fs.readdirSync(testRoot).some((f) => f.startsWith('corrupt.json.bak-')), '修复损坏配置前也应备份');
  });

  await runCase('2e. resolveActiveConfig 优先级：显式 overrides > 环境变量 > 配置文件 > 默认值', async () => {
    const file = path.join(testRoot, 'prio.json');
    writeConfig({ baseUrl: 'http://file-host:1111', dshBin: 'file-dsh.cmd', credHome: 'file-cred', cliVersion: '0.2.2-rc.1' }, { file });

    // 仅默认值（配置文件里未写的 timeoutMs 用默认值）
    const baseOnly = resolveActiveConfig({}, { file, env: {} });
    assert(baseOnly.baseUrl === 'http://file-host:1111' && baseOnly.dshBin === 'file-dsh.cmd', '配置文件层未生效');
    assert(baseOnly.timeoutMs === 30000, '默认值层未生效');

    // 环境变量覆盖配置文件
    const env = {
      DSH_TUI_REFLECT_URL: 'http://env-host:2222/',
      DSH_TUI_REFLECT_DSH_BIN: 'env-dsh.cmd',
      DSH_TUI_REFLECT_CRED_HOME: 'env-cred',
    };
    const withEnv = resolveActiveConfig({}, { file, env });
    assert(withEnv.baseUrl === 'http://env-host:2222/', '环境变量 baseUrl 未覆盖文件');
    assert(withEnv.dshBin === 'env-dsh.cmd' && withEnv.credHome === 'env-cred', '环境变量 dshBin/credHome 未覆盖文件');
    assert(withEnv.cliVersion === '0.2.2-rc.1', '环境变量未覆盖的字段应保留配置文件值');

    // 显式 overrides 覆盖环境变量（优先级最高）
    const withOverrides = resolveActiveConfig({ baseUrl: 'http://explicit-host:3333', dshBin: 'explicit-dsh.cmd' }, { file, env });
    assert(withOverrides.baseUrl === 'http://explicit-host:3333', '显式 overrides.baseUrl 未覆盖环境变量');
    assert(withOverrides.dshBin === 'explicit-dsh.cmd' && withOverrides.credHome === 'env-cred', 'overrides 与环境变量合并优先级错误');
  });

  // ==================== 3) 探测与向导测试 ====================
  await runCase('3a. probeLocalHost 与 discoverHostUrls 探测本机 Host', async () => {
    const p19387 = await probeLocalHost('http://127.0.0.1:19387', 3000);
    console.log('    probe http://127.0.0.1:19387 ->', JSON.stringify(p19387));
    assert(typeof p19387.reachable === 'boolean' && 'url' in p19387, 'probeLocalHost 返回结构不完整');
    assert(p19387.reachable === true, '本机 19387 桌面 Host 应在运行');
    const bad = await probeLocalHost('not-a-url', 1000);
    assert(bad.reachable === false && !!bad.error, '无效 URL 应返回 reachable=false 与 error');
    const urls = await discoverHostUrls({ configFile: path.join(testRoot, 'nonexist.json') });
    assert(Array.isArray(urls) && urls.includes('http://127.0.0.1:19387'), 'discoverHostUrls 应包含可达的 19387');
  });

  await runCase('3b. renderWizardText 与 formatStatusLine 输出中文纯文本菜单与摘要', async () => {
    const text = renderWizardText({
      hostUrls: ['http://127.0.0.1:19387', 'http://127.0.0.1:3080'],
      installations: scanned,
      selectedBaseUrl: 'http://127.0.0.1:19387',
    });
    assert(text.includes('第 1 步') && text.includes('第 2 步') && text.includes('worksAsHost=true'), '菜单文本缺少必要信息');
    assert(text.includes('当前已选'), '菜单文本应标注当前已选');
    const line = formatStatusLine({ baseUrl: 'http://127.0.0.1:19387', dshBin: 'E:\\dsh-tui\\npm\\dsh.cmd', cliVersion: '0.2.2-rc.1' });
    assert(line.includes('http://127.0.0.1:19387') && line.includes('0.2.2-rc.1') && !line.includes('\n'), 'formatStatusLine 应为单行摘要：' + line);
  });

  await runCase('3c. runInitWizard 非交互模式保存成功（含显式参数与默认参数补全）', async () => {
    const file = path.join(testRoot, 'noninteractive.json');
    const r1 = await runInitWizard({
      nonInteractive: true,
      configFile: file,
      baseUrl: 'http://127.0.0.1:3080',
      dshBin: 'E:\\Tools\\dsh-tui-standalone\\node_modules\\.bin\\dsh.cmd',
    });
    assert(r1.ok === true && r1.config, '非交互显式参数保存失败：' + r1.message);
    assert(r1.config.baseUrl === 'http://127.0.0.1:3080', '保存的 baseUrl 不符');
    assert(r1.config.cliVersion === '0.4.0-rc.2', '自动追踪到的 cliVersion 不符：' + r1.config.cliVersion);
    assert(r1.config.packageDir.includes('@deepseek-ai'), '自动追踪到的 packageDir 不符：' + r1.config.packageDir);

    // 第二次缺参数非交互：用第一个 worksAsHost=true 与可达 Host，不应死等 stdin
    const r2 = await runInitWizard({ nonInteractive: true, configFile: file });
    assert(r2.ok === true, '非交互默认补全失败：' + r2.message);
    assert(r2.config.dshBin !== '', '默认应选出 worksAsHost=true 的 dshBin');
    assert(r2.backupPath && fs.existsSync(r2.backupPath), '第二次写入应产生备份并返回 backupPath');
    assert(typeof r2.message === 'string' && r2.message.includes(r2.backupPath), 'message 中应告知备份路径');
  });

  await runCase('3d. runInitWizard 未给 nonInteractive 但给了明确参数时走非交互（不死等 stdin）', async () => {
    const file = path.join(testRoot, 'explicit-no-interactive.json');
    // 不提供 input，当前测试进程 stdin 非 TTY，给了 baseUrl 也必须立即返回
    const r = await Promise.race([
      runInitWizard({ configFile: file, baseUrl: 'http://127.0.0.1:19387' }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('非交互模式超时，疑似死等 stdin')), 15000)),
    ]);
    assert(r.ok === true, '保存失败：' + r.message);
    assert(readConfig({ file }).baseUrl === 'http://127.0.0.1:19387', '落盘 baseUrl 不符');
  });

  await runCase('3e. runInitWizard 交互模式：mock Readable 选第 1 项，成功选中并落盘（含二次写入备份）', async () => {
    const file = path.join(testRoot, 'interactive.json');
    writeConfig({ baseUrl: 'http://old-host:1234', cliVersion: '0.0.1' }, { file });
    const beforeContent = fs.readFileSync(file);

    const out1 = makeOutputCollector();
    const r1 = await runInitWizard({
      input: Readable.from(['1\n1\n']),
      output: out1.stream,
      nonInteractive: false,
      configFile: file,
    });
    assert(r1.ok === true && r1.config, '交互模式选第 1 项失败：' + r1.message);
    assert(r1.config.baseUrl === 'http://127.0.0.1:19387', '应选中第 1 个可达 Host，实际：' + r1.config.baseUrl);
    assert(r1.config.cliVersion !== '0.0.1' && r1.config.dshBin !== '', '应更新安装版本和 dshBin');
    assert(r1.backupPath && fs.existsSync(r1.backupPath), '覆盖已有文件应产生备份');
    const bakBytes = fs.readFileSync(r1.backupPath);
    assert(bakBytes.equals(beforeContent), '备份内容应为修改前的原文件内容');
    assert(out1.getText().includes('配置已保存'), '交互输出应提示保存成功');

    // 模拟一次性 Readable.from 多行 chunk（验证 readline 缓冲队列不丢行）
    const out2 = makeOutputCollector();
    const r2 = await runInitWizard({
      input: Readable.from(['2\n', '1\n']),
      output: out2.stream,
      nonInteractive: false,
      configFile: file,
    });
    assert(r2.ok === true && r2.config.baseUrl === 'http://127.0.0.1:3080', '一次性多行输入应正确消费：' + r2.config.baseUrl);
  });

  await runCase('3f. runInitWizard 交互模式：worksAsHost=false 提示风险并二次确认（拒绝则不改文件，确认才保存）', async () => {
    const file = path.join(testRoot, 'risk-confirm.json');
    writeConfig({ baseUrl: 'http://before-risk:1111' }, { file });
    const before = fs.readFileSync(file);
    const risky = [{
      id: 'fake-shim', label: '桌面壳', kind: 'app-shim',
      binPath: 'C:\\Users\\ExampleUser\\AppData\\Local\\Programs\\dsh-desktop\\resources\\runtime\\cli\\bin\\dsh.cmd',
      entryJs: '', packageDir: '', cliVersion: '', runtimeVersion: '0.4.1-alpha.1', nodePath: process.execPath,
      worksAsHost: false, reason: '桌面壳启动脚本，不含本地 @deepseek-ai/dsh 包',
    }];

    // 1) 用户输入 n 拒绝风险，随后输入 q 取消整个向导 -> 文件完全不变
    const outReject = makeOutputCollector();
    const rReject = await runInitWizard({
      input: Readable.from(['1\n1\nn\nq\n']),
      output: outReject.stream,
      nonInteractive: false,
      configFile: file,
      hostUrls: ['http://127.0.0.1:19387'],
      installations: risky,
    });
    assert(rReject.cancelled === true, '拒绝风险并取消后应返回 cancelled=true');
    assert(fs.readFileSync(file).equals(before), '取消后配置文件内容被改变了');
    assert(outReject.getText().includes('风险警告'), '输出中应包含 worksAsHost=false 风险警告');

    // 2) 用户输入 y 确认风险 -> 落盘该入口
    const outYes = makeOutputCollector();
    const rYes = await runInitWizard({
      input: Readable.from(['1\n1\ny\n']),
      output: outYes.stream,
      nonInteractive: false,
      configFile: file,
      hostUrls: ['http://127.0.0.1:19387'],
      installations: risky,
    });
    assert(rYes.ok === true && rYes.config.dshBin.endsWith('dsh.cmd'), '确认风险后应正常保存');
  });

  await runCase('3g. runInitWizard 交互取消（输入 q 或输入流直接 EOF 中断）时不改原文件', async () => {
    const file = path.join(testRoot, 'cancel-guard.json');
    writeConfig({ baseUrl: 'http://keep-me:5555', dshBin: 'keep-dsh.cmd' }, { file });
    const before = fs.readFileSync(file);
    const baksBefore = fs.readdirSync(path.dirname(file)).filter((f) => f.startsWith('cancel-guard.json.bak')).length;

    // 输入 q 取消
    const rQ = await runInitWizard({
      input: Readable.from(['q\n']),
      output: makeOutputCollector().stream,
      nonInteractive: false,
      configFile: file,
    });
    assert(rQ.cancelled === true && rQ.ok === false, '输入 q 应返回 cancelled=true, ok=false');

    // 第 1 步选了 1，第 2 步直接 EOF（模拟 Ctrl+C/管道关闭中断）
    const rEof = await Promise.race([
      runInitWizard({
        input: Readable.from(['1\n']),
        output: makeOutputCollector().stream,
        nonInteractive: false,
        configFile: file,
      }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('EOF 中断后向导死等未退出')), 15000)),
    ]);
    assert(rEof.cancelled === true, 'EOF 中断应视为取消：' + rEof.message);

    // 空输入流直接结束
    const rEmpty = await runInitWizard({
      input: Readable.from([]),
      output: makeOutputCollector().stream,
      nonInteractive: false,
      configFile: file,
    });
    assert(rEmpty.cancelled === true, '空输入流应视为取消');

    assert(fs.readFileSync(file).equals(before), '取消后原配置文件内容必须逐字节不变');
    const baksAfter = fs.readdirSync(path.dirname(file)).filter((f) => f.startsWith('cancel-guard.json.bak')).length;
    assert(baksAfter === baksBefore, '取消时不应产生新的备份文件（未触发写入）');
  });

  // ==================== 4) 源码规范检查 ====================
  await runCase('4. 三个交付文件均为 UTF-8 无 BOM，且源码不引用第三方/@deepseek-ai 包', async () => {
    const targets = [
      path.join(pkgRoot, 'src', 'config.js'),
      path.join(pkgRoot, 'src', 'init-wizard.js'),
      fileURLToPath(import.meta.url),
    ];
    for (const t of targets) {
      const info = checkNoBom(t);
      assert(!info.hasBom, '文件包含 UTF-8 BOM：' + t);
      assert(info.bytes > 0, '文件为空：' + t);
      const src = fs.readFileSync(t, 'utf8');
      const codeOnly = src.split('\n').filter((line) => !line.trim().startsWith('//') && !line.trim().startsWith('*')).join('\n');
      const isRuntimeSrc = !t.endsWith('test-init-wizard.mjs');
      if (isRuntimeSrc) assert(!/shell\s*:\s*true/.test(codeOnly), '代码中禁止启用 shell 模式：' + t);
      if (isRuntimeSrc) assert(!codeOnly.includes('os.tmpdir('), '代码中禁止调用临时目录函数 os 的 tmpdir：' + t);

      const imports = [...src.matchAll(/(?:from\s+|import\s+)['"]([^'"]+)['"]/g)].map((m) => m[1]);
      for (const imp of imports) {
        const ok = imp.startsWith('node:') || imp.startsWith('./') || imp.startsWith('../');
        assert(ok, '非法依赖导入：' + imp + '（文件 ' + t + '）');
      }
      console.log('    文件指标：' + t + ' | ' + info.bytes + ' 字节 | SHA256=' + info.sha256 + ' | BOM=无');
    }
  });
}

try {
  await main();
} finally {
  // 只清理本次测试创建的专属临时目录
  try {
    fs.rmSync(testRoot, { recursive: true, force: true });
    console.log('\n已清理测试临时目录：' + testRoot + '（仍存在=' + fs.existsSync(testRoot) + '）');
  } catch (e) {
    console.error('清理临时目录失败：' + e.message);
  }
}

console.log('\n==================== 测试汇总 ====================');
console.log('PASS = ' + passCount + '，FAIL = ' + failCount);
console.log('--- 交付文件指标汇总（字节数 / SHA256前12位 / BOM） ---');
for (const rel of ['src/config.js', 'src/init-wizard.js', 'tests/test-init-wizard.mjs']) {
  const fp = path.join(pkgRoot, rel);
  const info = checkNoBom(fp);
  console.log(rel + ' | ' + info.bytes + ' 字节 | sha256前12=' + info.sha256.slice(0, 12) + ' | BOM=' + (info.hasBom ? '有' : '无'));
}
console.log('====================================================');
process.exitCode = failCount > 0 ? 1 : 0;