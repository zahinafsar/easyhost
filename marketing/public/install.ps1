$ErrorActionPreference = "Stop"

$Repo = "zahinafsar/easyhost"
$InstallDir = Join-Path $env:USERPROFILE ".reverhost\bin"
$Asset = "rever-windows-x64.exe"

if (-not [Environment]::Is64BitOperatingSystem) {
  throw "rever needs 64-bit Windows"
}

if ($args.Count -gt 0) {
  $Base = "https://github.com/$Repo/releases/download/cli-v$($args[0])"
} else {
  $Base = "https://github.com/$Repo/releases/latest/download"
}

$Tmp = Join-Path ([IO.Path]::GetTempPath()) ([Guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $Tmp | Out-Null

try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $Binary = Join-Path $Tmp "rever.exe"
  $Checksums = Join-Path $Tmp "checksums.txt"

  Write-Host "Downloading $Asset"
  Invoke-WebRequest -UseBasicParsing -Uri "$Base/$Asset" -OutFile $Binary
  Invoke-WebRequest -UseBasicParsing -Uri "$Base/checksums.txt" -OutFile $Checksums

  $Line = Get-Content $Checksums | Where-Object { $_ -match "  $([Regex]::Escape($Asset))$" } | Select-Object -First 1
  if (-not $Line) {
    throw "No checksum for $Asset"
  }
  $Expected = ($Line -split "\s+")[0].ToLower()
  $Actual = (Get-FileHash -Algorithm SHA256 $Binary).Hash.ToLower()
  if ($Expected -ne $Actual) {
    throw "Checksum mismatch for $Asset"
  }

  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  Move-Item -Force $Binary (Join-Path $InstallDir "rever.exe")
  Remove-Item -Force (Join-Path $InstallDir "ezhst.exe") -ErrorAction SilentlyContinue
  Write-Host "Installed rever to $InstallDir\rever.exe"

  $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
  $Entries = @()
  if ($UserPath) {
    $Entries = $UserPath -split ";"
  }
  if ($Entries -notcontains $InstallDir) {
    $NewPath = (@($InstallDir) + $Entries | Where-Object { $_ }) -join ";"
    [Environment]::SetEnvironmentVariable("Path", $NewPath, "User")
    $env:Path = "$InstallDir;$env:Path"
    Write-Host "Added $InstallDir to your PATH. Open a new terminal to use it everywhere."
  }

  Write-Host "Run: rever --help"
} finally {
  Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue
}
