$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$Runtime = Join-Path $Root ".kerno-runtime"
$PnpmVersion = "12.18.0"

function Get-CommandPath($Name) {
  $Command = Get-Command $Name -ErrorAction SilentlyContinue
  if ($Command) { return $Command.Source }
  return $null
}

$NodePath = Get-CommandPath "node"
$NpmPath = Get-CommandPath "npm"
$UseLocalNode = $true
if ($NodePath -and $NpmPath) {
  $NodeVerOut = (& $NodePath --version 2>$null)
  if ($LASTEXITCODE -eq 0 -and $NodeVerOut) {
    $NodeMajor = [int]($NodeVerOut.Trim().TrimStart("v").Split(".")[0])
    $UseLocalNode = $NodeMajor -lt 20
  }
}

if ($UseLocalNode) {
  $ExistingLocalNode = Join-Path $Runtime "node"
  $ExistingNodeExe = Join-Path $ExistingLocalNode "node.exe"
  $ExistingNpmCmd = Join-Path $ExistingLocalNode "npm.cmd"
  if ((Test-Path $ExistingNodeExe) -and (Test-Path $ExistingNpmCmd)) {
    $ExistingVerOut = (& $ExistingNodeExe --version 2>$null)
    if ($LASTEXITCODE -eq 0 -and $ExistingVerOut) {
      $ExistingMajor = [int]($ExistingVerOut.Trim().TrimStart("v").Split(".")[0])
      if ($ExistingMajor -ge 20) {
        $NodePath = $ExistingNodeExe
        $NpmPath = $ExistingNpmCmd
        $UseLocalNode = $false
      }
    }
  }
}

if ($UseLocalNode) {
  $Arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  switch ($Arch.ToUpperInvariant()) {
    "AMD64" { $NodeArch = "x64" }
    "ARM64" { $NodeArch = "arm64" }
    default { throw "Automatic Node.js setup is not supported on Windows architecture '$Arch'." }
  }

  Write-Host "Finding the latest Node.js 22 release..."
  $Releases = Invoke-RestMethod "https://nodejs.org/dist/index.json"
  $Release = $Releases | Where-Object { $_.version -match '^v22\.' } | Select-Object -First 1
  if (-not $Release) { throw "Could not find a Node.js 22 release." }
  $Archive = "node-$($Release.version)-win-$NodeArch.zip"
  $DownloadDir = Join-Path $Runtime "download"
  New-Item -ItemType Directory -Force -Path $DownloadDir | Out-Null
  $ArchivePath = Join-Path $DownloadDir $Archive
  $ChecksumsPath = Join-Path $DownloadDir "SHASUMS256.txt"

  Write-Host "Downloading Node.js $($Release.version) for Windows $NodeArch..."
  Invoke-WebRequest "https://nodejs.org/dist/$($Release.version)/$Archive" -OutFile $ArchivePath
  Invoke-WebRequest "https://nodejs.org/dist/$($Release.version)/SHASUMS256.txt" -OutFile $ChecksumsPath
  $ChecksumLine = Get-Content $ChecksumsPath | Where-Object { $_ -match "\s+$([regex]::Escape($Archive))$" } | Select-Object -First 1
  $ExpectedHash = ($ChecksumLine -split '\s+')[0]
  $ActualHash = (Get-FileHash $ArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
  if (-not $ExpectedHash -or $ActualHash -ne $ExpectedHash.ToLowerInvariant()) {
    throw "Node.js archive checksum verification failed."
  }

  $ExtractDir = Join-Path $DownloadDir "extract"
  if (Test-Path $ExtractDir) { Remove-Item $ExtractDir -Recurse -Force }
  Expand-Archive -Path $ArchivePath -DestinationPath $ExtractDir -Force
  $ExtractedNode = Join-Path $ExtractDir "node-$($Release.version)-win-$NodeArch"
  $LocalNode = Join-Path $Runtime "node"
  if (Test-Path $LocalNode) { Remove-Item $LocalNode -Recurse -Force }
  Move-Item $ExtractedNode $LocalNode
  $NodePath = Join-Path $LocalNode "node.exe"
  $NpmPath = Join-Path $LocalNode "npm.cmd"
  Remove-Item $DownloadDir -Recurse -Force
}

$env:PATH = "$(Split-Path -Parent $NodePath);$(Join-Path $Runtime 'node_modules\.bin');$env:PATH"
$PnpmPath = Join-Path $Runtime "node_modules\.bin\pnpm.cmd"
$CurrentPnpm = $null
if (Test-Path $PnpmPath) {
  try { $CurrentPnpm = (& $PnpmPath --version 2>$null).Trim() } catch {}
}
if ($CurrentPnpm -ne $PnpmVersion) {
  $GlobalPnpm = Get-CommandPath "pnpm"
  if ($GlobalPnpm) {
    try {
      $GlobalVer = (& $GlobalPnpm --version 2>$null).Trim()
      if ($GlobalVer -eq $PnpmVersion) {
        $PnpmPath = $GlobalPnpm
        $CurrentPnpm = $GlobalVer
      }
    } catch {}
  }
}
if ($CurrentPnpm -ne $PnpmVersion) {
  Write-Host "Installing pnpm $PnpmVersion locally..."
  $NpmCache = Join-Path $Runtime "npm-cache"
  New-Item -ItemType Directory -Force -Path $NpmCache | Out-Null
  & $NpmPath install --prefix $Runtime --cache $NpmCache --no-save --no-audit --no-fund "pnpm@$PnpmVersion"
  if ($LASTEXITCODE -ne 0) {
    Start-Sleep -Seconds 1
    & $NpmPath install --prefix $Runtime --cache $NpmCache --no-save --no-audit --no-fund "pnpm@$PnpmVersion"
  }
  if ($LASTEXITCODE -ne 0) { throw "Could not install pnpm $PnpmVersion." }
}

if ((& $PnpmPath --version).Trim() -ne $PnpmVersion) {
  throw "Could not set up pnpm $PnpmVersion."
}
Write-Output $NodePath
