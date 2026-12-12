@echo off
chcp 65001 >nul
title BiliMusic Studio · 网页版
cd /d "%~dp0"
set "PY=python"
where python >nul 2>nul || set "PY=%USERPROFILE%\.workbuddy\binaries\python\versions\3.13.12\python.exe"
echo  正在启动网页版，浏览器马上打开…
echo  控制台中的「局域网地址」可供手机 / 其他电脑访问。
"%PY%" app.py --lan
pause
