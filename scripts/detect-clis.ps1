#Requires -Version 5.1
<#
.SYNOPSIS
  PowerShell wrapper for Local AI CLI Radar detector (scripts/detect_clis.py).
.EXAMPLE
  .\scripts\detect-clis.ps1
  .\scripts\detect-clis.ps1 --primary-only
#>
[CmdletBinding()]
param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$PassThruArgs
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$pyScript = Join-Path $scriptDir 'detect_clis.py'

$pythonCmd = Get-Command python -ErrorAction SilentlyContinue
if (-not $pythonCmd) {
  $pythonCmd = Get-Command python3 -ErrorAction SilentlyContinue
}
if (-not $pythonCmd) {
  throw 'Python 3 executable not found in PATH.'
}

$env:PYTHONUTF8 = '1'
& $pythonCmd.Source $pyScript @PassThruArgs
exit $LASTEXITCODE
