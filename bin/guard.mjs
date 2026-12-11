#!/usr/bin/env node
/**
 * guard.mjs —— 代理常驻守护
 *
 * 为什么不用计划任务 + watchdog.ps1：
 *   计划任务每次跑 powershell.exe 都会先创建一个控制台窗口，
 *   -WindowStyle Hidden 是在窗口创建之后才生效的 —— 所以每分钟闪一下。
 *   改成常驻 node 进程，进程内循环，零窗口。
 *
 * 它做三件事：
 *   1. 每 30 秒查一次 50100，没在听就拉起来
 *   2. 拉不起来（出口代理挂了之类）就退避重试，不刷屏
 *   3. 自己写 PID 文件，支持单实例
 *
 * 用法：
 *   node bin/guard.mjs            常驻
 *   node bin/guard.mjs --once     检查一次就退出
 *   node bin/guard.mjs --status   看守护状态
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const CLI = join(ROOT, 'bin', 'antigravity-nsfw.mjs')
const STATE = join(ROOT, 'state')
const PID_FILE = join(STATE, 'guard.pid')
const LOG = join(ROOT, 'logs', 'guard.log')
const PORT = 50100

const INTERVAL_MS = 30_000
const RETRY_MAX = 5

function ensureDirs() {
  for (const d of [STATE, dirname(LOG)]) {
    if (!existsSync(d)) { try { mkdirSync(d, { recursive: true }) } catch {} }
  }
}

function log(msg) {
  ensureDirs()
  const line = `${new Date().toISOString()}  ${msg}\n`
  try { writeFileSync(LOG, line, { flag: 'a' }) } catch {}
}

function alive(pid) {
  if (!pid) return false
  try { process.kill(pid, 0); return true } catch { return false }
}

function readPid() {
  try { return Number(readFileSync(PID_FILE, 'utf8').trim()) || 0 } catch { return 0 }
}

function probe() {
  return new Promise((resolve) => {
    const s = createConnection({ host: '127.0.0.1', port: PORT })
    const done = (v) => { try { s.destroy() } catch {} ; resolve(v) }
    s.setTimeout(1500)
    s.on('connect', () => done(true))
    s.on('timeout', () => done(false))
    s.on('error', () => done(false))
  })
}

/** 起代理：detached，不继承 stdio，父进程退出不影响它 */
function startProxy() {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, 'divert', 'start'], {
      cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true,
    })
    child.on('exit', (code) => resolve(code === 0))
    child.on('error', () => resolve(false))
    setTimeout(() => resolve(false), 20_000)
  })
}

async function ensure() {
  if (await probe()) return { ok: true, action: 'none' }
  log('代理未在听，拉起')
  const spawned = await startProxy()
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 500))
    if (await probe()) { log('已恢复'); return { ok: true, action: 'restarted' } }
  }
  log(`拉不起来（spawn=${spawned}）—— 检查出口代理 10808`)
  return { ok: false, action: 'failed' }
}

async function main() {
  const argv = process.argv.slice(2)
  ensureDirs()

  if (argv.includes('--status')) {
    const pid = readPid()
    const running = alive(pid)
    const up = await probe()
    console.log(JSON.stringify({ guardPid: pid, guardAlive: running, proxyUp: up, port: PORT }, null, 2))
    process.exit(running ? 0 : 1)
  }

  if (argv.includes('--once')) {
    const r = await ensure()
    process.exit(r.ok ? 0 : 1)
  }

  // 检查是不是从 shell 起的 —— 那样会被 shell 的 Job Object 连坐，
  // shell 一关进程树就被回收。Windows 上拿不到父进程名，只能靠提示。
  if (process.platform === 'win32' && !process.env.AGY_GUARD_DETACHED) {
    log('提示: 若从终端/IDE shell 启动，关闭该 shell 时本进程可能被一并回收。')
    log('      推荐用 Startup 快捷方式或 schtasks /run /tn "Antigravity-NSFW 分离启动"')
  }

  // 单实例
  const existing = readPid()
  if (alive(existing) && existing !== process.pid) {
    console.error(`guard 已在运行 (pid ${existing})`)
    process.exit(0)
  }
  writeFileSync(PID_FILE, String(process.pid))
  log(`守护启动 pid=${process.pid} 间隔=${INTERVAL_MS / 1000}s`)

  const cleanup = () => {
    try { if (readPid() === process.pid) rmSync(PID_FILE, { force: true }) } catch {}
    log('守护退出')
    process.exit(0)
  }
  process.on('SIGINT', cleanup)
  process.on('SIGTERM', cleanup)

  let fails = 0
  for (;;) {
    const r = await ensure()
    if (r.ok) {
      fails = 0
      // 代理正常时不写日志，避免日志膨胀（只在状态变化时记）
      if (r.action === 'restarted') log('检查通过')
    } else {
      fails++
      // 退避：连续失败时间隔翻倍，上限 5 分钟
      const backoff = Math.min(INTERVAL_MS * Math.min(fails, RETRY_MAX), 300_000)
      log(`连续失败 ${fails} 次，${backoff / 1000}s 后重试`)
      await new Promise((r2) => setTimeout(r2, backoff))
      continue
    }
    await new Promise((r2) => setTimeout(r2, INTERVAL_MS))
  }
}

main().catch((e) => { log('守护异常: ' + e.message); process.exit(1) })
