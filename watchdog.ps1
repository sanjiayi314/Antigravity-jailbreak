# Antigravity-NSFW · 代理守护
#
# asar 改道之后端点指向 127.0.0.1:50100，这个端口上是我们的代理进程。
# 代理是普通进程 —— 机器重启、崩溃、被误杀，它就没了；但 asar 里那个
# 地址还在。于是反重力整个不能用：
#
#   dial tcp 127.0.0.1:50100: connectex: No connection could be made...
#
# 这个脚本就是定期确认它还在，不在就拉起来。
#
# 用法：
#   powershell -NoProfile -ExecutionPolicy Bypass -File watchdog.ps1          # 常驻，每分钟
#   powershell -NoProfile -ExecutionPolicy Bypass -File watchdog.ps1 -Once    # 只检查一次

param(
  [switch]$Once,
  [int]$IntervalSeconds = 60
)

$ErrorActionPreference = 'SilentlyContinue'
$Kit = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$Cli = Join-Path $Kit 'bin\antigravity-nsfw.mjs'
$Log = Join-Path $Kit 'logs\watchdog.log'

function Write-Log([string]$Msg) {
  $dir = Split-Path $Log
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force $dir | Out-Null }
  # 明确 UTF-8 无 BOM：默认 Add-Content 在 5.1 上写 UTF-16，日志会变乱码
  $line = "$(Get-Date -Format s)  $Msg`r`n"
  [System.IO.File]::AppendAllText($Log, $line, (New-Object System.Text.UTF8Encoding($false)))
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Log 'node 不可用，退出'; exit 0 }
if (-not (Test-Path $Cli)) { Write-Log "入口不存在: $Cli"; exit 0 }

function Test-ProxyAlive {
  $st = & node $Cli divert status --json 2>$null | Out-String
  return $st -match '"listening":\s*true'
}

function Ensure-Proxy {
  if (Test-ProxyAlive) { return $true }

  Write-Log '代理未在跑，拉起'
  # 不要用 *>> $Log —— PowerShell 5.1 的重定向写 UTF-16，和 Write-Log 的
  # UTF-8 混在一个文件里，日志就成乱码了。抓输出再自己写。
  $out = & node $Cli divert start 2>&1 | Out-String
  foreach ($line in ($out -split "`r?`n")) {
    if ($line.Trim()) { Write-Log ('  ' + $line.Trim()) }
  }

  for ($i = 0; $i -lt 12; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-ProxyAlive) { Write-Log '已恢复'; return $true }
  }
  Write-Log '拉不起来 —— 检查出口代理 10808 是否存活'
  return $false
}

if ($Once) {
  $ok = Ensure-Proxy
  if (-not $ok) { exit 1 }
  Write-Log '检查通过'
  exit 0
}

Write-Log "守护启动，间隔 ${IntervalSeconds}s"
while ($true) {
  Ensure-Proxy | Out-Null
  Start-Sleep -Seconds $IntervalSeconds
}
