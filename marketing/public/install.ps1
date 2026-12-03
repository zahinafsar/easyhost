$ErrorActionPreference = "Stop"

$ReverVersionArg = $null
if ($args.Count -gt 0) {
  $ReverVersionArg = $args[0]
}

function Install-Rever {
  param([string]$Version)

  $Repo = "zahinafsar/easyhost"
  $InstallDir = Join-Path $env:USERPROFILE ".reverhost\bin"
  $Asset = "rever-windows-x64.exe"
  $Inv = [Globalization.CultureInfo]::InvariantCulture

  $E = [char]27
  $Vt = $false
  if ($Host.UI.SupportsVirtualTerminal -and -not [Console]::IsOutputRedirected) {
    $Vt = $true
  }
  $Bold = ""
  $Dim = ""
  $Green = ""
  $Cyan = ""
  $Red = ""
  $Reset = ""
  if ($Vt) {
    $Bold = "$E[1m"
    $Dim = "$E[2m"
    $Green = "$E[32m"
    $Cyan = "$E[36m"
    $Red = "$E[31m"
    $Reset = "$E[0m"
  }

  $Check = [string][char]0x2713
  $Cross = [string][char]0x2717
  $Full = [string][char]0x2588
  $Empty = [string][char]0x2591
  $Frames = @(0x280B, 0x2819, 0x2839, 0x2838, 0x283C, 0x2834, 0x2826, 0x2827, 0x2807, 0x280F) | ForEach-Object { [string][char]$_ }

  $PrevEncoding = [Console]::OutputEncoding
  $PrevProgress = $ProgressPreference

  function Say([string]$Text) {
    [Console]::WriteLine($Text)
  }

  function Ok([string]$Text) {
    Say "  $Green$Check$Reset $Text"
  }

  function Format-Mb([double]$Bytes) {
    return [string]::Format($Inv, "{0:0.0}", $Bytes / 1MB)
  }

  function Draw([int]$Tick, [string]$Label, [long]$Done, [long]$Total) {
    $Width = 30
    if ($Total -gt 0 -and $Done -le $Total) {
      $P = $Done / $Total
      $Filled = [int][Math]::Floor($P * $Width)
      $Pct = [string]::Format($Inv, "{0,3}", [int][Math]::Floor($P * 100))
      $Bar = "$Green$($Full * $Filled)$Reset$Dim$($Empty * ($Width - $Filled))$Reset $Pct%  $Dim$(Format-Mb $Done) / $(Format-Mb $Total) MB$Reset"
    } else {
      $Span = 8
      $Pos = $Tick % (2 * ($Width - $Span))
      if ($Pos -ge $Width - $Span) {
        $Pos = 2 * ($Width - $Span) - $Pos
      }
      $Track = ""
      for ($K = 0; $K -lt $Width; $K++) {
        if ($K -ge $Pos -and $K -lt $Pos + $Span) {
          $Track += "$Green$Full$Reset"
        } else {
          $Track += "$Dim$Empty$Reset"
        }
      }
      $Bar = "$Track  $Dim$(Format-Mb $Done) MB$Reset"
    }
    [Console]::Write("`r$E[2K  $Cyan$($Frames[$Tick % 10])$Reset $Label  $Bar")
  }

  function Get-WithProgress([string]$Url, [string]$Path, [string]$Label) {
    if (-not $Vt) {
      Say "  $Label"
      Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $Path
      return
    }
    $Request = [Net.HttpWebRequest]::Create($Url)
    $Request.UserAgent = "rever-installer"
    [Console]::Write("$E[?25l")
    $Response = $null
    try {
      $Response = $Request.GetResponse()
      $Total = $Response.ContentLength
      $In = $Response.GetResponseStream()
      $Out = [IO.File]::Create($Path)
      try {
        $Buffer = New-Object byte[] 65536
        $Done = [long]0
        $Tick = 0
        $Clock = [Diagnostics.Stopwatch]::StartNew()
        Draw $Tick $Label $Done $Total
        while (($Read = $In.Read($Buffer, 0, $Buffer.Length)) -gt 0) {
          $Out.Write($Buffer, 0, $Read)
          $Done += $Read
          if ($Clock.ElapsedMilliseconds -ge 80) {
            $Tick++
            Draw $Tick $Label $Done $Total
            $Clock.Restart()
          }
        }
        Draw $Tick $Label $Done $Total
      } finally {
        $Out.Dispose()
        $In.Dispose()
      }
    } finally {
      if ($Response) {
        $Response.Dispose()
      }
      [Console]::Write("`r$E[2K$E[?25h")
    }
  }

  if ($Version) {
    $Base = "https://github.com/$Repo/releases/download/cli-v$Version"
  } else {
    $Base = "https://github.com/$Repo/releases/latest/download"
  }

  $Tmp = Join-Path ([IO.Path]::GetTempPath()) ([Guid]::NewGuid().ToString())

  try {
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    $ProgressPreference = "SilentlyContinue"
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

    if (-not [Environment]::Is64BitOperatingSystem) {
      throw "rever needs 64-bit Windows"
    }

    Say ""
    Say "  ${Bold}Reverhost CLI$Reset ${Dim}installer$Reset"
    Say ""
    Ok "Detected Windows x64"

    New-Item -ItemType Directory -Path $Tmp | Out-Null
    $Binary = Join-Path $Tmp "rever.exe"
    $Checksums = Join-Path $Tmp "checksums.txt"

    try {
      Get-WithProgress "$Base/$Asset" $Binary "Downloading $Asset"
    } catch {
      throw "download failed: $Base/$Asset"
    }
    Ok "Downloaded $Asset $Dim($(Format-Mb (Get-Item $Binary).Length) MB)$Reset"

    try {
      Invoke-WebRequest -UseBasicParsing -Uri "$Base/checksums.txt" -OutFile $Checksums
    } catch {
      throw "download failed: $Base/checksums.txt"
    }
    $Line = Get-Content $Checksums | Where-Object { $_ -match "  $([Regex]::Escape($Asset))$" } | Select-Object -First 1
    if (-not $Line) {
      throw "no checksum for $Asset"
    }
    $Expected = ($Line -split "\s+")[0].ToLower()
    $Actual = (Get-FileHash -Algorithm SHA256 $Binary).Hash.ToLower()
    if ($Expected -ne $Actual) {
      throw "checksum mismatch for $Asset"
    }
    Ok "Verified checksum"

    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
    $Target = Join-Path $InstallDir "rever.exe"
    Move-Item -Force $Binary $Target
    Remove-Item -Force (Join-Path $InstallDir "ezhst.exe") -ErrorAction SilentlyContinue

    $Installed = "rever"
    try {
      $VersionOutput = & $Target --version 2>$null
      if ($VersionOutput) {
        $Installed = "rever $VersionOutput"
      }
    } catch {
    }
    Ok "Installed $Installed ${Dim}to $Target$Reset"

    $PathAdded = $false
    $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $Entries = @()
    if ($UserPath) {
      $Entries = $UserPath -split ";"
    }
    if ($Entries -notcontains $InstallDir) {
      $NewPath = (@($InstallDir) + $Entries | Where-Object { $_ }) -join ";"
      [Environment]::SetEnvironmentVariable("Path", $NewPath, "User")
      $env:Path = "$InstallDir;$env:Path"
      $PathAdded = $true
      Ok "Added $InstallDir to PATH $Dim(user environment)$Reset"
    }

    Say ""
    if ($PathAdded) {
      Say "  Open a new terminal to use ${Cyan}rever$Reset everywhere."
      Say ""
    }
    Say "  Next: ${Cyan}rever skill install$Reset ${Dim}or$Reset ${Cyan}rever --help$Reset"
    Say ""
  } catch {
    if ($Vt) {
      [Console]::Write("$E[?25h")
    }
    Say "  $Red$Cross $($_.Exception.Message)$Reset"
  } finally {
    Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue
    [Console]::OutputEncoding = $PrevEncoding
    $ProgressPreference = $PrevProgress
  }
}

Install-Rever $ReverVersionArg
