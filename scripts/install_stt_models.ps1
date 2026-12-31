<#
.SYNOPSIS
    Downloads optional offline Whisper-Small INT8 ONNX models for ReefSTT 2.0 into STT\models\whisper-small\.
.DESCRIPTION
    Needed only when building Reef IDE from source (git clone).
    Pre-built Windows installers (Reef-Setup-*-x64.exe) already bundle these files.
#>
$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$Dst = Join-Path $RepoRoot "STT\models\whisper-small"
New-Item -ItemType Directory -Force -Path $Dst | Out-Null

$Base = "https://huggingface.co/onnx-community/whisper-small/resolve/main"
$Files = @(
    @{ Remote = "config.json"; Local = "config.json" },
    @{ Remote = "preprocessor_config.json"; Local = "preprocessor_config.json" },
    @{ Remote = "tokenizer.json"; Local = "tokenizer.json" },
    @{ Remote = "onnx/encoder_model_int8.onnx"; Local = "encoder_model_int8.onnx" },
    @{ Remote = "onnx/decoder_model_merged_int8.onnx"; Local = "decoder_model_merged_int8.onnx" }
)

foreach ($f in $Files) {
    $out = Join-Path $Dst $f.Local
    if ((Test-Path $out) -and (Get-Item $out).Length -gt 100) {
        Write-Host "[skip] $($f.Local) already exists"
        continue
    }
    $url = "$Base/$($f.Remote)"
    Write-Host "[download] $($f.Local) <- $url"
    curl.exe -L --fail --retry 3 --progress-bar -o $out $url
    if ($LASTEXITCODE -ne 0) { throw "Failed to download $($f.Local) from $url" }
}

Write-Host "SUCCESS: Offline Whisper-Small INT8 models installed at $Dst"
