@echo off
chcp 65001 >nul
title BiliMusic Studio · 安装长期保活
cd /d "%~dp0"
echo  正在配置：登录自启 + 每 5 分钟健康检查（掉线自动重启）
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-keepalive.ps1"
echo.
pause
