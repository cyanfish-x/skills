<#
.SYNOPSIS
  一键将本仓库启用的技能清单双端同步到本机消费侧：
    1) $HOME\.agents\skills               -> NTFS Junction（通用 Agent 消费侧）
    2) $HOME\.gemini\antigravity\skills   -> robocopy /MIR 实体镜像（AGY 专用，绕过 Junction 忽略）
.EXAMPLE
  .\sync-skills.ps1
  .\sync-skills.ps1 -DryRun
#>
[CmdletBinding()]
param(
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"

# 启用的技能清单（相对仓库根目录；新增/停用技能只需改这里）
$EnabledSkills = @(
  "skills\frontend-debug"
  "skills\graphics-review"
  "skills\image-compress"
  "skills\living-context"
  "skills\npm-release"
  "skills\site-deploy"
  "skills\weekly-report"
  "agent-skills\skills\code-review-and-quality"
  "agent-skills\skills\code-simplification"
  "agent-skills\skills\interview-me"
)

$RepoRoot = $PSScriptRoot
$AgentsSkillsDir = Join-Path $HOME ".agents\skills"
$AgySkillsDir = Join-Path $HOME ".gemini\antigravity\skills"

# 解析清单并校验源目录
$SkillMap = [ordered]@{}
foreach ($rel in $EnabledSkills) {
  $src = Join-Path $RepoRoot $rel
  if (-not (Test-Path -LiteralPath $src -PathType Container)) {
    throw "清单中的源目录不存在: $src"
  }
  $name = Split-Path -Path $src -Leaf
  if ($SkillMap.Contains($name)) {
    throw "清单中存在重名技能: $name"
  }
  $SkillMap[$name] = (Resolve-Path -LiteralPath $src).Path
}

if (-not $DryRun) {
  New-Item -ItemType Directory -Force -Path $AgentsSkillsDir | Out-Null
  New-Item -ItemType Directory -Force -Path $AgySkillsDir | Out-Null
}

Write-Host "=== [1/2] 同步 Junction -> $AgentsSkillsDir ===" -ForegroundColor Cyan
foreach ($entry in $SkillMap.GetEnumerator()) {
  $name = $entry.Key
  $src = $entry.Value
  $dst = Join-Path $AgentsSkillsDir $name

  if (Test-Path -LiteralPath $dst) {
    $item = Get-Item -LiteralPath $dst -Force
    if ($item.LinkType -eq "Junction") {
      $currentTarget = ($item.Target | Select-Object -First 1)
      if ($currentTarget -eq $src) {
        Write-Host "  [OK] $name" -ForegroundColor DarkGray
        continue
      }
      Write-Host "  [RELINK] $name -> $src" -ForegroundColor Yellow
      if (-not $DryRun) {
        cmd /c rmdir "`"$dst`"" | Out-Null
        New-Item -ItemType Junction -Path $dst -Target $src | Out-Null
      }
    }
    else {
      Write-Host "  [SKIP] $name 已存在非 Junction 实体目录，跳过覆盖" -ForegroundColor Yellow
    }
  }
  else {
    Write-Host "  [LINK] $name -> $src" -ForegroundColor Green
    if (-not $DryRun) {
      New-Item -ItemType Junction -Path $dst -Target $src | Out-Null
    }
  }
}

# 清理指向本仓库但已从清单移除的过期/悬空 Junction（不动第三方实体目录）
if (Test-Path -LiteralPath $AgentsSkillsDir) {
  foreach ($item in (Get-ChildItem -LiteralPath $AgentsSkillsDir -Force)) {
    if ($item.LinkType -ne "Junction") { continue }
    $target = ($item.Target | Select-Object -First 1)
    if ($target -and $target.StartsWith($RepoRoot, [System.StringComparison]::OrdinalIgnoreCase) -and -not $SkillMap.Contains($item.Name)) {
      Write-Host "  [PRUNE] 移除过期 Junction: $($item.Name)" -ForegroundColor Magenta
      if (-not $DryRun) {
        cmd /c rmdir "`"$($item.FullName)`"" | Out-Null
      }
    }
  }
}

Write-Host "`n=== [2/2] 镜像实体目录 -> $AgySkillsDir ===" -ForegroundColor Cyan
foreach ($entry in $SkillMap.GetEnumerator()) {
  $name = $entry.Key
  $src = $entry.Value
  $dst = Join-Path $AgySkillsDir $name

  if ($DryRun) {
    Write-Host "  [DRY-RUN] robocopy /MIR $src -> $dst" -ForegroundColor DarkGray
    continue
  }

  $null = & robocopy $src $dst /MIR /XD .git node_modules __pycache__ /XF .DS_Store /NFL /NDL /NJH /NJS /NP
  if ($LASTEXITCODE -ge 8) {
    throw "robocopy 同步 $name 失败，退出码: $LASTEXITCODE"
  }
  $status = if ($LASTEXITCODE -eq 0) { "无变更" } else { "已更新" }
  Write-Host "  [$status] $name" -ForegroundColor Green
}

# 清理 AGY 镜像目录中已不在清单里的技能
if (Test-Path -LiteralPath $AgySkillsDir) {
  foreach ($dir in (Get-ChildItem -LiteralPath $AgySkillsDir -Directory -Force)) {
    if (-not $SkillMap.Contains($dir.Name)) {
      Write-Host "  [PRUNE] 移除过期 AGY 镜像: $($dir.Name)" -ForegroundColor Magenta
      if (-not $DryRun) {
        Remove-Item -LiteralPath $dir.FullName -Recurse -Force
      }
    }
  }
}

# 3) 同步全局规则 -> AGY ($HOME\.gemini\GEMINI.md) + ZCode ($HOME\.zcode\AGENTS.md)
$GlobalRuleSrc = Join-Path $RepoRoot "rules\AGENTS.md"
$GlobalRuleTargets = @(
  (Join-Path $HOME ".gemini\GEMINI.md")
  (Join-Path $HOME ".zcode\AGENTS.md")
)
if (Test-Path -LiteralPath $GlobalRuleSrc -PathType Leaf) {
  Write-Host "`n=== [3/3] 同步全局规则 (AGY + ZCode) ===" -ForegroundColor Cyan
  $srcHash = (Get-FileHash -LiteralPath $GlobalRuleSrc -Algorithm SHA256).Hash
  foreach ($dst in $GlobalRuleTargets) {
    $needCopy = $true
    if (Test-Path -LiteralPath $dst -PathType Leaf) {
      $dstHash = (Get-FileHash -LiteralPath $dst -Algorithm SHA256).Hash
      if ($srcHash -eq $dstHash) {
        $needCopy = $false
        Write-Host "  [无变更] $dst" -ForegroundColor DarkGray
      }
    }
    if ($needCopy) {
      if ($DryRun) {
        Write-Host "  [DRY-RUN] Copy $GlobalRuleSrc -> $dst" -ForegroundColor DarkGray
      }
      else {
        New-Item -ItemType Directory -Force -Path (Split-Path $dst) | Out-Null
        Copy-Item -LiteralPath $GlobalRuleSrc -Destination $dst -Force
        Write-Host "  [已更新] $dst" -ForegroundColor Green
      }
    }
  }
}

Write-Host "`n🎉 同步完成（共 $($SkillMap.Count) 个技能）" -ForegroundColor Cyan
