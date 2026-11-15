$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$version = '45.3.2'
$expectedHash = 'cd1ab0d49c2f76838c0c9ff75afefb4d9d85ca59036691932bf35be8eceba98b'
$installRoot = Join-Path $env:LOCALAPPDATA 'UOS\Desktop'
$runtime = Join-Path $installRoot ('Runtime-' + $version)
$appDirectory = Join-Path $installRoot 'app'
$zipPath = Join-Path $installRoot 'electron-runtime.zip'
if (-not [Environment]::Is64BitOperatingSystem) { throw 'UOS requires 64-bit Windows 10 or newer.' }
New-Item -ItemType Directory -Force -Path $installRoot | Out-Null
if (-not (Test-Path (Join-Path $runtime 'electron.exe'))) {
  Write-Host 'Downloading the official Electron runtime (approximately 150 MB). This is needed only once.'
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -UseBasicParsing -Uri ('https://github.com/electron/electron/releases/download/v' + $version + '/electron-v' + $version + '-win32-x64.zip') -OutFile $zipPath
  if ((Get-FileHash -Algorithm SHA256 -LiteralPath $zipPath).Hash -ne $expectedHash) {
    Remove-Item -LiteralPath $zipPath -Force
    throw 'Runtime checksum did not match. Nothing was launched. Please try again.'
  }
  Expand-Archive -LiteralPath $zipPath -DestinationPath $runtime -Force
  Remove-Item -LiteralPath $zipPath -Force
}
Write-Host 'Installing UOS for your Windows user. Existing context and keys are preserved.'
New-Item -ItemType Directory -Force -Path $appDirectory | Out-Null
Copy-Item -Path (Join-Path $PSScriptRoot 'app\*') -Destination $appDirectory -Recurse -Force
$exe = Join-Path $runtime 'electron.exe'
$shortcutPath = Join-Path ([Environment]::GetFolderPath('Desktop')) 'UOS.lnk'
$wsh = New-Object -ComObject WScript.Shell
$shortcut = $wsh.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $exe
$shortcut.Arguments = '"' + $appDirectory + '"'
$shortcut.WorkingDirectory = $installRoot
$shortcut.Description = 'UOS personal Windows assistant'
$shortcut.IconLocation = $exe
$shortcut.Save()
Write-Host 'Opening UOS. Agree to sync your computer, then search live ticket options from the main screen.'
Start-Process -FilePath $exe -ArgumentList ('"' + $appDirectory + '"')
