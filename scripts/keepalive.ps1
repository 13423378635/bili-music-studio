# BiliMusic Studio 本机保活：检查 8777 端口，掉线就重启 EXE
# 由 keepalive-loop.ps1 每分钟调用一次（也可单独用于手动体检）
param(
    [int]$Port = 8777,
    [string]$Exe = ''
)
$ErrorActionPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
if (-not $Exe) { $Exe = Join-Path $root 'BiliMusicStudio.exe' }
$log = Join-Path $root 'BiliMusic.keepalive.log'
$grace = Join-Path $root '.keepalive-grace'
# 单文件 EXE 首次解压约需 30-90 秒（Defender 扫描会更久），宽限期必须大于
# 体检间隔，否则会在解压期间被反复杀掉，服务永远起不来。
$GraceSeconds = 300

function Write-Log([string]$msg) {
    $line = ('[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg)
    Add-Content -Path $log -Value $line -Encoding UTF8
    # 日志超过 200KB 时只保留后半段，避免无限增长
    if ((Get-Item $log).Length -gt 200KB) {
        $keep = Get-Content $log -Tail 500
        Set-Content -Path $log -Value $keep -Encoding UTF8
    }
}

$alive = $false
try {
    $r = Invoke-WebRequest -Uri ("http://127.0.0.1:{0}/api/ping" -f $Port) -TimeoutSec 4 -UseBasicParsing
    if ($r.StatusCode -eq 200 -and $r.Content -match '"ok"\s*:\s*true') { $alive = $true }
} catch { }

if ($alive) { return 0 }

if ((Test-Path $grace) -and
    ((Get-Date) - (Get-Item $grace).LastWriteTime).TotalSeconds -lt $GraceSeconds) {
    return 0
}

if (-not (Test-Path $Exe)) {
    Write-Log ("EXE 不存在，无法重启：{0}" -f $Exe)
    return 1
}

Set-Content -Path $grace -Value (Get-Date -Format 'o') -Encoding UTF8

# 优先用源码服务拉起：秒起、不需要 onefile 解压，曲库固定写项目根 music/。
# 单文件 EXE 首次解压要 30-90 秒，容易被体检误判为掉线而反复杀掉。
$py = Join-Path $env:USERPROFILE '.workbuddy\binaries\python\versions\3.13.12\pythonw.exe'
$script = Join-Path $root 'app.py'
if ((Test-Path $py) -and (Test-Path $script)) {
    Get-CimInstance Win32_Process -Filter "Name='pythonw.exe'" |
        Where-Object { $_.CommandLine -like '*app.py*--lan*' } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
    Start-Process -FilePath $py -WorkingDirectory $root -WindowStyle Hidden `
        -ArgumentList @($script, '--lan', '--no-open', '--port', "$Port")
    Write-Log '服务无响应，已用源码服务重启（pythonw，秒起）'
    return 0
}

# 没有本机 Python 时才回退到 EXE
Get-Process -Name 'BiliMusicStudio' -ErrorAction SilentlyContinue |
    Stop-Process -Force -ErrorAction SilentlyContinue
Start-Process -FilePath $Exe -WorkingDirectory $root
Write-Log ("服务无响应，已重启 {0}" -f (Split-Path -Leaf $Exe))
return 0
