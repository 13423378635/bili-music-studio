@echo off
chcp 65001 >nul
title BiliMusic Studio
cd /d "%~dp0"
set "PY=python"
where python >nul 2>nul || set "PY=%USERPROFILE%\.workbuddy\binaries\python\versions\3.13.12\python.exe"

:menu
cls
echo.
echo   ====================================================
echo      BiliMusic Studio   B站音乐下载 / 播放 / 歌词
echo   ====================================================
echo.
echo      [1]  电脑版   —— 独立窗口，像桌面软件一样用（推荐）
echo      [2]  网页版   —— 本机 + 手机 / 局域网浏览器都能打开
echo      [3]  环境自检 —— 检查下载与转码组件
echo      [4]  打开音乐文件夹
echo      [0]  退出
echo.
set /p c=  请输入序号并回车：
if "%c%"=="1" goto desktop
if "%c%"=="2" goto web
if "%c%"=="3" goto doctor
if "%c%"=="4" goto dir
if "%c%"=="0" exit /b
goto menu

:desktop
echo.
echo   正在启动电脑版，稍后会自动弹出窗口…
echo   （这个黑色控制台是服务端，用完后按 Ctrl+C 或直接关闭）
echo.
"%PY%" app.py --desktop
pause
goto menu

:web
echo.
echo   正在启动网页版，稍后会自动打开浏览器…
echo   控制台里会显示「局域网地址」，手机同一 WiFi 可直接访问。
echo.
"%PY%" app.py --lan
pause
goto menu

:doctor
"%PY%" -c "import sys;sys.path.insert(0,'.');import core;d=core.doctor();print('Python:',d['python']);print('yt-dlp :',d['yt_dlp'] or '缺失');print('ffmpeg :',d['ffmpeg'] or '缺失');print('MP3编码:',d['mp3_encoder']);print('H.264  :',d['h264_encoder']);print('文件目录:',d['data_dir']);print('状态    :','OK' if d['ok'] else '缺组件，首次下载会自动补装')"
echo.
pause
goto menu

:dir
if exist "music" (start "" "%~dp0music") else (echo 还没有下载过文件，music 目录会在首次运行时创建 & timeout /t 2 >nul)
goto menu
