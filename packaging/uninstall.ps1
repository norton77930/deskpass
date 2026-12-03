<#
.SYNOPSIS
  Uninstalls Deskpass for the current user.

.DESCRIPTION
  Removes the Claude Code MCP registration "deskpass" (user scope, when claude is on PATH), the Start menu
  shortcut "Deskpass Settings" (or "Deskpass 設定", whichever language created it) and the program files in
  %LOCALAPPDATA%\Programs\Deskpass.
  %LOCALAPPDATA%\deskpass (settings, grants, logs) is kept unless -RemoveData is given.
  The registry key HKCU\Software\Deskpass\UnlockFloor (the rollback floor of unlocks.json) is kept in every case, -RemoveData
  included, on purpose: deleting it would let a saved grants.key and unlocks.json pair be put back after a reinstall. A kept
  floor does not break a reinstall. To delete it yourself: reg delete "HKCU\Software\Deskpass\UnlockFloor" /f
  The agent skill <Claude Code config folder>\skills\deskpass is removed only when it holds the Deskpass marker file
  (.deskpass-skill.json, managedBy "deskpass") that install.ps1 puts there; a folder of that name without a valid marker is
  kept and the reason is shown. The config folder is CLAUDE_CONFIG_DIR when that is set, else %USERPROFILE%\.claude, the same
  rule as install.ps1 (a fully qualified path only). A problem in this step (a folder another process is using, a bad path)
  only warns; the rest of the uninstall carries on.
  The folder of the old name, %LOCALAPPDATA%\computer-use-mcp, is never touched.
  Before deleting, every path is checked to be exactly the expected one; if not, it stops.

  Messages are shown in English or Traditional Chinese by the same rule as install.ps1: the environment variable
  DESKPASS_LANG ("en" or "zh-TW") wins and any other value is ignored; otherwise a Windows display language of
  zh-TW, zh-HK, zh-MO or any zh-Hant gives Traditional Chinese, and everything else gives English.

.PARAMETER RemoveData
  Also deletes %LOCALAPPDATA%\deskpass (settings, grants and logs are gone). It does not delete the registry key
  HKCU\Software\Deskpass\UnlockFloor; the script says so and how to delete it by hand.

.PARAMETER SkipShellIntegration
  For tests only: does not remove the MCP registration or the shortcut, it only handles the program files and folders.
  With LOCALAPPDATA redirected, CLAUDE_CONFIG_DIR (or USERPROFILE) must be redirected too: the agent skill step also deletes
  from the Claude Code config folder, which this switch does not skip. Do not use it for a normal uninstall.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Programs\Deskpass\uninstall.ps1"
  powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Programs\Deskpass\uninstall.ps1" -RemoveData
