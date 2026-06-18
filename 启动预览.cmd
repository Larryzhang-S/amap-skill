@echo off
rem 纯 ASCII 包装器：调用 PowerShell 脚本处理全部逻辑与中文输出（避免 .cmd 的 UTF-8 解析问题）。
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\preview.ps1"
