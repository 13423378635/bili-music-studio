@echo off
chcp 65001 >nul
title BiliMusic Studio · 电脑版
cd /d "%~dp0"
set "PY=python"
where python >nul 2>nul || set "PY=%USERPROFILE%\.workbuddy\binaries\python\versions\3.13.12\python.exe"
echo  正在启动电脑版，独立窗口马上弹出…
echo  用完后按 Ctrl+C 或关闭本窗口即可。
"%PY%" app.py --desktop
pause
