$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
$SourceDir = Join-Path $Root "openai-plugin\calibmcp"
$OutZip = Join-Path $Root "calibmcp-openai-plugin.zip"

if (Test-Path $OutZip) {
  Remove-Item $OutZip -Force
}

$zip = [System.IO.Compression.ZipFile]::Open($OutZip, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  $files = Get-ChildItem -Path $SourceDir -Recurse -File
  foreach ($f in $files) {
    $rel = $f.FullName.Substring($SourceDir.Length + 1).Replace('\', '/')
    $entryName = "calibmcp/$rel"
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $f.FullName, $entryName, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
    Write-Output "Added: $entryName"
  }
} finally {
  $zip.Dispose()
}

Write-Output "Packaged POSIX ZIP: $OutZip"
