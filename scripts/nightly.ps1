# `schedule` asks omega durable-task due-run whether tonight is due (queued once per night), resumes an unfinished run first,
# and moves lastRunAt forward only after a night succeeds, so a late or repeated firing is safe and a failed night is retried.
# Register it with Windows Task Scheduler, for example (it can fire as often as every 30 minutes):
#   schtasks /Create /SC MINUTE /MO 30 /TN NightGate /TR "pwsh -File D:\Work\Project_Apps\NightShift\scripts\nightly.ps1"
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
node --env-file-if-exists=.env src/run.js schedule
exit $LASTEXITCODE
