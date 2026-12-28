<#
.SYNOPSIS
  一键将本仓库启用的技能清单双端同步到本机消费侧：
    1) $HOME\.agents\skills              -> NTFS Junction（通用 Agent 消费侧）
    2) $HOME\.gemini\config\skills.json  -> 声明式挂载仓库源码目录（AGY 专用，免拷贝且随仓库实时生效）
.EXAMPLE
  .\sync-skills.ps1
  .\sync-skills.ps1 -DryRun
#>
[CmdletBinding()]
param(
  [switch]$DryRun,
  [string]$TargetHome = $HOME
)

$ErrorActionPreference = "Stop"

# 启用的技能清单（相对仓库根目录；新增/停用技能只需改这里）
$EnabledSkills = @(
  # 调度与通用方法
  "skills\s-mode"
  "skills\design-anything"
  "skills\diagnose-anything"

  # 专项审查
  "skills\code-review"
  "skills\api-review"
  "skills\arch-review"
  "skills\plan-review"
  "skills\graphics-review"

  # 工程与知识管理
  "skills\test-design"
  "skills\ui-verify"
  "skills\frontend-debug"
  "skills\living-context"
  "skills\writing-coach"

  # 发布、部署与报告
  "skills\npm-release"
  "skills\site-deploy"
  "skills\weekly-report"

  # 上游子模块
  "agent-skills\skills\code-simplification"
  "agent-skills\skills\interview-me"
)

$RepoRoot = $PSScriptRoot
$AgentsSkillsDir = Join-Path $TargetHome ".agents\skills"
$AgyConfigDir = Join-Path $TargetHome ".gemini\config"
$AgySkillsJsonPath = Join-Path $AgyConfigDir "skills.json"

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
  New-Item -ItemType Directory -Force -Path $AgyConfigDir | Out-Null
}

Write-Host "=== [1/3] 同步 Junction -> $AgentsSkillsDir ===" -ForegroundColor Cyan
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

Write-Host "`n=== [2/3] 生成 AGY 声明式配置 -> $AgySkillsJsonPath ===" -ForegroundColor Cyan
$GroupedEntries = [ordered]@{}
foreach ($entry in $SkillMap.GetEnumerator()) {
  $name = $entry.Key
  $src = $entry.Value
  $parentDir = (Split-Path -Path $src -Parent) -replace '\\', '/'
  if (-not $GroupedEntries.Contains($parentDir)) {
    $GroupedEntries[$parentDir] = New-Object System.Collections.Generic.List[string]
  }
  $GroupedEntries[$parentDir].Add($name)
}

$EntriesArray = @()
foreach ($group in $GroupedEntries.GetEnumerator()) {
  $EntriesArray += [ordered]@{
    path         = $group.Key
    include_only = [string[]]$group.Value.ToArray()
  }
}

$SkillsJsonObj = [ordered]@{
  entries = @($EntriesArray)
}
$JsonContent = ($SkillsJsonObj | ConvertTo-Json -Depth 5) + "`n"

if ($DryRun) {
  Write-Host "  [DRY-RUN] 拟写入 $AgySkillsJsonPath :" -ForegroundColor DarkGray
  Write-Host $JsonContent -ForegroundColor DarkGray
}
else {
  $Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  $ExistingContent = if (Test-Path -LiteralPath $AgySkillsJsonPath -PathType Leaf) {
    [System.IO.File]::ReadAllText($AgySkillsJsonPath, $Utf8NoBom)
  } else { $null }

  if ($ExistingContent -eq $JsonContent) {
    Write-Host "  [无变更] $AgySkillsJsonPath" -ForegroundColor DarkGray
  }
  else {
    [System.IO.File]::WriteAllText($AgySkillsJsonPath, $JsonContent, $Utf8NoBom)
    Write-Host "  [已更新] $AgySkillsJsonPath（$($EntriesArray.Count) 组目录，共 $($SkillMap.Count) 个技能）" -ForegroundColor Green
  }
}

# 3) 渲染并同步全局规则 -> AGY ($HOME\.gemini\GEMINI.md) + ZCode ($HOME\.zcode\AGENTS.md) + Codex ($HOME\.codex\AGENTS.md) + Claude ($HOME\.claude\CLAUDE.md)
$GlobalRuleSrc = Join-Path $RepoRoot "rules\AGENTS.md"
$GlobalRuleTargets = @(
  (Join-Path $TargetHome ".gemini\GEMINI.md")
  (Join-Path $TargetHome ".zcode\AGENTS.md")
  (Join-Path $TargetHome ".codex\AGENTS.md")
  (Join-Path $TargetHome ".claude\CLAUDE.md")
)
if (Test-Path -LiteralPath $GlobalRuleSrc -PathType Leaf) {
  Write-Host "`n=== [3/3] 同步全局规则 (AGY + ZCode + Codex + Claude) ===" -ForegroundColor Cyan
  $RuleUtf8NoBom = New-Object System.Text.UTF8Encoding($false)
  $rawRuleContent = [System.IO.File]::ReadAllText($GlobalRuleSrc, [System.Text.Encoding]::UTF8)
  $renderedRuleContent = $rawRuleContent.Replace('{{SKILLS_REPO_ROOT}}', $RepoRoot)
  if ($renderedRuleContent.Contains('{{SKILLS_REPO_ROOT}}')) {
    throw "全局规则模板占位符 {{SKILLS_REPO_ROOT}} 未能完成替换"
  }

  foreach ($dst in $GlobalRuleTargets) {
    $existingRuleContent = if (Test-Path -LiteralPath $dst -PathType Leaf) {
      [System.IO.File]::ReadAllText($dst, [System.Text.Encoding]::UTF8)
    } else { $null }

    if ($existingRuleContent -ceq $renderedRuleContent) {
      Write-Host "  [无变更] $dst" -ForegroundColor DarkGray
      continue
    }

    if ($DryRun) {
      Write-Host "  [DRY-RUN] Render $GlobalRuleSrc -> $dst (SKILLS_REPO_ROOT=$RepoRoot)" -ForegroundColor DarkGray
    }
    else {
      New-Item -ItemType Directory -Force -Path (Split-Path $dst) | Out-Null
      [System.IO.File]::WriteAllText($dst, $renderedRuleContent, $RuleUtf8NoBom)
      Write-Host "  [已更新] $dst" -ForegroundColor Green
    }
  }
}

Write-Host "`n🎉 同步完成（共 $($SkillMap.Count) 个技能）" -ForegroundColor Cyan
