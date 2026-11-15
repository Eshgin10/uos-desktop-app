param([Parameter(Mandatory=$true)][string]$InstallRoot,[Parameter(Mandatory=$true)][string]$DownloadPath)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$version = '45.3.2'
$expectedHash = 'cd1ab0d49c2f76838c0c9ff75afefb4d9d85ca59036691932bf35be8eceba98b'
$runtime = Join-Path $InstallRoot ('Runtime-' + $version)
$staging = Join-Path $InstallRoot ('Runtime-' + $version + '.installing')
try {
  if (-not [Environment]::Is64BitOperatingSystem) { Write-Output 'Utopia requires 64-bit Windows 10 or newer.'; exit 10 }
  $rootPrefix = [IO.Path]::GetFullPath($InstallRoot).TrimEnd('\') + '\'
  $running = @(Get-CimInstance Win32_Process -Filter "Name = 'electron.exe' OR Name = 'Utopia.exe' OR Name = 'UOS.exe'" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase) })
  # During an update, allow the acknowledged app and its child processes to exit.
  if ($env:UTOPIA_UPDATE_READY) {
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    while ($running.Count -gt 0 -and [DateTime]::UtcNow -lt $deadline) {
      Start-Sleep -Milliseconds 250
      $running = @(Get-CimInstance Win32_Process -Filter "Name = 'electron.exe' OR Name = 'Utopia.exe' OR Name = 'UOS.exe'" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase) })
    }
  }
  if ($running.Count -gt 0) { Write-Output 'Utopia is running. Quit it from the system tray, then run setup again.'; exit 20 }
  New-Item -ItemType Directory -Force -Path $InstallRoot | Out-Null
  if (Test-Path -LiteralPath (Join-Path $runtime 'electron.exe')) { Write-Output 'Required runtime is already installed.'; exit 0 }
  Write-Output 'Downloading the required runtime (about 150 MB). Please keep setup open.'
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -UseBasicParsing -Uri ('https://github.com/electron/electron/releases/download/v' + $version + '/electron-v' + $version + '-win32-x64.zip') -OutFile $DownloadPath -TimeoutSec 900
  Write-Output 'Checking the download...'
  if ((Get-FileHash -Algorithm SHA256 -LiteralPath $DownloadPath).Hash -ne $expectedHash) { throw 'Download verification failed. Please run setup again.' }
  if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging -Recurse -Force }
  Write-Output 'Preparing Utopia...'
  Expand-Archive -LiteralPath $DownloadPath -DestinationPath $staging -Force
  if (-not (Test-Path -LiteralPath (Join-Path $staging 'electron.exe'))) { throw 'The runtime archive is incomplete.' }
  if (Test-Path -LiteralPath $runtime) { Remove-Item -LiteralPath $runtime -Recurse -Force }
  Move-Item -LiteralPath $staging -Destination $runtime
  Write-Output 'Runtime ready.'
  exit 0
} catch {
  Write-Output ('Setup could not finish: ' + $_.Exception.Message)
  exit 30
} finally {
  if (Test-Path -LiteralPath $DownloadPath) { Remove-Item -LiteralPath $DownloadPath -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue }
}
