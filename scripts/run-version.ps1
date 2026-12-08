<#
.SYNOPSIS
  Run one tagged version of Technician (API + built web app on one port).

.DESCRIPTION
  Each version gets its own folder (a git worktree next to this repo, in
  ..\technician-versions\<tag>) and its own database (<folder>\.data), because
  later versions change the database schema. Versions never share data.

.EXAMPLE
  .\scripts\run-version.ps1 v0.1.0
  .\scripts\run-version.ps1 v0.2.0 -Seed          # load the demo machine first
  .\scripts\run-version.ps1 -List                  # show available versions
#>
param(
  [string]$Tag,
  [int]$Port = 3001,
  [switch]$Seed,
  [switch]$List
)
# Not 'Stop': Windows PowerShell 5.1 treats any stderr line from git/npm as an error.
# Failures are checked with $LASTEXITCODE instead.
$ErrorActionPreference = 'Continue'
$repo = Split-Path $PSScriptRoot -Parent

if ($List -or -not $Tag) {
  Write-Host "Available versions:"
  git -C $repo tag -n1 --sort=version:refname
  if (-not $Tag) { return }
}

$root = Join-Path (Split-Path $repo -Parent) 'technician-versions'
$dir = Join-Path $root $Tag
if (-not (Test-Path $dir)) {
  New-Item -ItemType Directory -Force $root | Out-Null
  git -C $repo worktree add --detach $dir $Tag 2>&1 | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "Unknown version '$Tag'. Use -List to see versions." }
}

Push-Location $dir
try {
  if (-not (Test-Path 'node_modules')) { npm install --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { throw 'npm install failed' } }
  if (-not (Test-Path 'apps\web\dist\index.html')) { npm run build --workspace @technician/web; if ($LASTEXITCODE -ne 0) { throw 'web build failed' } }

  $env:PORT = "$Port"
  $env:WEB_DIST = Join-Path $dir 'apps\web\dist'
  $env:TECHNICIAN_DATA_DIR = Join-Path $dir '.data'
  $env:PUBLIC_BASE_URL = "http://localhost:$Port"

  if ($Seed) { npm run seed --workspace @technician/api }
  Write-Host ""
  Write-Host "Technician $Tag on http://localhost:$Port  (data: $($env:TECHNICIAN_DATA_DIR))"
  Write-Host "First start prints the admin password. Stop with Ctrl+C."
  npm run start --workspace @technician/api
}
finally {
  Pop-Location
}
