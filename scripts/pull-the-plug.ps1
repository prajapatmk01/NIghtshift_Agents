# Pull-the-plug rehearsal: start a fresh night, kill the whole process tree at a chosen step, then resume.
#   powershell -File scripts/pull-the-plug.ps1 -At fixer   # kill while Tirion is working in the Fixer
#   powershell -File scripts/pull-the-plug.ps1 -At gate    # kill while the Gate waits for SonarQube
# Everything it prints comes from runs/night.log. Nothing is staged.
param([ValidateSet('fixer', 'gate')][string]$At = 'fixer')
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)

$pattern = if ($At -eq 'fixer') { 'fixer\s+handing the (issue|package) change to Tirion' } else { 'gate\s+waiting for SonarQube gate' }
$logFile = 'runs\night.log'
$before = if (Test-Path $logFile) { (Get-Content $logFile).Count } else { 0 }
$newLines = { if (Test-Path $logFile) { Get-Content $logFile | Select-Object -Skip $before } else { @() } }

$proc = Start-Process node -ArgumentList '--env-file-if-exists=.env', 'src/run.js', 'start' -PassThru -NoNewWindow `
  -RedirectStandardOutput 'runs\rehearsal.out' -RedirectStandardError 'runs\rehearsal.err'
Write-Host "started pid $($proc.Id), waiting for: $At"

$deadline = (Get-Date).AddMinutes(10)
while ((Get-Date) -lt $deadline) {
  if ($proc.HasExited) { throw "the run ended before reaching $At" }
  if (& $newLines | Select-String -Pattern $pattern -Quiet) { break }
  Start-Sleep -Milliseconds 300
}
if ((Get-Date) -ge $deadline) { throw "never reached $At" }

taskkill /PID $proc.Id /T /F | Out-Null
$killedAt = (Get-Date).ToUniversalTime().ToString('o')
Write-Host "KILLED the process tree at $killedAt"
Start-Sleep -Seconds 2

Write-Host 'restarting with: resume'
# Omega prints a harmless warning on stderr; do not let it stop this script.
$ErrorActionPreference = 'Continue'
node --env-file-if-exists=.env src/run.js resume 2>&1 | Where-Object { $_ -match '^status' -or $_ -match 'rror' -and $_ -notmatch 'OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT' }
$ErrorActionPreference = 'Stop'
Write-Host '--- log of this rehearsal'
& $newLines | Where-Object { $_ -notmatch ' step ' }
Remove-Item 'runs\rehearsal.out', 'runs\rehearsal.err' -ErrorAction SilentlyContinue
