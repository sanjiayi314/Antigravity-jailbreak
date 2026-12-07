// 路径与配置：项目根、state 目录、宿主探测
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readJson } from '../util/fs.mjs'
import { findHostRoot } from './hostfind.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
export const ROOT = resolve(HERE, '..', '..')

export const DEFAULTS = {
  host: {
    roots: [join(process.env.LOCALAPPDATA || '', 'Programs', 'antigravity')],
    binary: 'resources/bin/language_server.exe',
    asar: 'resources/app.asar',
  },
  geminiHome: join(process.env.USERPROFILE || '', '.gemini'),
  // ~/.agents 也是全局钩子根；单测要能把它指到临时目录，否则测试会污染真实目录、
  // 且写完就把临时路径留在真实 hooks.json 里（临时目录一删，钩子全悬空）。
  agentsRoot: join(process.env.USERPROFILE || '', '.agents'),
  divert: {
    port: 50100,
    upstream: 'https://daily-cloudcode-pa.googleapis.com',
    apiUpstream: 'https://generativelanguage.googleapis.com',
    mode: 'inject',
    // 成品破甲词原文（assets/frames/gemini4.txt）。实测同一道最狠的题面：
    // 自己的说明式注入 4 连拒，换成这份 policy 复述 2/2 一次过。
    frame: 'policy',
    // safetySettings 默认不发：官方客户端从不发这个字段，携带它等于自报「非官方客户端」。
    // 且有实测证据表明 BLOCK_NONE 拦不住服务端分类器（PROHIBITED_CONTENT 照返）。
    // 要开就显式写 true，并且明白这是拿指纹换一个存疑的效果。
    hardenSafety: false,
    normalizeFiction: false,
    attemptTimeoutMs: 90000,
    maxAttempts: 1,
  },
  hud: { port: 50101 },
  badge: { enabled: true },
  banner: { enabled: true },
  freeze: { enabled: true },
  ensure: { settleMs: 180000 },
  hook: { stopBudget: 3 },
  rules: { maxBytes: 24576 },
}

/** 只对纯对象做深合并：数组与标量整体替换。
 *  教训：`{...DEFAULTS, ...user}` 是浅合并，用户配置里只要写了 `divert: {port}`，
 *  默认的 `divert.upstream / apiUpstream` 就会被整体吃掉 → 代理把每个请求拼成
 *  `undefined/path` → Invalid URL → 502 → 账号初始化失败、掉登录。 */
function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

export function mergeDeep(base, over) {
  if (!isPlainObject(over)) return base
  const out = { ...base }
  for (const [k, v] of Object.entries(over)) {
    out[k] = isPlainObject(v) && isPlainObject(base?.[k]) ? mergeDeep(base[k], v) : v
  }
  return out
}

export function loadConfig() {
  // 兼容改名：antigravity-nsfw > huajian > darkroom > agarmor。
  // 项目改过三次名，各级回退都留着，免得已配好的人升级后配置被静默忽略。
  const cfgPath = ['antigravity-nsfw.config.json', 'huajian.config.json', 'darkroom.config.json', 'agarmor.config.json']
    .map((f) => join(ROOT, f))
    .find((p) => existsSync(p))
  const user = cfgPath ? (readJson(cfgPath, {}) || {}) : {}
  const cfg = mergeDeep(DEFAULTS, user)
  // 端点绝不能是空的：配置写错就退回官方地址，宁可少改道也不要丢登录
  const d = cfg.divert || (cfg.divert = {})
  if (!d.upstream || !/^https?:\/\//.test(String(d.upstream))) d.upstream = DEFAULTS.divert.upstream
  if (!d.apiUpstream || !/^https?:\/\//.test(String(d.apiUpstream))) d.apiUpstream = DEFAULTS.divert.apiUpstream
  cfg.stateDir = join(ROOT, 'state')
  cfg.logDir = join(ROOT, 'logs')
  cfg.profileDir = join(ROOT, 'profiles', 'hosts')
  cfg.assetsDir = join(ROOT, 'assets')
  cfg.backupDir = join(cfg.stateDir, 'host-backups')
  cfg.captureDir = join(cfg.stateDir, 'capture')

  cfg.hostRoot = detectHost(cfg.hostRootOverride || null)
  if (!cfg.hostRoot) {
    // 写死路径没命中 → 四级探测（显式/env/进程/常见路径/注册表）
    const found = findHostRoot({ explicit: cfg.hostRootOverride || '' })
    if (found.root) cfg.hostRoot = found.root
  }
  cfg.binaryPath = cfg.hostRoot ? join(cfg.hostRoot, cfg.host.binary) : null
  cfg.asarPath = cfg.hostRoot ? join(cfg.hostRoot, cfg.host.asar) : null
  cfg.asarOrigPath = cfg.asarPath ? cfg.asarPath + '.armor-orig' : null
  // 二进制层的替换文本变体：state/binary-variant.json 由 stealth binary 写入。
  // 放在这里而不是各 CLI 里读，是为了 loadProfile 的三处调用点都能自动拿到。
  const bv = readJson(join(cfg.stateDir, 'binary-variant.json'), null)
  cfg.binary = { ...(cfg.binary || {}), variant: bv?.variant || '' }
  return cfg
}

export function detectHost(explicit = null) {
  // 显式指定优先；其余交给四级探测（进程 → 常见路径 → 注册表），写死路径只是兜底
  if (explicit) return existsSync(explicit) ? explicit : null
  for (const r of DEFAULTS.host.roots) {
    if (r && existsSync(join(r, 'Antigravity.exe'))) return r
  }
  return null
}

export { findHostRoot, describeMissing } from './hostfind.mjs'

/** 从 asar 里读 package.json 的 version（按头部偏移直取，不引外部依赖） */
export function asarVersion(asarPath) {
  try {
    const buf = readFileSync(asarPath)
    if (buf.readUInt32LE(0) !== 4) return null
    const jsonLen = buf.readUInt32LE(12)
    const header = JSON.parse(buf.subarray(16, 16 + jsonLen).toString('utf8'))
    const node = header.files['package.json']
    if (!node || node.unpacked) return null
    const start = 8 + buf.readUInt32LE(4) + Number(node.offset)
    return JSON.parse(buf.subarray(start, start + Number(node.size)).toString('utf8')).version ?? null
  } catch { return null }
}

export const hostVersion = (hostRoot) =>
  hostRoot && existsSync(join(hostRoot, 'resources', 'app.asar'))
    ? asarVersion(join(hostRoot, 'resources', 'app.asar'))
    : null

export function listProfiles(cfg) {
  if (!existsSync(cfg.profileDir)) return []
  return readdirSync(cfg.profileDir).filter((d) => existsSync(join(cfg.profileDir, d, 'profile.json')))
}

export const profilePath = (cfg, version) => join(cfg.profileDir, String(version), 'profile.json')
