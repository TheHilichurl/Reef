$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $RepoRoot
try {
    Write-Output "[1/4] Running full workspace verification..."
    & (Join-Path $PSScriptRoot "verify_workspace.ps1")
    if ($LASTEXITCODE -ne 0) { throw "verify_workspace.ps1 failed" }

    Write-Output "[2/4] Building optimized release binary (reef.exe)..."
    cargo build --release -p desktop-app
    if ($LASTEXITCODE -ne 0) { throw "cargo build --release failed" }

    $releaseExe = Join-Path $RepoRoot "target\release\reef.exe"
    $sizeMb = [Math]::Round((Get-Item $releaseExe).Length / 1MB, 2)
    Write-Output "[3/4] Release binary ready: $releaseExe ($sizeMb MB)"

    Write-Output "[4/4] Release CLI smoke check..."
    & $releaseExe --version
    if ($LASTEXITCODE -ne 0) { throw "release binary version check failed" }

    Write-Output ""
    Write-Output "BUILD SUCCESSFUL."
    Write-Output "Launch Reef-IDE:  $releaseExe ide `"$RepoRoot`""
    Write-Output "Start background daemon: $releaseExe daemon"
    Write-Output "Standalone MCP stdio Server: $releaseExe mcp-stdio"
} finally {
    Pop-Location
}
