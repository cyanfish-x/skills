<#
.SYNOPSIS
  在独立真 TTY 窗口中动态读取系统代理并通过 browser / passkey 授权发布 npm .tgz 包。
.DESCRIPTION
  外层调用时会使用 Start-Process -Wait 拉起一个新的交互式 PowerShell 窗口，
  避免非交互管道导致 npm publish --auth-type=web 授权链接被脱敏。
  代理优先级：-NoProxy > 显式 -Proxy > 已有环境变量 HTTPS_PROXY/HTTP_PROXY > Windows 系统代理设置。
  发布成功后窗口自动关闭并返回退出码 0；失败则停留在窗口等待用户确认后退出。
#>
[CmdletBinding()]
param(
  [string]$Tarball = "",

  [string]$Registry = "https://registry.npmjs.org/",

  [string]$Proxy = "",

  [switch]$NoProxy,

  [switch]$SkipAddUser,

  [switch]$Child
)

$ErrorActionPreference = "Stop"

# 在 -Child 模式下优先从父进程注入的环境变量接收参数，避免 Start-Process 命令行字符串插值注入
if ($Child) {
  if (-not $Tarball -and $env:PUBLISH_WEB_TARBALL) { $Tarball = $env:PUBLISH_WEB_TARBALL }
  if ($env:PUBLISH_WEB_REGISTRY) { $Registry = $env:PUBLISH_WEB_REGISTRY }
  if (-not $Proxy -and $env:PUBLISH_WEB_PROXY) { $Proxy = $env:PUBLISH_WEB_PROXY }
  Remove-Item Env:PUBLISH_WEB_TARBALL, Env:PUBLISH_WEB_REGISTRY, Env:PUBLISH_WEB_PROXY -ErrorAction SilentlyContinue
}

if ([string]::IsNullOrWhiteSpace($Tarball)) {
  Write-Error "缺少必填参数 -Tarball"
  exit 1
}

if ($Registry -notmatch '^https?://[^\s"''`$]+$') {
  Write-Error "非法 -Registry 地址: $Registry"
  exit 1
}

if ($Proxy -and $Proxy -notmatch '^https?://[^\s"''`$]+$') {
  Write-Error "非法 -Proxy 地址: $Proxy"
  exit 1
}

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Write-Error "未找到 npm 命令，请先安装 Node.js/npm 并确认已加入 PATH"
  exit 1
}

function Resolve-SystemProxy {
  $regPath = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings"
  if (-not (Test-Path $regPath)) { return $null }

  $settings = Get-ItemProperty -Path $regPath -ErrorAction SilentlyContinue
  if (-not $settings -or $settings.ProxyEnable -ne 1 -or [string]::IsNullOrWhiteSpace($settings.ProxyServer)) {
    return $null
  }

  $raw = $settings.ProxyServer.Trim()
  # 处理分协议格式: "http=127.0.0.1:7897;https=127.0.0.1:7897"
  if ($raw -match "(?:^|;)https=([^;]+)") {
    $raw = $Matches[1].Trim()
  }
  elseif ($raw -match "(?:^|;)http=([^;]+)") {
    $raw = $Matches[1].Trim()
  }

  if ($raw -notmatch "^https?://") {
    $raw = "http://$raw"
  }
  return $raw
}

$resolvedTarball = (Resolve-Path -LiteralPath $Tarball).Path
if (-not (Test-Path -LiteralPath $resolvedTarball -PathType Leaf)) {
  Write-Error "Tarball 不存在: $Tarball"
  exit 1
}

