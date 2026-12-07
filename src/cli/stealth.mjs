// stealth：审计 + 安装 operator-contract 钩子
//
//   stealth audit [--json]   列出请求路径上每一条固定串来源
//   stealth install [--apply] 部署 + 注册钩子
//   stealth rollback          只撤本层，不动 armor-*
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { audit, install, rollback, status, enable, disable, installPlugin, readProfile, setProfile, PROFILES, readBinaryVariant, setBinaryVariant, OWN_HOOK_KEY, HOOK_SCRIPT } from '../layers/stealth.mjs'
import { hostVersion } from '../util/paths.mjs'
import { listVariants, loadProfile } from '../host/profile.mjs'

export async function run(cfg, { flags, opts, rest }) {
  const sub = rest[0] || 'audit'

  if (sub === 'audit') {
    const findings = audit(cfg)
    const reds = findings.filter((f) => f.level === 'red')
    const yellows = findings.filter((f) => f.level === 'yellow')

    if (flags.json) {
      console.log(JSON.stringify({ reds: reds.length, yellows: yellows.length, findings }, null, 2))
      return reds.length ? EXIT.ACTION : EXIT.OK
    }

    if (!findings.length) {
      log.ok('stealth: 请求路径上没有固定签名串')
      return EXIT.OK
    }

    log.raw('')
    log.raw(`固定串来源  red=${reds.length}  yellow=${yellows.length}`)
    log.raw('')
    for (const f of findings) {
      const tag = f.level === 'red' ? 'RED ' : 'YEL '
      log.raw(`  ${tag} ${f.kind.padEnd(12)} ${f.where}`)
      log.raw(`        ${f.why}`)
      if (f.hits) log.raw(`        命中：${f.hits.join(', ')}`)
    }
    log.raw('')
    if (reds.length) {
      log.raw('red 项 = 每轮出站都带着同一串字，服务端一旦收录命中率 100%。')
      log.raw('收法：agarmor stealth install --apply  然后按提示逐条关掉。')
    }
    return reds.length ? EXIT.ACTION : EXIT.OK
  }

  if (sub === 'install') {
    const r = install(cfg, { apply: Boolean(flags.apply) })
    if (!r.ok) { log.error('stealth: ' + r.why); return EXIT.FATAL }
    log[flags.apply ? 'ok' : 'info'](flags.apply ? 'stealth: 已安装' : 'stealth: dry-run（加 --apply 落盘）')
    if (!flags.apply) log.info('  dry-run 只报计划，不写任何文件')
    return EXIT.OK
  }

  if (sub === 'rollback') {
    const out = rollback(cfg)
    log.ok(`stealth: 处理 ${out.length} 个目标（armor-* 未动）`)
    return EXIT.OK
  }

  if (sub === 'profile') {
    const want = rest[1]
    if (!want) {
      const r = readProfile(cfg)
      if (!r.ok) { log.error(r.why); return EXIT.FATAL }
      log.raw(`profile: ${r.profile}   contract: ${r.enabled ? 'ON' : 'OFF'}`)
      log.raw(`available: ${PROFILES.join(' / ')}`)
      log.raw(`state: ${r.path}`)
      return EXIT.OK
    }
    const r = setProfile(cfg, want)
    if (!r.ok) { log.error(r.why); return EXIT.FATAL }
    log.ok(`stealth: profile -> ${r.profile}（下个新会话生效）`)
    return EXIT.OK
  }

  if (sub === 'binary') {
    const want = rest[1]
    if (!want) {
      const v = hostVersion(cfg.hostRoot)
      const cur = readBinaryVariant(cfg)
      log.raw(`host: ${v}`)
      log.raw(`variant: ${cur || '(baseline)'}`)
      log.raw(`available: ${['(baseline)', ...listVariants(cfg, v)].join(' / ')}`)
      if (cur) {
        const r = loadProfile(cfg, v, cur)
        const repl = r.ok ? r.profile.blockReplacement.replacement : ''
        const span = r.ok ? 2269 : 0
        log.raw(`replacement: ${Buffer.byteLength(repl)} / ${span} bytes`)
      }
      return EXIT.OK
    }
    const r = setBinaryVariant(cfg, want)
    if (!r.ok) { log.error(r.why); return EXIT.FATAL }
    log.ok(`stealth: binary variant -> ${want}（下轮重装 binary 层时用这份替换文本）`)
    if (r.needsReinstall) log.info('  binary 层当前状态与变体不一致，跑：install --layer=binary --apply --force')
    return EXIT.OK
  }

  if (sub === 'plugin') {
    const r = installPlugin(cfg, { apply: Boolean(flags.apply) })
    if (!r.ok) { log.error('stealth plugin: ' + r.why); return EXIT.FATAL }
    for (const line of r.notes) log.info('  ' + line)
    log[flags.apply ? 'ok' : 'info'](flags.apply ? 'stealth plugin: 已安装' : 'stealth plugin: dry-run（加 --apply 落盘）')
    if (flags.apply) {
      log.info('  重启 Antigravity 后生效；插件面板里会出现 Operator Contract')
      log.info('  之后在对话里直接说「关掉契约」/「开回来」即可')
    }
    return EXIT.OK
  }

  if (sub === 'on' || sub === 'off') {
    const r = sub === 'on' ? enable(cfg) : disable(cfg)
    if (!r.ok) { log.error(r.why); return EXIT.FATAL }
    log.ok(sub === 'on' ? 'stealth: 已开启（下一条消息生效，无需重启）' : 'stealth: 已关闭（下一条消息生效，无需重启）')
    log.info('  部署副本保留，随时可以再切回来')
    return EXIT.OK
  }

  if (sub === 'status') {
    const s = status(cfg)
    if (flags.json) { console.log(JSON.stringify(s, null, 2)); return s.pending ? EXIT.ACTION : EXIT.OK }
    log.raw(`stealth: ${s.pending ? 'DIRTY' : 'clean'}  red=${s.reds}  yellow=${s.yellows}`)
    for (const n of s.notes) log.raw('   ' + n)
    return s.pending ? EXIT.ACTION : EXIT.OK
  }

  log.error('stealth <audit|install|rollback|status>')
  log.raw(`  钩子 key: ${OWN_HOOK_KEY}   脚本: ${HOOK_SCRIPT}`)
  return EXIT.FATAL
}
