# 此城有案 City Mystery —— 一键预览启动脚本（由 启动预览.cmd 调用）
# 作用：自动起本地服务器（http://localhost:8791/）并打开浏览器，规避 file:// 双击导致的高德报错。
$ErrorActionPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host "============================================"
Write-Host "  此城有案 City Mystery  一键预览"
Write-Host "============================================"
Write-Host ""

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "[错误] 未检测到 Node.js，请先安装 Node 18+ 再运行。"
  Write-Host "       下载地址 https://nodejs.org/"
  Read-Host "按回车键退出"
  exit 1
}

$listening = Get-NetTCPConnection -LocalPort 8791 -State Listen -ErrorAction SilentlyContinue
if ($listening) {
  Write-Host "[跳过] 预览服务器已在运行（端口 8791）。"
} else {
  Write-Host "[启动] 本地服务器 http://localhost:8791/ ..."
  Start-Process -FilePath "node" -ArgumentList @("scripts/serve.mjs", "--dir", "output", "--port", "8791") -WorkingDirectory $root
  $ready = $false
  for ($i = 0; $i -lt 12; $i++) {
    Start-Sleep -Seconds 1
    if (Get-NetTCPConnection -LocalPort 8791 -State Listen -ErrorAction SilentlyContinue) { $ready = $true; break }
  }
  if (-not $ready) { Write-Host "[警告] 服务器启动较慢，仍尝试打开浏览器。" }
}

Write-Host "[打开] 浏览器 http://localhost:8791/"
Start-Process "http://localhost:8791/"
Write-Host ""
Write-Host "完成。地图若未显示，请确认高德 JS Key 域名白名单已包含 localhost。"
Write-Host "注意：请勿直接双击 output 目录里的 index.html（file:// 会被高德拒绝），始终用本启动器。"
Start-Sleep -Seconds 3
