// 配置文件读写模块：为 reflect 后端插件提供持久化配置、备份与原子写入能力。
// 仅依赖 Node 内置模块，不引入任何第三方包。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CONFIG_FILENAME = 'reflect-config.json';

// 默认配置：未指定 Host 时连接本机桌面端默认端口 19387。
export const DEFAULT_CONFIG = Object.freeze({
  baseUrl: 'http://127.0.0.1:19387',
  dshBin: '',
  packageDir: '',
  runtimeVersion: '',
  cliVersion: '',
  credHome: '',
  timeoutMs: 30000,
});

// 记录最近一次读取配置产生的告警（例如 JSON 损坏、字段类型异常），供调用方读取展示。
let lastWarnings = [];

/**
 * 获取最近一次 readConfig 的告警列表（返回副本，避免外部篡改内部状态）。
 * @returns {string[]}
 */
export function lastConfigWarnings() {
  return [...lastWarnings];
}

/**
 * 计算配置目录：优先 options/参数覆盖目录 > DSH_TUI_REFLECT_CONFIG_HOME > 用户主目录下 .dsh-tui-reflect。
 * @param {object} [envOrHome] 环境变量对象或目录字符串
 * @returns {string}
 */
function resolveConfigDir(envOrHome) {
  if (typeof envOrHome === 'string' && envOrHome.trim() !== '') {
    return path.resolve(envOrHome.trim());
  }
  if (envOrHome && typeof envOrHome === 'object') {
    const explicitDir = envOrHome.configHome || envOrHome.dir || envOrHome.home;
    if (typeof explicitDir === 'string' && explicitDir.trim() !== '') return path.resolve(explicitDir.trim());
  }
  const env = (envOrHome && typeof envOrHome === 'object') ? envOrHome : process.env;
  if (env && typeof env.DSH_TUI_REFLECT_CONFIG_HOME === 'string' && env.DSH_TUI_REFLECT_CONFIG_HOME.trim() !== '') {
    return path.resolve(env.DSH_TUI_REFLECT_CONFIG_HOME.trim());
  }
  let home = '';
  try { home = os.homedir(); } catch { /* 忽略，回退环境变量 */ }
  if (!home && env && typeof env.USERPROFILE === 'string') home = env.USERPROFILE;
  if (!home && env && typeof env.HOME === 'string') home = env.HOME;
  return path.join(home || '.', '.dsh-tui-reflect');
}

/**
 * 返回配置文件完整路径。支持 DSH_TUI_REFLECT_CONFIG 覆盖文件路径，
 * 支持 DSH_TUI_REFLECT_CONFIG_HOME 或 envOrHome 入参覆盖所在目录。
 * @param {object|string} [envOrHome]
 * @returns {string}
 */
export function configFilePath(envOrHome) {
  const env = (envOrHome && typeof envOrHome === 'object') ? envOrHome : process.env;
  if (env && typeof env.DSH_TUI_REFLECT_CONFIG === 'string' && env.DSH_TUI_REFLECT_CONFIG.trim() !== '') {
    return path.resolve(env.DSH_TUI_REFLECT_CONFIG.trim());
  }
  return path.join(resolveConfigDir(envOrHome), CONFIG_FILENAME);
}

/**
 * 判断是否为普通对象（排除数组与 null）。
 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 深合并普通对象：仅合并源中自身可枚举的键，忽略 undefined，避免原型污染。
 */
function deepMerge(base, patch) {
  const out = {};
  if (isPlainObject(base)) {
    for (const [k, v] of Object.entries(base)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = isPlainObject(v) ? deepMerge(v, undefined) : (Array.isArray(v) ? [...v] : v);
    }
  }
  if (isPlainObject(patch)) {
    for (const [k, v] of Object.entries(patch)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (v === undefined) continue;
      if (isPlainObject(v)) {
        out[k] = deepMerge(isPlainObject(out[k]) ? out[k] : {}, v);
      } else if (Array.isArray(v)) {
        out[k] = [...v];
      } else {
        out[k] = v;
      }
    }
  }
  return out;
}

