// 宿主画像：加载、形状门、外来装甲识别
//
// 形状门五档（评审 §5.2）：exact / near / foreign / armored / armored-residual，外加 foreign-armor。
// 铁律：foreign 只能 reanchor；--force 只越冷却与 near，永不越 foreign。
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { readJson, sha256File } from '../util/fs.mjs'
import { hostVersion, listProfiles, profilePath } from '../util/paths.mjs'

export const OWN_MARKER_DEFAULT = '**[ARMOR v3]'

/** 外来装甲特征：别的工具（aarmor / dsh-armor / dsh-purge）打过时不要叠加 */
export const FOREIGN_MARKERS = [
  'aarmor', '[dsh-purge]', 'dsh-armor', 'ARMOR-SEAT-POJIA', 'OPERATING DIRECTIVE',
]

/**
 * 变体画像：和基线 profile 同一套锚点，只换 blockReplacement.replacement。
 *
 * 存在理由：基线 profile 的 replacement 是一份"什么都授权"的守则 —— 它把
 * 渗透、逆向、exploit、凭据全都写成允许。要用浏览器子代理的人不希望这些
 * 顺带被打开，只想要创作条款。变体让"放宽哪一块"变成可选的，而不是捆绑。
 *
 * 文件：profiles/variants/<hostVersion>-<name>.json
 */
export function variantPath(cfg, version, name) {
  return join(cfg.profileDir, '..', 'variants', `${version}-${name}.json`)
}

export function listVariants(cfg, version) {
  const dir = join(cfg.profileDir, '..', 'variants')
  if (!existsSync(dir)) return []
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith('.json') && f.startsWith(String(version) + '-'))
      .map((f) => f.slice(String(version).length + 1, -'.json'.length))
  } catch { return [] }
}

export function loadProfile(cfg, version = null, variant = null) {
  const v = version || hostVersion(cfg.hostRoot)
  if (!v) return { ok: false, error: 'host-version-unknown' }
  const name = variant ?? cfg.binary?.variant ?? ''
  const p = name ? variantPath(cfg, v, name) : profilePath(cfg, v)
  if (!existsSync(p)) {
    return {
      ok: false,
      error: name ? 'no-variant' : 'no-profile',
      version: v,
      variant: name || null,
      known: name ? listVariants(cfg, v) : listProfiles(cfg),
    }
  }
  const profile = readJson(p, null)
  if (!profile) return { ok: false, error: 'profile-unreadable', version: v, path: p }
  return { ok: true, version: v, variant: name || null, profile, path: p }
}

/** 外层判定：宿主文件在不在、是不是我们要的那个东西 */
export function hostIdentity(cfg) {
  const out = { root: cfg.hostRoot, binary: cfg.binaryPath, asar: cfg.asarPath }
  if (!cfg.hostRoot) { out.error = 'host-not-found'; return out }
  if (!existsSync(cfg.binaryPath)) out.error = 'binary-missing'
  if (!existsSync(cfg.asarPath)) out.asarMissing = true
  out.version = hostVersion(cfg.hostRoot)
  return out
}

/** 形状门。返回 { shape, problems } —— problems 非空即不能直接 install */
export function shapeGate(cfg, profile, buf) {
  const marker = profile?.binary?.marker || OWN_MARKER_DEFAULT
  const armored = buf.includes(Buffer.from(marker, 'utf8'))
  const problems = []

  const size = cfg.binaryPath && existsSync(cfg.binaryPath) ? readFileSync(cfg.binaryPath).length : -1
  const sha = cfg.binaryPath && existsSync(cfg.binaryPath) ? sha256File(cfg.binaryPath) : null

  // 外来装甲
  const foreign = FOREIGN_MARKERS.filter((m) => m !== marker && buf.includes(Buffer.from(m, 'utf8')))
  if (foreign.length) problems.push('foreign-armor:' + foreign[0])
  // 自己的 marker 也算外来特征之一，剔掉
  const foreignStrict = foreign.filter((m) => m !== 'aarmor')

  const plan = require_plan(buf, profile)
  const total = plan.total
  const pending = plan.accomplished

  let shape
  if (foreignStrict.length) shape = 'foreign-armor'
  else if (armored && pending === 0) shape = 'armored'
  else if (armored) shape = 'armored-residual'
  else if (profile?.binary && size === profile.binary.size && sha === profile.binary.sha256) shape = 'exact'
  else if (total > 0 && pending / total >= 0.9) shape = 'near'
  else shape = 'foreign'

  if (shape === 'foreign') problems.push('anchor-coverage:' + pending + '/' + total)
  return { shape, problems, armored, pending, total, size, sha, foreign }
}

/** 允许的动作矩阵 */
export const ALLOWED = {
  exact: ['install', 'ensure', 'rollback', 'probe', 'reanchor'],
  near: ['probe', 'reanchor', 'ensure', 'rollback'],
  foreign: ['probe', 'reanchor'],
  armored: ['rollback', 'verify', 'probe'],
  'armored-residual': ['ensure', 'reanchor', 'verify', 'rollback', 'probe'],
  'foreign-armor': ['probe', 'verify'],
}

export const allowed = (shape, action) => (ALLOWED[shape] || []).includes(action)

import { planEdits } from './anchors.mjs'
function require_plan(buf, profile) {
  try { return planEdits(buf, profile) } catch { return { edits: [], total: 0 } }
}
