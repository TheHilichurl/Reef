<#
.SYNOPSIS
    Packages a clean, standalone Windows x64 distribution of Reef IDE (ZIP and/or 1-click Setup .exe).
.DESCRIPTION
    Assembles a sanitized staging directory (Reef.exe zero-flash GUI launcher, bin\reef.exe daemon,
    ide-runtime with synced reef-workbench & reef-theme-pack, native OCR\ReefOCR.exe + models + DLLs,
    offline STT\models\whisper-small, clean default configs, recipes, and assets).
    Zero personal settings, zero secrets, zero workspace paths.
#>
param(
    [string]$Version = "1.5.2",
    [switch]$SkipBuild,
    [switch]$SkipZip,
    [switch]$BuildInstaller
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $RepoRoot
try {
    if (-not $SkipBuild) {
        Write-Output "[1/5] Building release reef.exe & reef-ide.exe..."
        $relExe = Join-Path $RepoRoot "target\release\reef.exe"
        $oldExe = Join-Path $RepoRoot "target\release\reef.old.exe"
        if (Test-Path $oldExe) { Remove-Item -Force $oldExe -ErrorAction SilentlyContinue }
        if (Test-Path $relExe) {
            try { Move-Item -Force $relExe $oldExe -ErrorAction Stop } catch {}
        }
        $prevRustFlags = $env:RUSTFLAGS
        $remapFlags = "--remap-path-prefix=$env:USERPROFILE=/build --remap-path-prefix=$RepoRoot=/src"
        $env:RUSTFLAGS = if ($prevRustFlags) { "$prevRustFlags $remapFlags" } else { $remapFlags }
        try {
            cargo build --release -p desktop-app
            if ($LASTEXITCODE -ne 0) { throw "cargo build --release failed" }
        } finally {
            $env:RUSTFLAGS = $prevRustFlags
        }
        if (Test-Path $oldExe) { Remove-Item -Force $oldExe -ErrorAction SilentlyContinue }
    }

    $reefExe = Join-Path $RepoRoot "target\release\reef.exe"
    $reefGuiExe = Join-Path $RepoRoot "target\release\reef-ide.exe"
    if (-not (Test-Path $reefExe)) { throw "Missing $reefExe" }
    if (-not (Test-Path $reefGuiExe)) { throw "Missing $reefGuiExe" }

    Write-Output "[2/5] Syncing built-in extensions & Reefy workbench overlay into ide-runtime..."
    $extRoot = Join-Path $RepoRoot "ide-runtime\resources\app\extensions"
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue `
        (Join-Path $extRoot "reef-workbench"),
        (Join-Path $extRoot "reef-theme-pack")
    Copy-Item -Recurse -Force (Join-Path $RepoRoot "ide-extensions\reef-workbench") (Join-Path $extRoot "reef-workbench")
    Copy-Item -Recurse -Force (Join-Path $RepoRoot "ide-extensions\reef-theme-pack") (Join-Path $extRoot "reef-theme-pack")
    $wbReefyDst = Join-Path $RepoRoot "ide-runtime\resources\app\out\vs\code\electron-browser\workbench\reefy"
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $wbReefyDst
    Copy-Item -Recurse -Force (Join-Path $RepoRoot "ide-extensions\reef-workbench\reefy") $wbReefyDst

    Write-Output "[3/5] Assembling sanitized standalone staging directory..."
    $distRoot = Join-Path $RepoRoot "dist"
    $stage = Join-Path $distRoot "Reef-stage"
    $zipPath = Join-Path $distRoot "Reef-$Version-win64.zip"
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $stage
    if (-not $SkipZip) { Remove-Item -Force -ErrorAction SilentlyContinue $zipPath }
    New-Item -ItemType Directory -Force -Path `
        (Join-Path $stage "bin"),
        (Join-Path $stage "config"),
        (Join-Path $stage "OCR"),
        (Join-Path $stage "recipes"),
        (Join-Path $stage "assets"),
        (Join-Path $stage "ide-extensions") | Out-Null

    Copy-Item -Force $reefGuiExe (Join-Path $stage "Reef.exe")
    Copy-Item -Force $reefExe (Join-Path $stage "bin\reef.exe")
    Copy-Item -Force (Join-Path $RepoRoot "Launch-Reef.cmd") (Join-Path $stage "Launch-Reef.cmd")
    Copy-Item -Force (Join-Path $RepoRoot "README.md") (Join-Path $stage "README.md")
    Copy-Item -Recurse -Force (Join-Path $RepoRoot "assets\*") (Join-Path $stage "assets\")
    Copy-Item -Recurse -Force (Join-Path $RepoRoot "recipes\*") (Join-Path $stage "recipes\")
    Copy-Item -Recurse -Force (Join-Path $RepoRoot "ide-extensions\reef-workbench") (Join-Path $stage "ide-extensions\reef-workbench")
    Copy-Item -Recurse -Force (Join-Path $RepoRoot "ide-extensions\reef-theme-pack") (Join-Path $stage "ide-extensions\reef-theme-pack")

    # Always ship clean neutral default configs (NEVER personal local configs, tokens, or paths)
    Copy-Item -Force (Join-Path $RepoRoot "config\system.default.toml") (Join-Path $stage "config\system.toml")
    Copy-Item -Force (Join-Path $RepoRoot "config\system.default.toml") (Join-Path $stage "config\system.default.toml")
    Copy-Item -Force (Join-Path $RepoRoot "config\providers.default.toml") (Join-Path $stage "config\providers.toml")
    Copy-Item -Force (Join-Path $RepoRoot "config\providers.default.toml") (Join-Path $stage "config\providers.default.toml")
    Copy-Item -Force (Join-Path $RepoRoot "config\mcp_servers.default.json") (Join-Path $stage "config\mcp_servers.json")
    Copy-Item -Force (Join-Path $RepoRoot "config\mcp_servers.default.json") (Join-Path $stage "config\mcp_servers.default.json")

    # Copy native ReefOCR.exe + runtime models & DLLs (skip C++ source & build artifacts)
    foreach ($ocrItem in @("ReefOCR.exe", "models", "THIRD_PARTY_NOTICES.txt")) {
        $src = Join-Path $RepoRoot "OCR\$ocrItem"
        if (Test-Path $src) { Copy-Item -Recurse -Force $src (Join-Path $stage "OCR\$ocrItem") }
    }
    Get-ChildItem -File (Join-Path $RepoRoot "OCR") -Filter "*.dll" -ErrorAction SilentlyContinue | ForEach-Object {
        Copy-Item -Force $_.FullName (Join-Path $stage "OCR\$($_.Name)")
    }

    # Copy offline Rust ReefSTT 2.0 Whisper-Small KV-Cache ONNX models if installed
    $sttSrc = Join-Path $RepoRoot "STT\models\whisper-small"
    if (Test-Path $sttSrc) {
        New-Item -ItemType Directory -Force -Path (Join-Path $stage "STT\models") | Out-Null
        Copy-Item -Recurse -Force $sttSrc (Join-Path $stage "STT\models\whisper-small")
    }

    # Copy ide-runtime excluding personal data/ directory entirely (fresh user-data/ & extensions/ created below)
    $rtStage = Join-Path $stage "ide-runtime"
    $robocopyArgs = @(
        (Join-Path $RepoRoot "ide-runtime"),
        $rtStage,
        "/E", "/R:1", "/W:1", "/NFL", "/NDL", "/NJH", "/NJS", "/NC", "/NS",
        "/XD", "data",
        "/XF", "Singleton*", "*.lock", "lockfile", "LOCK"
    )
    & robocopy @robocopyArgs | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy ide-runtime failed with exit code $LASTEXITCODE" }

    # Create clean empty portable data/ skeleton + default settings.json (zero personal machineid/WebStorage/history)
    New-Item -ItemType Directory -Force -Path (Join-Path $rtStage "data\extensions") | Out-Null
    $stagedSettings = Join-Path $rtStage "data\user-data\User\settings.json"
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $stagedSettings) | Out-Null
    $cleanSettings = [ordered]@{
        "workbench.colorTheme" = "Reef Obsidian Dark"
        "workbench.iconTheme" = "symbols"
        "workbench.startupEditor" = "none"
        "workbench.sideBar.location" = "left"
        "workbench.secondarySideBar.defaultVisibility" = "visible"
        "telemetry.telemetryLevel" = "off"
        "security.workspace.trust.enabled" = $false
        "workbench.tips.enabled" = $false
        "workbench.welcomePage.walkthroughs.openOnInstall" = $false
        "chat.disableAIFeatures" = $true
        "chat.commandCenter.enabled" = $false
        "update.mode" = "none"
        "git.openRepositoryInParentFolders" = "never"
        "editor.minimap.enabled" = $false
        "editor.fontFamily" = "'Cascadia Code', 'JetBrains Mono', Consolas, monospace"
        "editor.fontSize" = 13.5
        "editor.lineHeight" = 21
        "workbench.editor.showTabs" = "multiple"
        "terminal.integrated.defaultProfile.windows" = "PowerShell"
    }
    [IO.File]::WriteAllText($stagedSettings, ($cleanSettings | ConvertTo-Json -Depth 10), [Text.UTF8Encoding]::new($false))

    if (-not $SkipZip) {
        Write-Output "[4/5] Compressing portable ZIP $zipPath..."
        Add-Type -AssemblyName System.IO.Compression
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [System.IO.Compression.ZipFile]::CreateFromDirectory(
            $stage,
            $zipPath,
            [System.IO.Compression.CompressionLevel]::Fastest,
            $true
        )
        $sizeMb = [math]::Round((Get-Item $zipPath).Length / 1MB, 2)
        Write-Output "PACKAGED_ZIP_OK: $zipPath ($sizeMb MB)"
    }

    if ($BuildInstaller) {
        Write-Output "[5/5] Compiling 1-click Inno Setup installer dist\Reef-Setup-$Version-x64.exe..."
        $iscc = @(
            "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
            "C:\Program Files (x86)\Inno Setup 6\ISCC.exe",
            "C:\Program Files\Inno Setup 6\ISCC.exe",
            (Get-Command iscc.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue)
        ) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
        if (-not $iscc) {
            throw "Inno Setup 6 (ISCC.exe) not found. Install via: winget install --id JRSoftware.InnoSetup -e"
        }
        $iss = Join-Path $RepoRoot "installer\reef_setup.iss"
        & $iscc "/DMyAppVersion=$Version" "/DStageDir=$stage" $iss
        if ($LASTEXITCODE -ne 0) { throw "ISCC.exe failed with exit code $LASTEXITCODE" }
        $exeOut = Join-Path $distRoot "Reef-Setup-$Version-x64.exe"
        $exeMb = [math]::Round((Get-Item $exeOut).Length / 1MB, 2)
        Write-Output "PACKAGED_INSTALLER_OK: $exeOut ($exeMb MB)"
    }

    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $stage
} finally {
    Pop-Location
}
