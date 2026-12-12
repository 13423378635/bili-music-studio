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
# 单文件 EXE 首次解压约需 10-40 秒，重启后给足宽限期，避免反复杀掉正在启动的实例
$GraceSeconds = 120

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

# 先清理可能残留但已卡死的同名进程，避免端口被占
Get-Process -Name 'BiliMusicStudio' -ErrorAction SilentlyContinue |
    Stop-Process -Force -ErrorAction SilentlyContinue

Set-Content -Path $grace -Value (Get-Date -Format 'o') -Encoding UTF8
Start-Process -FilePath $Exe -WorkingDirectory $root
Write-Log ("服务无响应，已重启 {0}" -f (Split-Path -Leaf $Exe))
return 0
