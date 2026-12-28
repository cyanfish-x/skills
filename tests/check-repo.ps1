<#
.SYNOPSIS
  L1+L2 仓库自检：校验启用技能清单、Frontmatter、openai.yaml、相对链接与孤儿参考文档、全局规则模板，
  并在临时沙盒中实测 sync-skills.ps1，默认串联运行 Node 脚本单元测试。
.EXAMPLE
  .\tests\check-repo.ps1
  .\tests\check-repo.ps1 -SkipNodeTests
#>
[CmdletBinding()]
param(
  [switch]$SkipNodeTests
)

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

function Test-MarkdownRelativeLinks([string]$mdPath, [string]$label) {
  $text = [System.IO.File]::ReadAllText($mdPath, [System.Text.Encoding]::UTF8)
  # 剥离围栏代码块，避免误把示例代码当真实链接
  $noCode = [regex]::Replace($text, '```[\s\S]*?```', '')
  $dir = Split-Path -Path $mdPath -Parent
  $count = 0
  foreach ($m in [regex]::Matches($noCode, '(?<!!)\[[^\]]+\]\(([^)]+)\)')) {
    $rawTarget = $m.Groups[1].Value.Trim()
    if ($rawTarget -match '^(https?:|mailto:|file:|conversation:|tel:|#)') { continue }
    $cleanTarget = ($rawTarget -split '#')[0].Trim()
    if ([string]::IsNullOrWhiteSpace($cleanTarget)) { continue }
    $count += 1
    $resolved = Join-Path $dir $cleanTarget
    if (-not (Test-Path -LiteralPath $resolved)) {
      Add-Failure "$label 存在死链: $rawTarget"
    }
  }
  return $count
}

Write-Host "=== [1/5] 校验 `$EnabledSkills 清单、Frontmatter 与 openai.yaml ===" -ForegroundColor Cyan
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
  $isSelfAuthored = $rel -match '^skills[\\/]'
  $SkillFiles += [PSCustomObject]@{ Name = $leaf; Dir = $dir; Path = $skillMd; SelfAuthored = $isSelfAuthored }

  $text = [System.IO.File]::ReadAllText($skillMd, [System.Text.Encoding]::UTF8)
  $lineCount = ($text -split "\r?\n").Count
  if ($isSelfAuthored -and $lineCount -gt 500) {
    Add-Failure "$leaf/SKILL.md 超过 500 行软上限 ($lineCount 行)"
  }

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
    if ($fmName -notmatch '^[a-z0-9]+(?:-[a-z0-9]+)*$' -or $fmName.Length -gt 64) {
      Add-Failure "$leaf/SKILL.md name ($fmName) 不符合 agentskills.io 命名规范"
    }
  }

  $descMatch = [regex]::Match($fm, '(?m)^description:\s*([\s\S]*?)(?=^[a-zA-Z0-9_-]+:|\z)')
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

  # 自研技能额外校验 agents/openai.yaml 元数据与 $name 一致性
  if ($isSelfAuthored) {
    $openaiYaml = Join-Path $dir "agents\openai.yaml"
    if (-not (Test-Path -LiteralPath $openaiYaml -PathType Leaf)) {
      Add-Failure "$leaf 缺少 agents/openai.yaml"
    } else {
      $yamlText = [System.IO.File]::ReadAllText($openaiYaml, [System.Text.Encoding]::UTF8)
      foreach ($field in @("display_name", "short_description", "default_prompt")) {
        if ($yamlText -notmatch "(?m)^\s*$field\s*:\s*\S+") {
          Add-Failure "$leaf/agents/openai.yaml 缺少 $field"
        }
      }
      $promptMatch = [regex]::Match($yamlText, '(?m)^\s*default_prompt\s*:\s*(.+)$')
      if ($promptMatch.Success) {
        $promptVal = $promptMatch.Groups[1].Value
        $tokenMatches = [regex]::Matches($promptVal, '\$([a-z0-9][a-z0-9-]*)')
        if ($tokenMatches.Count -eq 0) {
          Add-Failure "$leaf/agents/openai.yaml default_prompt 未引用 `$$leaf"
        } else {
          foreach ($tm in $tokenMatches) {
            if ($tm.Groups[1].Value -ne $leaf) {
              Add-Failure "$leaf/agents/openai.yaml default_prompt 引用了错误的技能名: `$$($tm.Groups[1].Value)（应为 `$$leaf）"
            }
          }
        }
      }
    }
  }
}
Write-Host "  已检查 $($EnabledSkills.Count) 个启用技能" -ForegroundColor DarkGray

