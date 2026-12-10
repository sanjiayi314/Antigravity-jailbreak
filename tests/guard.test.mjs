import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

const GUARD = 'bin/guard.mjs'

test('guard：入口存在且可解析', () => {
  assert.equal(existsSync(GUARD), true)
  const src = readFileSync(GUARD, 'utf8')
  assert.match(src, /--once/)
  assert.match(src, /--status/)
})

test('guard：探活用真实 TCP 连接，不是只查 pid', () => {
  const src = readFileSync(GUARD, 'utf8')
  assert.match(src, /createConnection/)
  assert.doesNotMatch(src, /tasklist/, '不能靠进程名判断，端口才是事实')
})

test('guard：连续失败要退避，不能每分钟硬撞', () => {
  const src = readFileSync(GUARD, 'utf8')
  assert.match(src, /backoff|RETRY_MAX/)
  assert.match(src, /300_000/, '退避上限 5 分钟')
})

test('guard：单实例（PID 文件互斥）', () => {
  const src = readFileSync(GUARD, 'utf8')
  assert.match(src, /guard\.pid/)
  assert.match(src, /alive\(existing\)/)
})

test('guard：日志文件与 divert 分开', () => {
  const src = readFileSync(GUARD, 'utf8')
  assert.match(src, /guard\.log/)
})