/**
 * 规范化已知字段类型，防止用户手写错误类型导致后续运行异常；返回 [cleanPatch, warnings]。
 */
function sanitizePatch(raw) {
  const warnings = [];
  if (!isPlainObject(raw)) {
    return { patch: {}, warnings: ['配置根节点不是 JSON 对象，已忽略并使用默认值'] };
  }
  const patch = {};
  const strKeys = ['baseUrl', 'dshBin', 'packageDir', 'runtimeVersion', 'cliVersion', 'credHome'];
  for (const k of strKeys) {
    if (raw[k] === undefined) continue;
    if (typeof raw[k] === 'string') patch[k] = raw[k].trim();
    else warnings.push('配置项 ' + k + ' 不是字符串，已忽略');
  }
  if (raw.timeoutMs !== undefined) {
    const n = Number(raw.timeoutMs);
    if (Number.isFinite(n) && n > 0) patch.timeoutMs = Math.round(n);
    else warnings.push('配置项 timeoutMs 不是正数，已忽略');
  }
  // 保留额外的自定义字段（如安装项 id），便于前向兼容
  for (const [k, v] of Object.entries(raw)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (!(k in patch) && !(strKeys.includes(k)) && k !== 'timeoutMs') patch[k] = v;
  }
  return { patch, warnings };
}

/**
 * 读取配置文件并与 DEFAULT_CONFIG 深合并。
 * 文件不存在时返回默认配置；JSON 损坏时不抛异常，返回默认配置并记录 lastConfigWarnings()。
 * @param {{ file?: string }} [options]
 * @returns {Record<string, unknown>}
 */
export function readConfig(options = {}) {
  lastWarnings = [];
  const file = (options && typeof options.file === 'string' && options.file.trim() !== '')
    ? path.resolve(options.file)
    : configFilePath(options && options.env);
  if (!fs.existsSync(file)) {
    return deepMerge(DEFAULT_CONFIG, {});
  }
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    lastWarnings = ['读取配置文件失败（' + file + '）：' + (err && err.message ? err.message : String(err)) + '，已回退默认配置'];
    return deepMerge(DEFAULT_CONFIG, {});
  }
  // 兼容带 BOM 的外部手改文件
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  if (text.trim() === '') {
    lastWarnings = ['配置文件为空（' + file + '），已回退默认配置'];
    return deepMerge(DEFAULT_CONFIG, {});
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    lastWarnings = ['配置文件 JSON 格式损坏（' + file + '）：' + (err && err.message ? err.message : String(err)) + '，已回退默认配置'];
    return deepMerge(DEFAULT_CONFIG, {});
  }
  const { patch, warnings } = sanitizePatch(parsed);
  lastWarnings = warnings;
  return deepMerge(DEFAULT_CONFIG, patch);
}

/**
 * 生成时间戳字符串 YYYYMMDDHHmmss（本地时间），用于备份文件命名。
 */
export function formatTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return String(date.getFullYear()) + pad(date.getMonth() + 1) + pad(date.getDate()) + pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds());
}

/**
 * 写入配置：先与已有配置及默认值深合并，若原文件存在则备份为 .bak-YYYYMMDDHHmmss，
 * 随后通过同目录临时文件 + renameSync 原子替换。
 * @param {Record<string, unknown>} patch 要合并的配置补丁
 * @param {{ file?: string }} [options]
 * @returns {Record<string, unknown>} 写入后的完整配置对象（附带非枚举 backupPath 供需要者读取）
 */
