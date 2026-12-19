<#
.SYNOPSIS
  L1 仓库秒级自检：校验启用技能清单、Frontmatter、零死链、全局规则模板，并在临时沙盒中实测 sync-skills.ps1。
.EXAMPLE
  .\tests\check-repo.ps1
#>
[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$SyncScript = Join-Path $RepoRoot "sync-skills.ps1"
$Failures = New-Object System.Collections.Generic.List[string]

function Add-Failure([string]$msg) {
  $Failures.Add($msg)
  Write-Host "  [FAIL] $msg" -ForegroundColor Red
}

function Remove-SandboxSafely([string]$sandboxRoot) {
  if (-not (Test-Path -LiteralPath $sandboxRoot)) { return }
  $skillsDir = Join-Path $sandboxRoot ".agents\skills"
  if (Test-Path -LiteralPath $skillsDir) {
    foreach ($item in (Get-ChildItem -LiteralPath $skillsDir -Force)) {
      if ($item.LinkType -eq "Junction") {
        cmd /c rmdir "`"$($item.FullName)`"" | Out-Null
      }
    }
  }
  Remove-Item -LiteralPath $sandboxRoot -Recurse -Force
}

Write-Host "=== [1/4] 校验 `$EnabledSkills 清单与 SKILL.md Frontmatter ===" -ForegroundColor Cyan
$syncContent = [System.IO.File]::ReadAllText($SyncScript, [System.Text.Encoding]::UTF8)
$listMatch = [regex]::Match($syncContent, '\$EnabledSkills\s*=\s*@\(([\s\S]*?)\)')
if (-not $listMatch.Success) {
  throw "无法从 sync-skills.ps1 解析 `$EnabledSkills 清单"
}
$EnabledSkills = [regex]::Matches($listMatch.Groups[1].Value, '"([^"]+)"') | ForEach-Object { $_.Groups[1].Value }
if ($EnabledSkills.Count -eq 0) {
  throw "`$EnabledSkills 清单为空"
}

$SeenNames = @{}
$SkillFiles = @()
foreach ($rel in $EnabledSkills) {
  $dir = Join-Path $RepoRoot $rel
  if (-not (Test-Path -LiteralPath $dir -PathType Container)) {
    Add-Failure "技能目录不存在: $rel"
    continue
  }
  $leaf = Split-Path -Path $dir -Leaf
  if ($SeenNames.ContainsKey($leaf)) {
    Add-Failure "清单存在重名技能: $leaf"
  }
  $SeenNames[$leaf] = $dir

  $skillMd = Join-Path $dir "SKILL.md"
  if (-not (Test-Path -LiteralPath $skillMd -PathType Leaf)) {
    Add-Failure "缺少 SKILL.md: $rel"
    continue
  }
  $SkillFiles += [PSCustomObject]@{ Name = $leaf; Dir = $dir; Path = $skillMd }

  $text = [System.IO.File]::ReadAllText($skillMd, [System.Text.Encoding]::UTF8)
  $fmMatch = [regex]::Match($text, '\A---\r?\n([\s\S]*?)\r?\n---')
  if (-not $fmMatch.Success) {
    Add-Failure "$leaf/SKILL.md 缺少合法 YAML frontmatter"
    continue
  }
  $fm = $fmMatch.Groups[1].Value
  $nameMatch = [regex]::Match($fm, '(?m)^name:\s*(.+?)\s*$')
  if (-not $nameMatch.Success) {
    Add-Failure "$leaf/SKILL.md frontmatter 缺少 name"
  } else {
    $fmName = $nameMatch.Groups[1].Value.Trim('"', "'")
    if ($fmName -ne $leaf) {
      Add-Failure "$leaf/SKILL.md name ($fmName) 与目录名不一致"
    }
  }

  $descMatch = [regex]::Match($fm, '(?m)^description:\s*([\s\S]*?)(?=^\w+:|\z)')
  if (-not $descMatch.Success) {
    Add-Failure "$leaf/SKILL.md frontmatter 缺少 description"
  } else {
    $descText = ($descMatch.Groups[1].Value -replace '(?m)^[>-]\s*', '' -replace '\s+', ' ').Trim()
    if ([string]::IsNullOrWhiteSpace($descText)) {
      Add-Failure "$leaf/SKILL.md description 为空"
    } elseif ($descText.Length -gt 1024) {
      Add-Failure "$leaf/SKILL.md description 长度超限 ($($descText.Length) > 1024)"
    }
  }
}
Write-Host "  已检查 $($EnabledSkills.Count) 个启用技能" -ForegroundColor DarkGray

Write-Host "`n=== [2/4] 校验 SKILL.md 相对链接零死链 ===" -ForegroundColor Cyan
$LinkCount = 0
foreach ($sf in $SkillFiles) {
  $text = [System.IO.File]::ReadAllText($sf.Path, [System.Text.Encoding]::UTF8)
  # 剥离围栏代码块，避免误把示例代码当真实链接
  $noCode = [regex]::Replace($text, '```[\s\S]*?```', '')
  foreach ($m in [regex]::Matches($noCode, '\[[^\]]+\]\(([^)]+)\)')) {
    $rawTarget = $m.Groups[1].Value.Trim()
    if ($rawTarget -match '^(https?:|mailto:|file:|#)') { continue }
    $cleanTarget = ($rawTarget -split '#')[0].Trim()
    if ([string]::IsNullOrWhiteSpace($cleanTarget)) { continue }
    $LinkCount += 1
    $resolved = Join-Path $sf.Dir $cleanTarget
    if (-not (Test-Path -LiteralPath $resolved)) {
      Add-Failure "$($sf.Name)/SKILL.md 存在死链: $rawTarget"
    }
  }
}
Write-Host "  已校验 $LinkCount 条相对链接" -ForegroundColor DarkGray

Write-Host "`n=== [3/4] 校验全局规则模板 ===" -ForegroundColor Cyan
$RulePath = Join-Path $RepoRoot "rules\AGENTS.md"
if (-not (Test-Path -LiteralPath $RulePath -PathType Leaf)) {
  Add-Failure "缺少全局规则源文件: rules\AGENTS.md"
} else {
  $ruleText = [System.IO.File]::ReadAllText($RulePath, [System.Text.Encoding]::UTF8)
  if (-not $ruleText.Contains('{{SKILLS_REPO_ROOT}}')) {
    Add-Failure "rules\AGENTS.md 缺少 {{SKILLS_REPO_ROOT}} 占位符"
  }
}

Write-Host "`n=== [4/4] 隔离沙盒实测 sync-skills.ps1 ===" -ForegroundColor Cyan
$SandboxHome = Join-Path $env:TEMP ("skills-check-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
try {
  $SandboxSkills = Join-Path $SandboxHome ".agents\skills"
  New-Item -ItemType Directory -Force -Path $SandboxSkills | Out-Null

  # 预置：1) 第三方无关实体目录（应原样保留） 2) 指向本仓的过期 Junction（应被清理）
  $ThirdPartyDir = Join-Path $SandboxSkills "third-party-keep"
  New-Item -ItemType Directory -Force -Path $ThirdPartyDir | Out-Null
  $StaleLink = Join-Path $SandboxSkills "stale-repo-skill"
  New-Item -ItemType Junction -Path $StaleLink -Target (Join-Path $RepoRoot "design") | Out-Null

  # 首次同步
  & $SyncScript -TargetHome $SandboxHome | Out-Null

  # 断言全部启用技能 Junction 均存在且指向本仓
  foreach ($name in $SeenNames.Keys) {
    $dst = Join-Path $SandboxSkills $name
    if (-not (Test-Path -LiteralPath $dst)) {
      Add-Failure "沙盒同步缺少 Junction: $name"
    } elseif ((Get-Item -LiteralPath $dst -Force).LinkType -ne "Junction") {
      Add-Failure "沙盒目标不是 Junction: $name"
    }
  }

  # 断言第三方实体目录保留、过期本仓 Junction 被清理
  if (-not (Test-Path -LiteralPath $ThirdPartyDir -PathType Container)) {
    Add-Failure "沙盒同步误删了第三方实体目录: third-party-keep"
  }
  if (Test-Path -LiteralPath $StaleLink) {
    Add-Failure "沙盒同步未清理指向本仓的过期 Junction: stale-repo-skill"
  }

  # 断言 AGY skills.json 合法且技能总数匹配
  $SkillsJsonPath = Join-Path $SandboxHome ".gemini\config\skills.json"
  if (-not (Test-Path -LiteralPath $SkillsJsonPath -PathType Leaf)) {
    Add-Failure "沙盒未生成 skills.json"
  } else {
    $parsed = Get-Content -LiteralPath $SkillsJsonPath -Raw | ConvertFrom-Json
    $jsonSkillCount = ($parsed.entries | ForEach-Object { $_.include_only.Count } | Measure-Object -Sum).Sum
    if ($jsonSkillCount -ne $SeenNames.Count) {
      Add-Failure "skills.json 技能数不匹配: 实际 $jsonSkillCount != 预期 $($SeenNames.Count)"
    }
  }

  # 断言 4 端全局规则均已生成且不含未替换占位符
  foreach ($relRule in @(".gemini\GEMINI.md", ".zcode\AGENTS.md", ".codex\AGENTS.md", ".claude\CLAUDE.md")) {
    $dstRule = Join-Path $SandboxHome $relRule
    if (-not (Test-Path -LiteralPath $dstRule -PathType Leaf)) {
      Add-Failure "沙盒未生成全局规则: $relRule"
    } else {
      $dstText = [System.IO.File]::ReadAllText($dstRule, [System.Text.Encoding]::UTF8)
      if ($dstText.Contains('{{SKILLS_REPO_ROOT}}')) {
        Add-Failure "沙盒全局规则残留未替换占位符: $relRule"
      }
    }
  }

  # 二次幂等重跑
  & $SyncScript -TargetHome $SandboxHome | Out-Null

  # 同名实体目录 [SKIP] 保护测试：删除一个 Junction 并替换为实体目录，确认重跑不覆盖
  $FirstSkill = ($SeenNames.Keys | Select-Object -First 1)
  $FirstDst = Join-Path $SandboxSkills $FirstSkill
  cmd /c rmdir "`"$FirstDst`"" | Out-Null
  New-Item -ItemType Directory -Force -Path $FirstDst | Out-Null
  $MarkerFile = Join-Path $FirstDst "user-local.txt"
  Set-Content -LiteralPath $MarkerFile -Value "keep" -Encoding UTF8

  & $SyncScript -TargetHome $SandboxHome | Out-Null
  if ((Get-Item -LiteralPath $FirstDst -Force).LinkType -eq "Junction" -or -not (Test-Path -LiteralPath $MarkerFile)) {
    Add-Failure "沙盒同步覆盖了已存在的同名实体目录: $FirstSkill"
  }
  Write-Host "  沙盒初始化、清理、跳过实体目录与幂等校验完成" -ForegroundColor DarkGray
}
finally {
  Remove-SandboxSafely $SandboxHome
}

if ($Failures.Count -gt 0) {
  Write-Host "`n❌ L1 自检失败（共 $($Failures.Count) 项）" -ForegroundColor Red
  exit 1
}

Write-Host "`n✅ L1 仓库与沙盒同步自检全部通过！" -ForegroundColor Green