#>
[CmdletBinding()]
param(
  [switch]$RemoveData,
  [switch]$SkipShellIntegration
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

# ---- Messages: one table per language, same keys in both. {0}, {1}, ... are filled in by Msg. -----------
$Messages = @{
  "en" = @{
    shortcutName     = "Deskpass Settings"
    localAppDataBad  = "LOCALAPPDATA is not an existing full path ({0}); nothing is deleted, to be safe."
    unexpectedPath   = "The path to delete, {0}, is not the expected {1}\{2}; stopping, to be safe."
    mcpRemoved       = "Removed the MCP registration 'deskpass' from Claude Code (user scope)."
    mcpNotThere      = "The MCP registration 'deskpass' was not in Claude Code, so there is nothing to remove."
    mcpRemoveNothing = "claude mcp remove did not remove any registration (there may not have been one): {0}"
    mcpNoClaude      = "claude was not found on PATH. If it was ever registered, run this yourself: claude mcp remove --scope user deskpass"
    shortcutRemoved  = "Deleted the Start menu shortcut '{0}'."
    shortcutOtherRemoved = "Deleted the Start menu shortcut made in the other language."
    skillRemoved     = "Deleted the Deskpass agent skill {0}."
    skillKept        = "Kept {0}: it has no Deskpass marker, so it was not installed by Deskpass."
    skillRemoveFailed = "The agent skill for Claude Code could not be removed ({0}); it was left as it is. The rest of the uninstall is not affected."
    programRemoved   = "Deleted the program files {0}."
    programLocked    = "Some program files could not be deleted ({0}); most likely your AI client (Claude Code, CodeBuddy, Cursor, ...) is still using Deskpass."
    programNotFound  = "No program files found at {0} (they may already be deleted)."
    dataRemoved      = "Deleted the settings and logs {0}."
    dataLocked       = "Some data could not be deleted ({0})."
    dataKept         = "Kept the settings and logs {0} (add -RemoveData to delete them too)."
    floorKept        = "Kept the registry key HKCU\Software\Deskpass\UnlockFloor on purpose (it stops an old unlock record from being put back). To delete it yourself: {0}"
    notFullyRemoved  = "Not everything was deleted: {0}. Close your AI client (Claude Code, CodeBuddy, Cursor, ...) and the Deskpass settings page, then run uninstall.ps1 again."
    listSeparator    = ", "
    done             = "Uninstall complete."
  }
  "zh-TW" = @{
    shortcutName     = "Deskpass 設定"
    localAppDataBad  = "LOCALAPPDATA 不是存在的完整路徑({0}),為了安全不刪任何東西。"
    unexpectedPath   = "要刪除的路徑 {0} 不是預期的 {1}\{2},為了安全停止。"
    mcpRemoved       = "已移除 Claude Code 的 MCP 註冊「deskpass」(user scope)。"
    mcpNotThere      = "Claude Code 的 MCP 註冊「deskpass」本來就不在,不用移除。"
    mcpRemoveNothing = "claude mcp remove 沒有移除任何註冊(可能本來就沒有):{0}"
    mcpNoClaude      = "PATH 上找不到 claude。如果曾經註冊過,請自己執行:claude mcp remove --scope user deskpass"
    shortcutRemoved  = "已刪除開始功能表捷徑「{0}」。"
    shortcutOtherRemoved = "已刪除另一種語言建立的開始功能表捷徑。"
    skillRemoved     = "已刪除 Deskpass agent skill {0}。"
    skillKept        = "保留 {0}:裡面沒有 Deskpass 標記,不是 Deskpass 裝的。"
    skillRemoveFailed = "無法移除 Claude Code 的 agent skill({0}),已保持原狀。其餘的解除安裝不受影響。"
    programRemoved   = "已刪除程式檔 {0}。"
    programLocked    = "有些程式檔刪不掉({0}):多半是你的 AI client(Claude Code、CodeBuddy、Cursor 等)還在使用 Deskpass。"
    programNotFound  = "沒有找到程式檔 {0}(可能已經刪除)。"
    dataRemoved      = "已刪除設定與日誌 {0}。"
    dataLocked       = "有些資料刪不掉({0})。"
    dataKept         = "保留設定與日誌 {0}(要一併刪除請加 -RemoveData)。"
    floorKept        = "刻意保留登錄機碼 HKCU\Software\Deskpass\UnlockFloor(它讓舊的解除紀錄不能被放回去)。要自己刪除請執行:{0}"
    notFullyRemoved  = "還沒刪乾淨:{0}。請關閉你的 AI client(Claude Code、CodeBuddy、Cursor 等)和 Deskpass 設定網頁後,再執行一次 uninstall.ps1。"
    listSeparator    = "、"
    done             = "解除安裝完成。"
  }
}

# The language rule below mirrors src/ui-language.ts (decideUiLanguage and windowsUiLanguages) exactly; change them together.
# DESKPASS_LANG is used when it is exactly "en" or "zh-TW" (case-sensitive) and any other value is ignored. Otherwise the
# Windows UI languages decide, preferred first: HKCU\Control Panel\Desktop\PreferredUILanguages (REG_MULTI_SZ, present once
# the user picked a display language), else HKCU\Control Panel\Desktop\MuiCached\MachinePreferredUILanguages. Only the first
# entry counts: zh-TW, zh-HK, zh-MO and zh-Hant / zh-Hant-* give Traditional Chinese; anything else, missing or unreadable gives English.
function Read-RegistryList([string]$key, [string]$name) {
  try {
    $item = Get-ItemProperty -LiteralPath $key -Name $name -ErrorAction SilentlyContinue
    if ($null -eq $item) { return @() }
    return @($item.$name | ForEach-Object { "$_".Trim() } | Where-Object { $_.Length -gt 0 })
  } catch {
    return @()
  }
}

# Whether a BCP 47 tag names Traditional Chinese: language zh, then a four-letter script decides (Hant yes, any other no);
# without a script, a region of TW, HK or MO means yes.
function Test-TraditionalChinese([string]$tag) {
  $parts = @($tag.Trim().Replace("_", "-").ToLowerInvariant().Split("-"))
  if ($parts[0] -ne "zh") { return $false }
  $rest = @($parts | Select-Object -Skip 1)
  $scriptTag = @($rest | Where-Object { $_.Length -eq 4 } | Select-Object -First 1)
  if ($scriptTag.Count -gt 0) { return ($scriptTag[0] -eq "hant") }
  return (@($rest | Where-Object { $_ -eq "tw" -or $_ -eq "hk" -or $_ -eq "mo" }).Count -gt 0)
}

function Get-DeskpassLanguage {
  if ($env:DESKPASS_LANG -ceq "en" -or $env:DESKPASS_LANG -ceq "zh-TW") { return $env:DESKPASS_LANG }
  $languages = @(Read-RegistryList "HKCU:\Control Panel\Desktop" "PreferredUILanguages")
  if ($languages.Count -eq 0) {
    $languages = @(Read-RegistryList "HKCU:\Control Panel\Desktop\MuiCached" "MachinePreferredUILanguages")
  }
  if ($languages.Count -gt 0 -and (Test-TraditionalChinese $languages[0])) { return "zh-TW" }
  return "en"
}
$Lang = Get-DeskpassLanguage

# Looks up a message and fills in {0}, {1}, ... A key missing from the table shows as [missing:key] instead of falling back.
function Msg([string]$key) {
  $table = $Messages[$Lang]
  if (-not $table.ContainsKey($key)) { return "[missing:$key]" }
  return ([string]$table[$key]) -f $args
}

function Fail([string]$message) {
  Write-Host $message -ForegroundColor Red
  exit 1
}

# Each stderr line becomes an ErrorRecord; only its message is kept, otherwise Out-String would print the red At/CategoryInfo format (ticket 136).
function Invoke-Native([scriptblock]$command) {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    $output = & $command 2>&1 | ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.Exception.Message } else { $_ } } | Out-String
    return @{ Code = $LASTEXITCODE; Output = $output.Trim() }
  } finally {
    $ErrorActionPreference = $previous
  }
}

