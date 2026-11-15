@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1"
if errorlevel 1 (
 echo.
 echo UOS setup did not complete. Read the message above.
 pause
)
