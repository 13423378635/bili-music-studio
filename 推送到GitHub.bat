@echo off
chcp 65001 >nul
title BiliMusic Studio · 推送到 GitHub
cd /d "%~dp0"
set "PY=python"
where python >nul 2>nul || set "PY=%USERPROFILE%\.workbuddy\binaries\python\versions\3.13.12\python.exe"

echo  三种方式给令牌（任选其一）：
echo    A. 在 GitHub 生成令牌后点「复制」，然后直接回车（自动读剪贴板）
echo    B. 现在粘贴 Token 后回车
echo    C. 设置环境变量 GITHUB_TOKEN，或保存到 %%USERPROFILE%%\.bili-music-github-token
echo.
set /p GITHUB_TOKEN=  直接回车读剪贴板，或粘贴 Token：
echo.
echo  正在创建/同步仓库…
"%PY%" scripts\deploy_github.py
echo.
echo  正在把本机曲库同步上云（固定域名可直接播放）…
"%PY%" scripts\upload_cloud_media.py --pull --only
"%PY%" scripts\sync_cloud_library.py
"%PY%" scripts\upload_cloud_media.py
echo.
pause