if (-not $env:LOCALAPPDATA -or -not [System.IO.Path]::IsPathRooted($env:LOCALAPPDATA) -or -not (Test-Path -LiteralPath $env:LOCALAPPDATA)) {
  Fail (Msg "localAppDataBad" $env:LOCALAPPDATA)
}
$localAppData = [System.IO.Path]::GetFullPath($env:LOCALAPPDATA).TrimEnd('\')
$programDir = Join-Path $localAppData "Programs\Deskpass"
$dataDir = Join-Path $localAppData "deskpass"
$serverPath = Join-Path $programDir "dist\index.js"

# Check before deleting: the path must be exactly the expected one, and never the folder of the old name.
function Assert-Expected([string]$path, [string]$expectedParent, [string]$expectedLeaf) {
  $full = [System.IO.Path]::GetFullPath($path).TrimEnd('\')
  $parent = [System.IO.Path]::GetFullPath($expectedParent).TrimEnd('\')
  # The old-name folder is %LOCALAPPDATA%\computer-use-mcp itself; the name elsewhere in the path (a folder above LOCALAPPDATA) is fine.
  $oldNameDir = Join-Path $localAppData "computer-use-mcp"
  $underOldName = ($full -ieq $oldNameDir) -or $full.StartsWith("$oldNameDir\", [System.StringComparison]::OrdinalIgnoreCase)
  if ((Split-Path -Parent $full) -ine $parent -or (Split-Path -Leaf $full) -ine $expectedLeaf -or $underOldName) {
    Fail (Msg "unexpectedPath" $full $parent $expectedLeaf)
  }
  return $full
}

# Claude Code config folder, decided the same way as in install.ps1: CLAUDE_CONFIG_DIR, else USERPROFILE\.claude, and only a fully
# qualified path counts (a relative one, \path or C:path would resolve against the current directory, which is changed below and
# is not the one install.ps1 ran in). Called inside the try of the skill step, so a bad value is only a warning.
# The next three definitions ($skillMarkerName, Get-ClaudeConfigDir, Test-OwnSkillFolder) are repeated in install.ps1 and uninstall.ps1; change them together
# (each script must run on its own, so they are not shared; test/install-script.test.ts checks that the two copies are identical).
$skillMarkerName = ".deskpass-skill.json"
function Get-ClaudeConfigDir {
  $dir = $null
  if ($env:CLAUDE_CONFIG_DIR) { $dir = $env:CLAUDE_CONFIG_DIR }
  elseif ($env:USERPROFILE) { $dir = Join-Path $env:USERPROFILE ".claude" }
  if (-not $dir -or $dir -notmatch '^([A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)') { return $null }
  return [System.IO.Path]::GetFullPath($dir)
}

# True when the folder is a real one (not a junction or symlink) whose marker file says managedBy = deskpass. Unreadable counts as no.
function Test-OwnSkillFolder($item) {
  if (-not $item.PSIsContainer -or ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) { return $false }
  try {
    $marker = [System.IO.File]::ReadAllText((Join-Path $item.FullName $skillMarkerName)) | ConvertFrom-Json
    return ($marker.managedBy -ceq "deskpass")
  } catch {
    return $false
  }
}

# This script may sit inside the folder it deletes: leave it first, otherwise the folder cannot be deleted because it is the current directory.
Set-Location -LiteralPath $localAppData
[System.Environment]::CurrentDirectory = $localAppData

$remaining = @()

# ---- MCP registration and shortcut ---------------------------------------------------------------------
if (-not $SkipShellIntegration) {
  if (Get-Command claude -ErrorAction SilentlyContinue) {
    $result = Invoke-Native { claude mcp remove --scope user deskpass }
    if ($result.Code -eq 0) {
      Write-Host (Msg "mcpRemoved")
    } elseif ($result.Output -match 'No MCP server named') {
      Write-Host (Msg "mcpNotThere") -ForegroundColor Yellow
    } else {
      Write-Host (Msg "mcpRemoveNothing" $result.Output) -ForegroundColor Yellow
    }
  } else {
    Write-Host (Msg "mcpNoClaude") -ForegroundColor Yellow
  }

  $startMenuDir = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"
  # The shortcut of either language is removed, whichever language installed it.
  foreach ($language in $Messages.Keys) {
    $shortcutName = $Messages[$language].shortcutName
    $shortcutPath = Join-Path $startMenuDir "$shortcutName.lnk"
    if (Test-Path -LiteralPath $shortcutPath) {
      $shortcutPath = Assert-Expected $shortcutPath $startMenuDir "$shortcutName.lnk"
      Remove-Item -LiteralPath $shortcutPath -Force
      # The other language's name is not shown: it would put its script (CJK) into English output.
      if ($language -eq $Lang) { Write-Host (Msg "shortcutRemoved" $shortcutName) } else { Write-Host (Msg "shortcutOtherRemoved") }
    }
  }
}

# ---- Agent skill in the Claude Code config folder ------------------------------------------------------
# Deleted only when it is a real folder (not a junction or symlink, which could lead anywhere) whose marker says managedBy = deskpass.
# The folder is renamed aside first and the renamed copy is deleted: when another process is using it the rename fails as a whole and
# the folder, the marker included, stays (deleting in place would remove the files, marker first or last, and then fail on the folder).
# Whatever goes wrong in this step is only a warning; the program files below are still removed.
try {
  $configDir = Get-ClaudeConfigDir
  if ($configDir) {
    $skillsDir = Join-Path $configDir "skills"
    $skillTarget = Join-Path $skillsDir "deskpass"
    $existing = Get-Item -LiteralPath $skillTarget -Force -ErrorAction SilentlyContinue
    if ($null -ne $existing) {
      if (Test-OwnSkillFolder $existing) {
        $asideName = ".deskpass-skill-old-" + [DateTime]::Now.Ticks
        Rename-Item -LiteralPath $skillTarget -NewName $asideName
        # The skill is gone under its own name now; a renamed copy that cannot be deleted is swept by the next install.
        Remove-Item -LiteralPath (Join-Path $skillsDir $asideName) -Recurse -Force -ErrorAction SilentlyContinue
        Write-Host (Msg "skillRemoved" $skillTarget)
      } else {
        Write-Host (Msg "skillKept" $skillTarget) -ForegroundColor Yellow
      }
    }
  }
} catch {
  Write-Host (Msg "skillRemoveFailed" $_.Exception.Message) -ForegroundColor Yellow
}

# ---- Program files -------------------------------------------------------------------------------------
if (Test-Path -LiteralPath $programDir) {
  $programDir = Assert-Expected $programDir (Join-Path $localAppData "Programs") "Deskpass"
  try {
    Remove-Item -LiteralPath $programDir -Recurse -Force -ErrorAction Stop
    Write-Host (Msg "programRemoved" $programDir)
  } catch {
    $remaining += $programDir
    Write-Host (Msg "programLocked" $_.Exception.Message) -ForegroundColor Yellow
  }
} else {
  Write-Host (Msg "programNotFound" $programDir)
}

# ---- Data (deleted only with -RemoveData) --------------------------------------------------------------
if ($RemoveData) {
  if (Test-Path -LiteralPath $dataDir) {
    $dataDir = Assert-Expected $dataDir $localAppData "deskpass"
    try {
      Remove-Item -LiteralPath $dataDir -Recurse -Force -ErrorAction Stop
      Write-Host (Msg "dataRemoved" $dataDir)
    } catch {
      $remaining += $dataDir
      Write-Host (Msg "dataLocked" $_.Exception.Message) -ForegroundColor Yellow
    }
  }
  # The unlock floor in the registry is not data this script deletes: say so, and how to delete it by hand.
  Write-Host (Msg "floorKept" 'reg delete "HKCU\Software\Deskpass\UnlockFloor" /f')
} elseif (Test-Path -LiteralPath $dataDir) {
  Write-Host (Msg "dataKept" $dataDir)
}

Write-Host ""
if ($remaining.Count -gt 0) {
  Write-Host (Msg "notFullyRemoved" ($remaining -join (Msg "listSeparator"))) -ForegroundColor Yellow
  exit 1
}
Write-Host (Msg "done") -ForegroundColor Green
exit 0
