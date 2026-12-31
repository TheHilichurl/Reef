$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $RepoRoot
try {
    Write-Output "[1/3] Running Rust workspace unit & integration tests (6 crates)..."
    cargo test --workspace
    if ($LASTEXITCODE -ne 0) { throw "cargo test --workspace failed" }

    Write-Output "[2/3] Verifying Reef IDE extensions (Themes, Brand/Icon Engine, Reefy SDK, WS Bridge, FIM, Inline Review, Formatter & Workbench)..."
    foreach ($f in @("brand.js", "icon_engine.js", "model_icons.js", "formatter.js", "fim_provider.js", "inline_review.js", "reefy_ws_bridge.js", "reefy\ReefCompanionEngine.js", "reefy\ReefCompanionEngine.mjs", "reefy\reefy-stage.mjs", "settings_panel.js", "extension.js", "webview.js")) {
        node --check "ide-extensions\reef-workbench\$f"
        if ($LASTEXITCODE -ne 0) { throw "$f syntax check failed" }
    }
    node scripts\test_ide_workbench.mjs
    if ($LASTEXITCODE -ne 0) { throw "test_ide_workbench.mjs failed" }

    Write-Output "[3/3] Checking Reef 1.5.6 CLI health..."
    $env:REEF_WORKSPACE = $RepoRoot
    cargo run -q -p desktop-app --bin reef -- health | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "desktop-app health check failed" }

    Write-Output "ALL WORKSPACE CHECKS PASSED."
} finally {
    Pop-Location
}
