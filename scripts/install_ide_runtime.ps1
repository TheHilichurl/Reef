$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$RuntimeDir = Join-Path $RepoRoot "ide-runtime"
$ZipPath = Join-Path $env:TEMP "VSCodium-win32-x64-reef.zip"

Write-Host "[1/4] Fetching latest VSCodium Windows x64 Portable release metadata..."
$rel = Invoke-RestMethod -Uri "https://api.github.com/repos/VSCodium/vscodium/releases/latest" -Headers @{ "User-Agent" = "Reef-Installer" } -TimeoutSec 30
$asset = $rel.assets | Where-Object { $_.name -match '^VSCodium-win32-x64-.*\.zip$' } | Select-Object -First 1
if (-not $asset) { throw "Could not find VSCodium Windows x64 zip asset." }

$url = $asset.browser_download_url
$sizeMb = [Math]::Round($asset.size / 1MB, 1)
Write-Host "[2/4] Downloading $($asset.name) ($sizeMb MB) from $url ..."
curl.exe -L --fail --retry 3 --silent --show-error -o $ZipPath $url
if ($LASTEXITCODE -ne 0) { throw "Download failed with exit code $LASTEXITCODE" }

Write-Host "[3/4] Extracting standalone IDE runtime into $RuntimeDir ..."
if (Test-Path $RuntimeDir) { Remove-Item -Recurse -Force $RuntimeDir }
New-Item -ItemType Directory -Force -Path $RuntimeDir | Out-Null
tar.exe -xf $ZipPath -C $RuntimeDir
if ($LASTEXITCODE -ne 0) {
    Expand-Archive -Path $ZipPath -DestinationPath $RuntimeDir -Force
}
Remove-Item -Force $ZipPath -ErrorAction SilentlyContinue

# Create portable data folders inside workspace ide-runtime/ so everything stays 100% self-contained!
New-Item -ItemType Directory -Force -Path (Join-Path $RuntimeDir "data\user-data\User") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $RuntimeDir "data\extensions") | Out-Null

Write-Host "[4/4] Rebranding product.json as Reef & generating RGB Coral icons..."
$prodPath = Join-Path $RuntimeDir "resources\app\product.json"
if (Test-Path $prodPath) {
    $prod = Get-Content $prodPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $prod.nameShort = "Reef"
    $prod.nameLong = "Reef"
    $prod.applicationName = "reef"
    $prod.dataFolderName = ".reef"
    $prod.win32DirName = "Reef"
    $prod.win32NameVersion = "Reef"
    $prod | ConvertTo-Json -Depth 12 | Set-Content -Path $prodPath -Encoding UTF8
}
if (Get-Command node -ErrorAction SilentlyContinue) {
    node (Join-Path $RepoRoot "scripts\generate_app_icons.mjs") obsidian | Out-Null
}

$exe = Join-Path $RuntimeDir "VSCodium.exe"
if (-not (Test-Path $exe)) { throw "Extraction succeeded but VSCodium.exe not found in $RuntimeDir" }
Write-Host "SUCCESS: Standalone Reef IDE runtime installed at $RuntimeDir (version $($rel.tag_name))."
