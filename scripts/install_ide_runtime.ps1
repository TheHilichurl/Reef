param(
    [string]$Version = "1.5.6"
)
$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$RuntimeDir = Join-Path $RepoRoot "ide-runtime"
$ZipPath = Join-Path $env:TEMP "VSCodium-win32-x64-reef.zip"

Write-Host "[1/5] Fetching latest portable Electron IDE runtime metadata..."
$rel = Invoke-RestMethod -Uri "https://api.github.com/repos/VSCodium/vscodium/releases/latest" -Headers @{ "User-Agent" = "Reef-Installer" } -TimeoutSec 30
$asset = $rel.assets | Where-Object { $_.name -match '^VSCodium-win32-x64-.*\.zip$' } | Select-Object -First 1
if (-not $asset) { throw "Could not find portable runtime zip asset." }

$url = $asset.browser_download_url
$sizeMb = [Math]::Round($asset.size / 1MB, 1)
Write-Host "[2/5] Downloading $($asset.name) ($sizeMb MB) from $url ..."
curl.exe -L --fail --retry 3 --silent --show-error -o $ZipPath $url
if ($LASTEXITCODE -ne 0) { throw "Download failed with exit code $LASTEXITCODE" }

Write-Host "[3/5] Extracting standalone IDE runtime into $RuntimeDir ..."
if (Test-Path $RuntimeDir) { Remove-Item -Recurse -Force $RuntimeDir }
New-Item -ItemType Directory -Force -Path $RuntimeDir | Out-Null
tar.exe -xf $ZipPath -C $RuntimeDir
if ($LASTEXITCODE -ne 0) {
    Expand-Archive -Path $ZipPath -DestinationPath $RuntimeDir -Force
}
Remove-Item -Force $ZipPath -ErrorAction SilentlyContinue

# Create portable data folders inside workspace ide-runtime/ so everything stays 100% self-contained
New-Item -ItemType Directory -Force -Path (Join-Path $RuntimeDir "data\user-data\User") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $RuntimeDir "data\extensions") | Out-Null

Write-Host "[4/5] Rebranding product.json, VisualElementsManifest & generating canonical Reef icons..."
$prodPath = Join-Path $RuntimeDir "resources\app\product.json"
if (Test-Path $prodPath) {
    $prod = Get-Content $prodPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $prod.nameShort = "Reef"
    $prod.nameLong = "Reef"
    $prod.applicationName = "reef"
    $prod.dataFolderName = ".reef"
    $prod.urlProtocol = "reef"
    $prod.win32DirName = "Reef"
    $prod.win32NameVersion = "Reef"
    $prod.win32AppUserModelId = "Reef.IDE"
    $prod.win32MutexName = "reef"
    $prod.win32RegValueName = "Reef"
    $prod.win32ShellNameShort = "Reef"
    $prod | ConvertTo-Json -Depth 12 | Set-Content -Path $prodPath -Encoding UTF8
}

$oldManifest = Join-Path $RuntimeDir "VSCodium.VisualElementsManifest.xml"
$newManifest = Join-Path $RuntimeDir "Reef.VisualElementsManifest.xml"
@"
<Application xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
	<VisualElements
		BackgroundColor="#0e1015"
		ShowNameOnSquare150x150Logo="on"
		Square150x150Logo="resources\app\resources\win32\code_150x150.png"
		Square70x70Logo="resources\app\resources\win32\code_70x70.png"
		ForegroundText="light"
		ShortDisplayName="Reef" />
</Application>
"@ | Set-Content -Path $newManifest -Encoding UTF8
if (Test-Path $oldManifest) { Remove-Item -Force $oldManifest -ErrorAction SilentlyContinue }

if (Get-Command node -ErrorAction SilentlyContinue) {
    node (Join-Path $RepoRoot "scripts\generate_app_icons.mjs") obsidian | Out-Null
}

Write-Host "[5/5] Renaming host executable to Reef.exe and stamping PE icon + Task Manager metadata..."
$oldExe = Join-Path $RuntimeDir "VSCodium.exe"
$reefHostExe = Join-Path $RuntimeDir "Reef.exe"
if (Test-Path $oldExe) {
    Move-Item -Force $oldExe $reefHostExe
}
if (-not (Test-Path $reefHostExe)) { throw "Extraction succeeded but Reef.exe not found in $RuntimeDir" }

$rcedit = Join-Path $RepoRoot "scripts\tools\rcedit-x64.exe"
if (-not (Test-Path $rcedit)) {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $rcedit) | Out-Null
    curl.exe -L --fail --retry 3 --silent --show-error -o $rcedit "https://github.com/electron/rcedit/releases/download/v2.0.0/rcedit-x64.exe"
}
$iconIco = Join-Path $RepoRoot "assets\reef-icon.ico"
if ((Test-Path $rcedit) -and (Test-Path $iconIco)) {
    & $rcedit $reefHostExe `
        --set-icon $iconIco `
        --set-version-string FileDescription "Reef" `
        --set-version-string ProductName "Reef" `
        --set-version-string CompanyName "Reef" `
        --set-version-string InternalName "Reef" `
        --set-version-string OriginalFilename "Reef.exe" `
        --set-file-version "$Version.0" `
        --set-product-version "$Version.0"
    if ($LASTEXITCODE -ne 0) { throw "rcedit failed to stamp $reefHostExe" }
}

Write-Host "SUCCESS: Standalone Reef IDE runtime installed at $RuntimeDir (Reef.exe branded)."