Write-Host "`n=== [2/5] 校验 Markdown 相对链接零死链与一跳引用 ===" -ForegroundColor Cyan
$LinkCount = 0
$OrphanCheckCount = 0
foreach ($sf in $SkillFiles) {
  $LinkCount += Test-MarkdownRelativeLinks $sf.Path "$($sf.Name)/SKILL.md"

  if (-not $sf.SelfAuthored) { continue }
  $refsDir = Join-Path $sf.Dir "references"
  if (Test-Path -LiteralPath $refsDir -PathType Container) {
    $skillText = [System.IO.File]::ReadAllText($sf.Path, [System.Text.Encoding]::UTF8)
    foreach ($refFile in (Get-ChildItem -LiteralPath $refsDir -File)) {
      $OrphanCheckCount += 1
      if ($refFile.Extension -ieq ".md") {
        $LinkCount += Test-MarkdownRelativeLinks $refFile.FullName "$($sf.Name)/references/$($refFile.Name)"
      }
      # 校验一跳可达：references/ 下的文件必须被 SKILL.md 直接引用
      if ($skillText -notmatch [regex]::Escape("references/$($refFile.Name)")) {
        Add-Failure "$($sf.Name)/references/$($refFile.Name) 未被 SKILL.md 直接引用（违反一跳可达原则）"
      }
    }
  }
}

$DesignDir = Join-Path $RepoRoot "design"
if (Test-Path -LiteralPath $DesignDir -PathType Container) {
  foreach ($df in (Get-ChildItem -LiteralPath $DesignDir -Filter "*.md" -File)) {
    $LinkCount += Test-MarkdownRelativeLinks $df.FullName "design/$($df.Name)"
  }
}
Write-Host "  已校验 $LinkCount 条相对链接，$OrphanCheckCount 个参考文件一跳可达" -ForegroundColor DarkGray

Write-Host "`n=== [3/5] 校验全局规则模板 ===" -ForegroundColor Cyan
$RulePath = Join-Path $RepoRoot "rules\AGENTS.md"
if (-not (Test-Path -LiteralPath $RulePath -PathType Leaf)) {
  Add-Failure "缺少全局规则源文件: rules\AGENTS.md"
} else {
  $ruleText = [System.IO.File]::ReadAllText($RulePath, [System.Text.Encoding]::UTF8)
  if (-not $ruleText.Contains('{{SKILLS_REPO_ROOT}}')) {
    Add-Failure "rules\AGENTS.md 缺少 {{SKILLS_REPO_ROOT}} 占位符"
  }
}

Write-Host "`n=== [4/5] 隔离沙盒实测 sync-skills.ps1 ===" -ForegroundColor Cyan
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
      foreach ($file in Get-ChildItem -LiteralPath (Split-Path $RulePath) -Filter '*.md' -File) {
        if ($file.Name -eq 'AGENTS.md') { continue }
        if (-not $dstText.Contains(('`{0}`' -f $file.FullName))) {
          Add-Failure "$relRule 缺少条件规则绝对路径 $($file.FullName)"
        }
      }
      foreach ($entry in [regex]::Matches($dstText, '`([^`\r\n]+\\rules\\[^`\r\n]+\.md)`')) {
        if (-not (Test-Path -LiteralPath $entry.Groups[1].Value -PathType Leaf)) {
          Add-Failure "$relRule 条件规则不可达 $($entry.Value)"
        }
      }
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

Write-Host "`n=== [5/5] 执行 L2 脚本单元测试 ===" -ForegroundColor Cyan
if ($SkipNodeTests) {
  Write-Host "  [SKIP] 已指定 -SkipNodeTests，跳过 Node 单测" -ForegroundColor Yellow
} elseif (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Add-Failure "未找到 node 命令，无法运行 L2 脚本单测（可传 -SkipNodeTests 跳过）"
} else {
  $NodeTests = Get-ChildItem -LiteralPath $PSScriptRoot -Filter "*.test.mjs" -File | Sort-Object Name | ForEach-Object { $_.FullName }
  if ($NodeTests.Count -gt 0) {
    & node --test @NodeTests
    if ($LASTEXITCODE -ne 0) {
      Add-Failure "Node 脚本单元测试失败 (退出码: $LASTEXITCODE)"
    }
  }
}

if ($Failures.Count -gt 0) {
  Write-Host "`n❌ 仓库自检失败（共 $($Failures.Count) 项）" -ForegroundColor Red
  exit 1
}

Write-Host "`n✅ 仓库、沙盒同步与脚本单测全部通过！" -ForegroundColor Green
