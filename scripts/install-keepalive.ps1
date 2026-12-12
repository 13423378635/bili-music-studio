# 安装「一直存活」：登录自启 + 常驻体检循环（掉线自动重启）
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$exe  = Join-Path $root 'BiliMusicStudio.exe'
$loop = Join-Path $PSScriptRoot 'keepalive-loop.ps1'
$watch = Join-Path $PSScriptRoot 'keepalive.ps1'

if (-not (Test-Path $exe)) {
    Write-Host "没找到 $exe" -ForegroundColor Red
    Write-Host "请先双击 打包EXE.bat 生成 EXE，或改用 启动.bat 运行源码版。"
    exit 1
}

# 1) 在「启动」文件夹放快捷方式：每次登录自动拉起保活循环
$startup = [Environment]::GetFolderPath('Startup')
$lnk = Join-Path $startup 'BiliMusic Studio 保活.lnk'
$args = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $loop + '"'
$shell = New-Object -ComObject WScript.Shell
$sc = $shell.CreateShortcut($lnk)
$sc.TargetPath = 'powershell.exe'
$sc.Arguments = $args
$sc.WorkingDirectory = $root
$sc.Description = 'BiliMusic Studio 登录自启与持续保活'
$sc.Save()
Write-Host ('已创建开机启动项：' + $lnk)

# 1b) 再加一条直接启动 EXE 的启动项：由资源管理器拉起，最稳
$lnkExe = Join-Path $startup 'BiliMusic Studio.lnk'
$sc2 = $shell.CreateShortcut($lnkExe)
$sc2.TargetPath = $exe
$sc2.WorkingDirectory = $root
$sc2.Description = 'BiliMusic Studio 服务'
$sc2.Save()
Write-Host ('已创建开机启动项：' + $lnkExe)

# 2) 现在就把循环跑起来（隐藏窗口，不重复弹桌面窗口）
$already = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
    Where-Object { $_.CommandLine -like '*keepalive-loop.ps1*' }
if (-not $already) {
    Start-Process -FilePath 'powershell.exe' -ArgumentList $args -WindowStyle Hidden
    Write-Host '保活循环已在后台启动（每 60 秒体检一次）'
} else {
    Write-Host '保活循环已在运行，无需重复启动'
}

# 3) 立即体检一次，确保服务在线
& $watch | Out-Null

Write-Host ''
Write-Host '完成，已启用：' -ForegroundColor Green
Write-Host '  · 每次登录自动拉起保活循环'
Write-Host '  · 每 60 秒检查 /api/ping，掉线自动重启 EXE'
Write-Host ('  · 本机：http://127.0.0.1:8777/   手机：http://<局域网IP>:8777/m')
Write-Host ('  · 日志：' + (Join-Path $root 'BiliMusic.keepalive.log'))
Write-Host ''
Write-Host '卸载方法：删除「启动」文件夹里的 "BiliMusic Studio 保活.lnk"，并结束后台 powershell 保活进程。'
