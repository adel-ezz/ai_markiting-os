@echo off
rem Double-click to install AI Marketing OS: asks for administrator rights, then runs the guided setup.
setlocal
set "AMOS_SETUP=%~dp0deploy\windows\setup.ps1"
if not exist "%AMOS_SETUP%" set "AMOS_SETUP=%~dp0setup.ps1"
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -ArgumentList ('-NoProfile -NoExit -ExecutionPolicy Bypass -File \"' + $env:AMOS_SETUP + '\"')"
  exit /b
)
powershell -NoProfile -NoExit -ExecutionPolicy Bypass -File "%AMOS_SETUP%"
