# Clear the dev-run logs and state so the unattended run starts clean. Keeps runs/.gitkeep.
# The earlier logs stay in git history. Run this once, right before the long run.
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
Get-ChildItem runs -Force | Where-Object { $_.Name -ne '.gitkeep' } | Remove-Item -Recurse -Force
Write-Host 'runs/ is clean:'
Get-ChildItem runs -Force | Select-Object -ExpandProperty Name
