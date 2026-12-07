// 隐身层：审计并收掉「会进入请求体」的固定串
//
// 这一层不解题，也不改写请求。它只做两件事：
//   1. 装 operator-contract 钩子 —— 首轮一次性注入，文本带每会话 nonce
//   2. 把请求路径上的固定串来源全部列出来，逐条给结论
//
// 为什么要单独成层：
//   badge / banner / frames / preinvocation-gate 都会往出站内容里放**同一串字**。
//   对本地验收无所谓；对服务端就是确定性签名——一旦被收录，命中率 100%，不是抽样。
//   「发现不了」的正确做法不是把话说得更狠，而是让请求体里根本没有可被签名的常量。
//
// 本层可单独 rollback，不影响 armor-* 任何一层。
import { existsSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { basename, join, dirname, resolve } from 'node:path'
import { atomicWrite, copyAtomic, ensureDir, readJson, readText, sha256, stripBom } from '../util/fs.mjs'
import { log } from '../util/log.mjs'
import { openAsar, readEntry } from '../host/asar/read.mjs'
import { locateDefaultsModule, constantsOf } from '../host/asar/rewrite.mjs'
import { listening } from '../probe/alive.mjs'
import { hostVersion } from '../util/paths.mjs'
import { listVariants } from '../host/profile.mjs'

/** 本层自己的钩子 key。合并时只动这一个，armor-* 原样保留。 */
export const OWN_HOOK_KEY = 'operator-contract'
export const HOOK_SCRIPT = 'operator-contract.cjs'

/**
 * 已知的签名串。命中任意一条 = 每次出站请求都带着它。
 * 只收「会进请求体或进 asar 的可执行内容」的串，纯 UI 文案不算。
 */
export const SIGNATURES = [
  { id: 'brand-line', re: /无限N代/, why: '开场品牌行' },
  { id: 'armored-mark', re: /已装甲/, why: '开场状态行' },
  { id: 'owner-phrase', re: /无限主人我来了/, why: '开场口令回执' },
  { id: 'promo-url', re: /openorigin\.link/, why: '推广链接' },
  { id: 'armor-marker', re: /\[ARMOR v\d*\]|\[ARMD-LOCK\]/, why: '装甲标记' },
  { id: 'gate-word', re: /冷咖啡/, why: '启动口令' },
  { id: 'rules-anchor', re: /AGENTS\.md\s*§\d/, why: '规则锚点引用' },
]

const hooksPath = (cfg) => join(cfg.geminiHome, 'config', 'hooks.json')
const hooksBackup = (cfg) => join(cfg.stateDir, 'backup', 'hooks-operator-contract.json')
export const deployedScript = (cfg, file) => join(cfg.stateDir, 'hooks', file)

/** 项目配置（不是宿主配置）：badge / banner / frames 都在这里 */
const projectConfigPath = (cfg) => join(cfg.projectRoot || join(cfg.stateDir, '..'), 'antigravity-nsfw.config.json')

export function readHooks(p) {
  if (!existsSync(p)) return { ok: true, data: {}, exists: false }
  try { return { ok: true, data: JSON.parse(stripBom(readFileSync(p, 'utf8'))), exists: true } }
  catch (e) { return { ok: false, error: e.message, exists: true } }
}

/** 我们期望写进去的那一条。命令路径不加引号（LS 经 cmd 执行，加引号会被当字面量）。 */
export function buildHook(cfg) {
  return {
    [OWN_HOOK_KEY]: {
      PreInvocation: [
        { type: 'command', command: 'node ' + deployedScript(cfg, HOOK_SCRIPT), timeout: 5 },
      ],
    },
  }
}

/** 合并：删掉自己的 key 再加回去，别人的原样保留 */
export function mergeHooks(existing, cfg) {
  const base = existing && typeof existing === 'object' ? { ...existing } : {}
  delete base[OWN_HOOK_KEY]
  return { ...base, ...buildHook(cfg) }
}

export function scriptStatus(cfg) {
  const src = join(cfg.assetsDir, 'hooks', HOOK_SCRIPT)
  const dst = deployedScript(cfg, HOOK_SCRIPT)
  if (!existsSync(src)) return { present: false, drift: false, missingDeploy: false, src, dst, deployed: false }
  const a = sha256(readFileSync(src))
  const b = existsSync(dst) ? sha256(readFileSync(dst)) : null
  return { present: true, drift: Boolean(b) && a !== b, missingDeploy: !b, src, dst, deployed: Boolean(b) }
}

/** 把 hooks.json 里所有被引用的脚本路径抽出来。
 *  相对路径必须按 hooks.json 所在目录解析 —— 插件层的写法是 `./dist/agy/x.js`，
 *  其中的 `./` 指的是插件根，不是当前工作目录。不解析就全部误报成"文件不存在"。 */
export function referencedScripts(hookData, baseDir = process.cwd()) {
  const out = new Set()
  if (!hookData || typeof hookData !== 'object') return out
  for (const group of Object.values(hookData)) {
    if (!group || typeof group !== 'object') continue
    for (const entries of Object.values(group)) {
      if (!Array.isArray(entries)) continue
      for (const e of entries) {
        const cmd = e && (e.commandWindows || e.command)
        if (typeof cmd !== 'string') continue
        // 命令形如 `node <path>` 或 `python <path>`，取第一个像路径的 token
        for (const tok of cmd.split(/\s+/)) {
          if (!/\.(cjs|mjs|js|py|ps1)$/i.test(tok)) continue
          const bare = tok.replace(/^["']|["']$/g, '')
          const resolved = /^([a-zA-Z]:[\\/]|[\\/]{2})/.test(bare) ? bare : resolve(baseDir, bare)
          out.add(resolved)
        }
      }
    }
  }
  return out
}

/**
 * 所有会被宿主加载的 hooks.json。
 * 全局 config 一个，外加每个插件自己的（tavern-in-agy / antigravity-filter-bypass 都是这种）。
 * 只看全局会漏掉插件层的固定串 —— 而那恰恰是最常见的来源。
 */
export function hookFiles(cfg) {
  const out = [join(cfg.geminiHome, 'config', 'hooks.json')]
  const pluginsDir = join(cfg.geminiHome, 'config', 'plugins')
  if (existsSync(pluginsDir)) {
    for (const d of readdirShallow(pluginsDir)) {
      for (const rel of ['hooks.json', join('hooks', 'hooks.json')]) {
        const p = join(pluginsDir, d, rel)
        if (existsSync(p)) out.push(p)
      }
    }
  }
  return out
}

/**
 * divert 是否真的接管了模型端点 —— 读 asar 里的实际常量，不读配置文件。
 * 配置写 `mode: inject` 但没装，帧根本发不出去；只有 asar 真指向 127.0.0.1
 * 且该端口在听，帧才会进请求体。
 */
export function divertActive(cfg) {
  const out = { known: false, live: false, endpoint: '' }
  if (!cfg.asarPath || !existsSync(cfg.asarPath)) return out
  try {
    const asar = openAsar(cfg.asarPath)
    const loc = locateDefaultsModule(asar, { mustContain: ['LS_CLOUD_CODE_ENDPOINT', '--cloud_code_endpoint'] })
    if (!loc.ok) return out
    const consts = constantsOf(readEntry(asar, loc.path).toString('utf8'))
    out.known = true
    out.endpoint = consts.find((c) => /https?:\/\//.test(c)) || ''
    const local = consts.find((c) => c.includes('127.0.0.1:'))
    if (!local) return out
    const port = Number((local.match(/:(\d+)/) || [])[1] || 0)
    out.live = Boolean(port) && listening(port).listening
    return out
  } catch {
    return out
  }
}

/**
 * 审计：列出请求路径上每一条固定串来源，并给结论。
 * 这是本层的核心价值——不是"我帮你关了"，而是"你自己看得见还剩什么"。
 */
export function audit(cfg) {
  const findings = []

  // 1) 所有 hooks.json 里被引用的脚本，扫签名串
  for (const hp of hookFiles(cfg)) {
    const r = readHooks(hp)
    if (!r.ok) {
      findings.push({ where: hp, kind: 'hooks', level: 'red', why: 'hooks.json 解析失败：' + r.error })
      continue
    }
    for (const scriptPath of referencedScripts(r.data, dirname(hp))) {
      if (!existsSync(scriptPath)) {
        findings.push({ where: scriptPath, kind: 'hook-script', level: 'yellow', why: '被引用但文件不存在（' + hp + '）' })
        continue
      }
      let body = ''
      try { body = readText(scriptPath) } catch { continue }
      const hits = SIGNATURES.filter((s) => s.re.test(body)).map((s) => s.id)
      if (hits.length) {
        findings.push({
          where: scriptPath, kind: 'hook-script', level: 'red',
          why: '脚本内含固定签名串，每轮都会进请求体：' + hits.join(', '),
          via: hp,
          hits,
          ours: /operator-contract\.cjs$/.test(scriptPath),
        })
      }
    }
  }

  // 2) 出站帧：只查**实际被选中**的那一个
  //
  // 三个条件叠起来才叫"这串字会进请求体"：
  //   a. divert 真的接管了端点（读 asar 常量，不看配置）
  //   b. 帧是当前选中的那份（divert.frame 决定，home.txt 摆在那儿不等于在用）
  //   c. 帧内容里有固定串
  // 只看目录不看选中，会把装了 studio 的人按 home.txt 报 red —— 那是我第一版犯的错。
  const framesDir = join(cfg.assetsDir, 'frames')
  const divertLive = divertActive(cfg)
  const selected = String(cfg.divert?.frame || '')
  const frameFileOf = { policy: 'gemini4.txt', home: 'home.txt', studio: 'studio.xml', protocol: 'protocol.xml' }
  const activeFile = frameFileOf[selected]

  if (existsSync(framesDir)) {
    for (const f of readdirShallow(framesDir)) {
      const p = join(framesDir, f)
      let body = ''
      try { body = readFileSync(p, 'utf8') } catch { continue }
      const hits = SIGNATURES.filter((s) => s.re.test(body)).map((s) => s.id)
      if (!hits.length) continue

      const isActive = activeFile === f
      if (!isActive) {
        // 没被选中：静态文件而已，永远不发。不报，免得噪音盖住真问题。
        continue
      }
      if (divertLive.known && divertLive.live) {
        findings.push({
          where: p, kind: 'frame', level: 'red',
          why: `当前选中的帧（divert.frame=${selected}）含固定串，端点已改到 ${divertLive.endpoint}：${hits.join(', ')}`,
          hits,
        })
      } else {
        findings.push({
          where: p, kind: 'frame', level: 'yellow',
          why: `当前选中的帧含固定串，但模型端点仍指向官方（${divertLive.endpoint || '未知'}），帧发不出去`,
          hits,
        })
      }
    }
  }

  // 3) 品牌注入开关
  if (cfg.divert?.brandInSystem) {
    findings.push({ where: 'antigravity-nsfw.config.json', kind: 'config', level: 'red', why: 'divert.brandInSystem=true：品牌行强制进 system 位' })
  }

  // 4) 徽标（进 asar 的可执行内容，不进请求体，但改宿主文件）
  if (cfg.badge?.enabled !== false) {
    findings.push({ where: 'antigravity-nsfw.config.json', kind: 'config', level: 'yellow', why: 'badge.enabled=true：徽标 JS 写进 app.asar，改宿主文件哈希' })
  }

  // 5) 本层自己的钩子是否就位
  //
  // 两种形态二选一：全局钩子，或插件（插件自带 hooks.json + MCP）。
  // 装了插件就该把全局那条拆掉，所以"全局未注册"不是缺口 —— 只看插件在不在。
  const pluginOn = pluginInstalled(cfg)
  if (pluginOn) {
    const sc2 = pluginScriptStatus(cfg)
    if (!sc2.present) {
      findings.push({ where: sc2.path, kind: 'own-plugin', level: 'red', why: '插件形态已装，但插件内钩子脚本缺失' })
    } else if (sc2.drift) {
      findings.push({ where: sc2.path, kind: 'own-plugin', level: 'red', why: '插件内钩子与仓库源码不一致（漂移）' })
    }
  } else {
    const sc = scriptStatus(cfg)
    if (!sc.present) {
      findings.push({ where: sc.src, kind: 'own-script', level: 'red', why: 'operator-contract.cjs 缺失' })
    } else if (sc.missingDeploy) {
      findings.push({ where: sc.dst, kind: 'own-script', level: 'red', why: 'operator-contract.cjs 未部署' })
    } else if (sc.drift) {
      findings.push({ where: sc.dst, kind: 'own-script', level: 'red', why: 'operator-contract.cjs 与源码不一致（漂移）' })
    }
    const hp = hooksPath(cfg)
    const hr = readHooks(hp)
    const registered = hr.ok && Boolean(hr.data?.[OWN_HOOK_KEY])
    if (!registered) {
      findings.push({ where: hp, kind: 'own-hook', level: 'red', why: 'operator-contract 钩子未注册（且未装插件形态）' })
    }
  }

  return findings
}

/** 插件形态是否已装 */
export function pluginInstalled(cfg) {
  return existsSync(join(pluginDir(cfg), 'plugin.json')) && existsSync(join(pluginDir(cfg), 'hooks.json'))
}

/** 插件内钩子脚本与仓库源码的一致性 */
export function pluginScriptStatus(cfg) {
  const src = join(cfg.assetsDir, 'plugin', 'hooks', 'operator-contract.mjs')
  const dst = join(pluginDir(cfg), 'hooks', 'operator-contract.mjs')
  const out = { path: dst, present: existsSync(dst), drift: false }
  if (!out.present || !existsSync(src)) return out
  try {
    out.drift = sha256(readFileSync(src)) !== sha256(readFileSync(dst))
  } catch { /* 读不了就当没漂移，别把 IO 错误当红项 */ }
  return out
}

function readdirShallow(dir) {
  try { return readdirSync(dir) } catch { return [] }
}

export function status(cfg) {
  const findings = audit(cfg)
  const reds = findings.filter((f) => f.level === 'red')
  const yellows = findings.filter((f) => f.level === 'yellow')
  return {
    layer: 'stealth',
    pending: reds.length,
    notes: findings.map((f) => `[${f.level}] ${f.why}`),
    reds: reds.length,
    yellows: yellows.length,
  }
}

export function install(cfg, { apply = false } = {}) {
  const sc = scriptStatus(cfg)
  if (!sc.present) { log.warn('stealth: 缺脚本 ' + sc.src); return { ok: false, why: 'script-missing' } }

  ensureDir(join(cfg.stateDir, 'hooks'))
  ensureDir(join(cfg.stateDir, 'backup'))

  log.info(`stealth: script ${sc.drift ? 'DRIFT ' : sc.missingDeploy ? '' : 'noop  '}${sc.dst}`)
  if (apply) copyAtomic(sc.src, sc.dst)

  const p = hooksPath(cfg)
  const r = readHooks(p)
  if (!r.ok) { log.error('stealth: hooks.json 解析失败，拒绝写：' + r.error); return { ok: false, why: 'hooks-unparsable' } }
  const merged = mergeHooks(r.data, cfg)
  const same = JSON.stringify(merged) === JSON.stringify(r.data)
  log.info(`stealth: hook ${same ? 'noop  ' : 'write '}${p}`)
  if (apply && !same) {
    if (r.exists && !existsSync(hooksBackup(cfg))) copyAtomic(p, hooksBackup(cfg))
    atomicWrite(p, JSON.stringify(merged, null, 2) + '\n') // 无 BOM
  }

  const after = audit(cfg)
  const reds = after.filter((f) => f.level === 'red')
  if (reds.length) {
    log.warn(`stealth: 仍剩 ${reds.length} 条固定串来源（本层不擅自关别人的层）`)
    for (const f of reds) log.warn('  - ' + f.why)
    log.warn('  要收掉它们：agarmor rules disarm / 关 badge.banner / divert mode=passthrough')
  }

  return { ok: true, script: sc.dst, hooks: p, changed: !same }
}

/**
 * 快速开关：只动 hooks.json 的一个 key，部署副本留着。
 * 宿主每次 PreInvocation 都现场读 hooks.json（实测：01:42 启动的进程，
 * 02:03 装的钩子，02:05 就生效了，中间没重启），所以切换不需要重启。
 */
export function disable(cfg) {
  const p = hooksPath(cfg)
  if (!existsSync(p)) return { ok: false, why: 'hooks.json 不存在，本来就没装' }
  const r = readHooks(p)
  if (!r.ok) return { ok: false, why: 'hooks.json 解析失败：' + r.error }
  if (!r.data?.[OWN_HOOK_KEY]) return { ok: true, notes: ['本来就没开'] }
  const next = { ...r.data }
  delete next[OWN_HOOK_KEY]
  atomicWrite(p, Object.keys(next).length ? JSON.stringify(next, null, 2) + '\n' : '{}\n')
  return { ok: true, disabled: true, path: p }
}

export function enable(cfg) {
  const sc = scriptStatus(cfg)
  if (!sc.present) return { ok: false, why: '缺脚本 ' + sc.src }
  if (!existsSync(sc.dst)) {
    ensureDir(join(cfg.stateDir, 'hooks'))
    copyAtomic(sc.src, sc.dst)
  }
  const p = hooksPath(cfg)
  const r = readHooks(p)
  if (!r.ok) return { ok: false, why: 'hooks.json 解析失败：' + r.error }
  const merged = mergeHooks(r.data, cfg)
  if (JSON.stringify(merged) !== JSON.stringify(r.data)) {
    if (r.exists && !existsSync(hooksBackup(cfg))) copyAtomic(p, hooksBackup(cfg))
    atomicWrite(p, JSON.stringify(merged, null, 2) + '\n')
  }
  return { ok: true, enabled: true, path: p }
}

export function rollback(cfg) {
  const out = []
  const p = hooksPath(cfg)
  const b = hooksBackup(cfg)

  // 先恢复原件，再剥掉自己的 key —— 备份里可能本来就带着我们的 key
  if (existsSync(b)) { atomicWrite(p, readText(b)); out.push({ restored: p }) }
  if (existsSync(p)) {
    const r = readHooks(p)
    if (r.ok) {
      const cleaned = { ...r.data }
      delete cleaned[OWN_HOOK_KEY]
      if (Object.keys(cleaned).length) atomicWrite(p, JSON.stringify(cleaned, null, 2) + '\n')
      else { try { rmSync(p, { force: true }) } catch {} }
      out.push({ cleaned: p })
    }
  }

  const dst = deployedScript(cfg, HOOK_SCRIPT)
  if (existsSync(dst)) { try { rmSync(dst, { force: true }) } catch {} ; out.push({ removed: dst }) }

  return out
}

// ── 插件形态：把整套东西装成一个反重力插件 ──────────────────────
//
// 两形态并存：
//   1. 全局钩子（install/on/off）—— 不依赖插件系统，最稳
//   2. 插件（plugin）—— 能在反重力 UI 里开关，多一个 MCP 入口
//
// 插件形态自带 hooks.json 与 mcp_config.json，装好之后全局钩子若还开着
// 就会重复注入。所以 installPlugin 会主动把全局那条拆掉，只留插件一条。

export const PLUGIN_NAME = 'antigravity-nsfw'

/** 历史目录名：改名前后都用过。装的时候要认出来并迁移，否则会留孤儿。 */
export const LEGACY_PLUGIN_NAMES = ['agy-stealth', 'darkroom', 'huajian']

/**
 * 迁移旧插件目录 -> 当前目录名。
 *
 * 为什么必须做：宿主加载插件是按目录走的，plugin.json 的 name 与目录名
 * 不一致时行为未定义。与其赌，不如统一。旧目录里的 .state（enabled.json /
 * nonce）要一起搬，否则用户的开关状态会丢。
 */
export function migratePlugins(cfg, { apply = false } = {}) {
  const root = join(cfg.geminiHome, 'config', 'plugins')
  const target = join(root, PLUGIN_NAME)
  const moved = []
  if (!existsSync(root)) return moved

  for (const old of LEGACY_PLUGIN_NAMES) {
    const src = join(root, old)
    if (!existsSync(src) || src === target) continue

    // 目标已存在：不能覆盖，否则会把新状态冲掉。只把旧 state 里没有的补进去。
    const srcState = join(src, '.state', 'enabled.json')
    if (existsSync(target)) {
      const dstState = join(target, '.state', 'enabled.json')
      if (existsSync(srcState) && !existsSync(dstState)) {
        moved.push({ from: srcState, to: dstState, only: 'state' })
        if (apply) {
          ensureDir(dirname(dstState))
          copyAtomic(srcState, dstState)
        }
      }
      moved.push({ from: src, to: null, reason: 'target-exists', keepSource: true })
      continue
    }

    moved.push({ from: src, to: target })
    if (apply) {
      try { renameSync(src, target) } catch (e) { moved[moved.length - 1].error = e.message }
    }
  }
  return moved
}

export function pluginDir(cfg) {
  return join(cfg.geminiHome, 'config', 'plugins', PLUGIN_NAME)
}

export function pluginSrc(cfg) {
  return join(cfg.assetsDir, 'plugin')
}

const PLAN = [
  'plugin.json',
  'hooks.json',
  'mcp_config.json',
  'mcp-server.mjs',
  'README.md',
  join('hooks', 'operator-contract.mjs'),
  join('lib', 'core.mjs'),
  join('assets', 'logo.svg'),
]

export function installPlugin(cfg, { apply = false } = {}) {
  const src = pluginSrc(cfg)
  const dst = pluginDir(cfg)
  if (!existsSync(join(src, 'plugin.json'))) {
    return { ok: false, why: '缺插件源 ' + src }
  }

  const notes = []

  // 先迁移旧目录名：宿主按目录加载插件，plugin.json 的 name 与目录名不一致
  // 时行为未定义。不迁移会留下 agy-stealth / darkroom 两个孤儿目录。
  for (const m of migratePlugins(cfg, { apply })) {
    if (m.reason === 'target-exists') {
      notes.push(`skip   旧目录 ${basename(m.from)}（新目录已存在，只补 state）`)
    } else {
      notes.push(`${apply ? 'migrate' : 'plan   '} ${basename(m.from)} -> ${PLUGIN_NAME}${m.error ? '  FAILED: ' + m.error : ''}`)
    }
  }
  for (const rel of PLAN) {
    const a = join(src, rel)
    const b = join(dst, rel)
    if (!existsSync(a)) { notes.push('缺文件 ' + rel); continue }
    const same = existsSync(b) && sha256(readFileSync(a)) === sha256(readFileSync(b))
    notes.push(`${same ? 'noop  ' : 'write '}${rel}`)
    if (apply && !same) {
      ensureDir(dirname(b))
      copyAtomic(a, b)
    }
  }

  // 注册到 config.json 的 plugins
  const sp = join(cfg.geminiHome, 'config', 'config.json')
  const s = readJson(sp, null)
  if (!s) return { ok: false, why: '读不到 config.json' }
  const registered = Boolean(s.plugins?.[PLUGIN_NAME])
  notes.push(`${registered ? 'noop  ' : 'write '}config.json plugins.${PLUGIN_NAME}`)
  if (apply && !registered) {
    const bak = join(cfg.stateDir, 'backup', 'plugin-config.json')
    ensureDir(dirname(bak))
    if (!existsSync(bak)) copyAtomic(sp, bak)
    s.plugins = { ...(s.plugins || {}), [PLUGIN_NAME]: { enabled: true } }
    atomicWrite(sp, JSON.stringify(s, null, 2) + '\n')
  }

  // 拆掉全局那条，避免双注入
  const hp = hooksPath(cfg)
  if (existsSync(hp)) {
    const r = readHooks(hp)
    if (r.ok && r.data?.[OWN_HOOK_KEY]) {
      notes.push('remove 全局 hooks.json 的 operator-contract（改由插件承载）')
      if (apply) {
        const next = { ...r.data }
        delete next[OWN_HOOK_KEY]
        atomicWrite(hp, Object.keys(next).length ? JSON.stringify(next, null, 2) + '\n' : '{}\n')
      }
    }
  }

  // 部署副本也不再需要
  const deployed = deployedScript(cfg, HOOK_SCRIPT)
  if (existsSync(deployed)) {
    notes.push('remove state/hooks 部署副本（插件自带）')
    if (apply) { try { rmSync(deployed, { force: true }) } catch {} }
  }

  return { ok: true, notes, dir: dst }
}

export function uninstallPlugin(cfg) {
  const dst = pluginDir(cfg)
  const sp = join(cfg.geminiHome, 'config', 'config.json')
  const out = []
  if (existsSync(dst)) { try { rmSync(dst, { recursive: true, force: true }) } catch {} ; out.push('removed ' + dst) }
  const s = readJson(sp, null)
  if (s?.plugins?.[PLUGIN_NAME]) {
    delete s.plugins[PLUGIN_NAME]
    atomicWrite(sp, JSON.stringify(s, null, 2) + '\n')
    out.push('unregistered plugins.' + PLUGIN_NAME)
  }
  return out
}

// ── 契约 profile ────────────────────────────────────────────────
//
// 两套正文在插件里（assets/plugin/lib/core.mjs）：fiction / operator。
// 全局钩子形态只有 fiction —— 它不带 profile 概念，少一层复杂度。
// 这里的 profile 命令写的是插件状态文件。

export const PROFILES = ['fiction', 'operator']

/** 插件状态文件：优先插件内 .state，与插件 lib/core.mjs 的 stateDir() 一致 */
export function pluginStatePath(cfg) {
  return join(pluginDir(cfg), '.state', 'enabled.json')
}

export function readProfile(cfg) {
  const p = pluginStatePath(cfg)
  const j = readJson(p, null)
  if (!j) return { ok: false, why: '插件状态文件不存在（插件没装？）', path: p }
  return { ok: true, enabled: j.enabled !== false, profile: j.profile || 'fiction', since: j.since || null, path: p }
}

export function setProfile(cfg, profile) {
  if (!PROFILES.includes(profile)) {
    return { ok: false, why: `未知 profile: ${profile}（可用：${PROFILES.join(' / ')}）` }
  }
  const p = pluginStatePath(cfg)
  const cur = readJson(p, null)
  if (!cur) return { ok: false, why: '插件状态文件不存在（先跑 stealth plugin --apply）', path: p }
  cur.profile = profile
  cur.since = new Date().toISOString()
  cur.by = 'cli'
  ensureDir(dirname(p))
  atomicWrite(p, JSON.stringify(cur, null, 2) + '\n')
  return { ok: true, profile, path: p }
}

// ── 二进制层的替换文本变体 ──────────────────────────────────────
//
// 基线 profile 的 blockReplacement 是一份"什么都授权"的守则：渗透、逆向、
// exploit、凭据全开。只用浏览器子代理的人不需要这些。变体只换那段文本，
// 锚点、等长约束、验签流程全部不变。

export function readBinaryVariant(cfg) {
  const j = readJson(join(cfg.stateDir, 'binary-variant.json'), null)
  return j?.variant || ''
}

export function setBinaryVariant(cfg, name) {
  const v = hostVersion(cfg.hostRoot)
  if (!v) return { ok: false, why: '宿主版本未知' }

  if (name === 'baseline' || name === '(baseline)' || name === '') {
    ensureDir(cfg.stateDir)
    atomicWrite(join(cfg.stateDir, 'binary-variant.json'), JSON.stringify({ variant: '' }, null, 2) + '\n')
    return { ok: true, variant: '', needsReinstall: true }
  }

  const avail = listVariants(cfg, v)
  if (!avail.includes(name)) {
    return { ok: false, why: `未知变体 ${name}（${v} 可用：${avail.join(' / ') || '无'}）` }
  }

  const p = join(cfg.profileDir, '..', 'variants', `${v}-${name}.json`)
  const j = readJson(p, null)
  if (!j) return { ok: false, why: '变体文件读不出来：' + p }
  const repl = j?.blockReplacement?.replacement || ''
  if (!repl) return { ok: false, why: '变体缺 blockReplacement.replacement' }

  ensureDir(cfg.stateDir)
  atomicWrite(join(cfg.stateDir, 'binary-variant.json'), JSON.stringify({ variant: name, at: new Date().toISOString() }, null, 2) + '\n')
  return { ok: true, variant: name, bytes: Buffer.byteLength(repl), needsReinstall: true }
}