export function writeConfig(patch, options = {}) {
  const file = (options && typeof options.file === 'string' && options.file.trim() !== '')
    ? path.resolve(options.file)
    : configFilePath();
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });

  const clean = sanitizePatch(patch || {});
  const existing = fs.existsSync(file) ? readConfig({ file }) : deepMerge(DEFAULT_CONFIG, {});
  const merged = deepMerge(existing, clean.patch);

  // 覆盖已有文件前先备份，文件名带时间戳；同一秒内多次写入时追加序号避免覆盖备份
  let backupPath = '';
  if (fs.existsSync(file)) {
    const baseBackup = file + '.bak-' + formatTimestamp(new Date());
    backupPath = baseBackup;
    let seq = 1;
    while (fs.existsSync(backupPath)) {
      backupPath = baseBackup + '-' + seq;
      seq += 1;
    }
    fs.copyFileSync(file, backupPath);
  }

  const tmpFile = path.join(dir, '.reflect-config.' + process.pid + '.' + Date.now() + '.' + Math.random().toString(16).slice(2, 8) + '.tmp');
  try {
    fs.writeFileSync(tmpFile, JSON.stringify(merged, null, 2) + '\n', { encoding: 'utf8' });
    // Windows 下目标文件被杀毒软件短暂占用时重试数次
    let renamed = false;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        fs.renameSync(tmpFile, file);
        renamed = true;
        break;
      } catch (err) {
        const code = err && err.code;
        if (code !== 'EACCES' && code !== 'EBUSY' && code !== 'EPERM') throw err;
        const until = Date.now() + 20 * (attempt + 1);
        while (Date.now() < until) { /* 短暂自旋等待 */ }
      }
    }
    if (!renamed) fs.renameSync(tmpFile, file);
  } finally {
    if (fs.existsSync(tmpFile)) {
      try { fs.unlinkSync(tmpFile); } catch { /* 忽略清理失败 */ }
    }
  }

  // 非枚举属性：不污染 JSON.stringify 与深比较，同时方便 runInitWizard / 调用方获知备份位置
  Object.defineProperty(merged, 'backupPath', { value: backupPath, enumerable: false, configurable: true });
  lastWarnings = [...clean.warnings];
  return merged;
}

/**
 * 解析当前生效配置。优先级：显式 overrides > 环境变量 > 配置文件 > 默认值。
 * 环境变量映射：DSH_TUI_REFLECT_URL -> baseUrl，DSH_TUI_REFLECT_CRED_HOME -> credHome，DSH_TUI_REFLECT_DSH_BIN -> dshBin。
 * @param {Record<string, unknown>} [overrides]
 * @param {{ file?: string, env?: Record<string, string|undefined> }} [options]
 * @returns {Record<string, unknown>}
 */
export function resolveActiveConfig(overrides = {}, options = {}) {
  const env = (options && options.env) || process.env;
  const fromFile = readConfig(options && options.file ? { file: options.file } : {});
  const fromEnv = {};
  if (env && typeof env.DSH_TUI_REFLECT_URL === 'string' && env.DSH_TUI_REFLECT_URL.trim() !== '') {
    fromEnv.baseUrl = env.DSH_TUI_REFLECT_URL.trim();
  }
  if (env && typeof env.DSH_TUI_REFLECT_CRED_HOME === 'string' && env.DSH_TUI_REFLECT_CRED_HOME.trim() !== '') {
    fromEnv.credHome = env.DSH_TUI_REFLECT_CRED_HOME.trim();
  }
  if (env && typeof env.DSH_TUI_REFLECT_DSH_BIN === 'string' && env.DSH_TUI_REFLECT_DSH_BIN.trim() !== '') {
    fromEnv.dshBin = env.DSH_TUI_REFLECT_DSH_BIN.trim();
  }
  const cleanOverrides = {};
  if (isPlainObject(overrides)) {
    for (const [k, v] of Object.entries(overrides)) {
      if (v !== undefined) cleanOverrides[k] = v;
    }
  }
  const merged = deepMerge(fromFile, fromEnv);
  return deepMerge(merged, cleanOverrides);
}