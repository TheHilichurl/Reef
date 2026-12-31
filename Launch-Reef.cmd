@echo off
setlocal
set "REPO=%~dp0"
if "%REPO:~-1%"=="\" set "REPO=%REPO:~0,-1%"
set "REEF_WORKSPACE=%REPO%"

if exist "%REPO%\Reef.exe" (
  if "%~1"=="" (
    start "" "%REPO%\Reef.exe"
  ) else (
    start "" "%REPO%\Reef.exe" "%~1"
  )
  exit /b 0
)

if exist "%REPO%\bin\reef.exe" (
  set "REEF_BIN=%REPO%\bin\reef.exe"
) else if exist "%REPO%\target\release\reef.exe" (
  set "REEF_BIN=%REPO%\target\release\reef.exe"
) else (
  set "REEF_BIN=%REPO%\target\debug\reef.exe"
)

if "%~1"=="" (
  "%REEF_BIN%" ide
) else (
  "%REEF_BIN%" ide "%~1"
)