if (-not $Child) {
  if ($PSCommandPath -match '"') {
    Write-Error "脚本路径包含不支持的双引号字符: $PSCommandPath"
    exit 1
  }
  $shellExe = (Get-Process -Id $PID).Path
  $argList = @(
    "-NoProfile",
    "-ExecutionPolicy", "Bypass",
    "-File", "`"$PSCommandPath`"",
    "-Child"
  )
  if ($NoProxy) { $argList += "-NoProxy" }
  if ($SkipAddUser) { $argList += "-SkipAddUser" }

  $savedEnv = @{
    PUBLISH_WEB_TARBALL  = $env:PUBLISH_WEB_TARBALL
    PUBLISH_WEB_REGISTRY = $env:PUBLISH_WEB_REGISTRY
    PUBLISH_WEB_PROXY    = $env:PUBLISH_WEB_PROXY
  }
  try {
    $env:PUBLISH_WEB_TARBALL = $resolvedTarball
    $env:PUBLISH_WEB_REGISTRY = $Registry
    if ($Proxy) { $env:PUBLISH_WEB_PROXY = $Proxy } else { Remove-Item Env:PUBLISH_WEB_PROXY -ErrorAction SilentlyContinue }

    Write-Host "正在拉起独立发布窗口，请在弹出的浏览器中完成授权..." -ForegroundColor Cyan
    $proc = Start-Process -FilePath $shellExe -ArgumentList $argList -Wait -PassThru
    exit $proc.ExitCode
  }
  finally {
    foreach ($kv in $savedEnv.GetEnumerator()) {
      if ($null -eq $kv.Value) {
        Remove-Item "Env:$($kv.Key)" -ErrorAction SilentlyContinue
      }
      else {
        Set-Item "Env:$($kv.Key)" -Value $kv.Value
      }
    }
  }
}

# --- 以下在独立真 TTY 窗口中执行 ---

if (-not $NoProxy) {
  $targetProxy = $null
  $source = ""
  if ($Proxy) {
    $targetProxy = $Proxy
    $source = "参数"
  }
  elseif ($env:HTTPS_PROXY -or $env:HTTP_PROXY) {
    $targetProxy = if ($env:HTTPS_PROXY) { $env:HTTPS_PROXY } else { $env:HTTP_PROXY }
    $source = "环境变量"
  }
  else {
    $targetProxy = Resolve-SystemProxy
    $source = "Windows 系统代理"
  }

  if ($targetProxy) {
    $env:HTTP_PROXY = $targetProxy
    $env:HTTPS_PROXY = $targetProxy
    Write-Host "[Proxy] 已注入 ($source): $targetProxy" -ForegroundColor DarkGray
  }
  else {
    Write-Host "[Proxy] 未检测到开启的系统代理，将直连" -ForegroundColor DarkGray
  }
}

$exitCode = 0
try {
  if (-not $SkipAddUser) {
    $currentUser = (& npm whoami --registry $Registry 2>$null | Select-Object -First 1)
    if ($LASTEXITCODE -eq 0 -and $currentUser) {
      Write-Host "`n[1/2] 已登录 npm 账号 ($($currentUser.Trim()))，复用现有登录状态" -ForegroundColor DarkGray
    }
    else {
      Write-Host "`n[1/2] 未检测到有效登录，拉起浏览器写入临时发布 token..." -ForegroundColor Cyan
      & npm adduser --auth-type=web --registry $Registry
      if ($LASTEXITCODE -ne 0) {
        throw "npm adduser 失败 (退出码: $LASTEXITCODE)"
      }
    }
  }

  Write-Host "`n[2/2] 发布包（请在浏览器完成 Passkey / 2FA 确认）..." -ForegroundColor Cyan
  & npm publish $resolvedTarball --auth-type=web --registry $Registry
  if ($LASTEXITCODE -ne 0) {
    throw "npm publish 失败 (退出码: $LASTEXITCODE)"
  }

  Write-Host "`n发布成功！窗口将在 2 秒后自动关闭..." -ForegroundColor Green
  Start-Sleep -Seconds 2
}
catch {
  $exitCode = 1
  Write-Host "`n发布失败：$($_.Exception.Message)" -ForegroundColor Red
  if ([Environment]::UserInteractive -and -not [Console]::IsInputRedirected) {
    Read-Host "按回车键关闭窗口" | Out-Null
  }
}

exit $exitCode
