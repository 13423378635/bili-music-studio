@echo off
chcp 65001 >nul
title 重新打包 BiliMusic Studio EXE
cd /d "%~dp0"
set "PY=python"
where python >nul 2>nul || set "PY=%USERPROFILE%\.workbuddy\binaries\python\versions\3.13.12\python.exe"
echo  正在准备打包环境…
"%PY%" -m pip install -q pyinstaller qrcode
for /f "delims=" %%i in ('"%PY%" -c "import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())"') do set "FF=%%i"
echo  正在打包（约 1-3 分钟）…
"%PY%" -m PyInstaller --noconfirm --clean --onefile --windowed --name BiliMusicStudio --distpath dist --workpath build --add-data "web;web" --add-binary "%FF%;bin" --collect-all yt_dlp --collect-all qrcode --hidden-import app --hidden-import core --hidden-import imageio_ffmpeg exe_main.py
if exist "dist\BiliMusicStudio.exe" (
  copy /y "dist\BiliMusicStudio.exe" "BiliMusicStudio.exe" >nul
  echo  完成：双击 BiliMusicStudio.exe 即可运行
) else ( echo  打包失败，请查看上方输出 )
pause
