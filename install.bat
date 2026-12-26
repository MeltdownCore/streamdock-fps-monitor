@echo off
setlocal EnableExtensions
title FPS Monitor 1.0.0 - Installer

set "FM_VERSION=1.0.0"
set "FM_ZIP=%~dp0release\FPS-Monitor-Plugin.zip"
set "FM_STAGE=%TEMP%\FPS-Monitor-Install-%FM_VERSION%"
set "FM_DEST=%APPDATA%\HotSpot\StreamDock\plugins"
set "FM_PLUGIN=%FM_DEST%\com.freebuff.streamdock.fpsmonitor.sdPlugin"

echo ============================================================
echo  FPS Monitor %FM_VERSION% - plugin installer for Stream Controller
echo ============================================================
echo.

if not exist "%FM_ZIP%" (
  echo [ERROR] Installer archive was not found:
  echo   %FM_ZIP%
  echo Keep install.bat in the project folder next to the release folder.
  echo.
  pause
  exit /b 1
)

:check_running
tasklist /FI "IMAGENAME eq Stream Controller.exe" 2>nul | findstr /I /C:"Stream Controller.exe" >nul
if errorlevel 1 goto app_closed
echo Stream Controller is running.
echo Quit Stream Controller completely, including the tray icon.
echo Then press any key here to check again, or close this window to cancel.
echo.
pause >nul
goto check_running

:app_closed
echo Stream Controller is closed.
echo.

if exist "%FM_STAGE%" rmdir /s /q "%FM_STAGE%" >nul 2>&1
mkdir "%FM_STAGE%" >nul 2>&1
echo Extracting FPS-Monitor-Plugin.zip ...
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "try { Expand-Archive -LiteralPath $env:FM_ZIP -DestinationPath $env:FM_STAGE -Force; $p = Join-Path $env:FM_STAGE 'com.freebuff.streamdock.fpsmonitor.sdPlugin\manifest.json'; if (-not (Test-Path -LiteralPath $p)) { exit 1 }; $m = Get-Content -Raw -LiteralPath $p | ConvertFrom-Json; if ($m.Version -ne $env:FM_VERSION) { Write-Host ('The archive contains version ' + $m.Version); exit 2 }; exit 0 } catch { Write-Host $_.Exception.Message; exit 1 }"
if errorlevel 2 goto wrong_version
if errorlevel 1 goto extract_failed
if not exist "%FM_STAGE%\com.freebuff.streamdock.fpsmonitor.sdPlugin\plugin\index.js" goto extract_failed
if not exist "%FM_STAGE%\com.freebuff.streamdock.fpsmonitor.sdPlugin\bin\PresentMon.exe" goto extract_failed

if not exist "%FM_DEST%" mkdir "%FM_DEST%"
if exist "%FM_PLUGIN%" rmdir /s /q "%FM_PLUGIN%"
if exist "%FM_PLUGIN%" goto locked

echo Installing FPS Monitor %FM_VERSION% to:
echo   %FM_PLUGIN%
echo.
xcopy "%FM_STAGE%\com.freebuff.streamdock.fpsmonitor.sdPlugin" "%FM_PLUGIN%\" /E /I /Y /Q >nul
if errorlevel 1 goto copy_failed
if not exist "%FM_PLUGIN%\manifest.json" goto copy_failed
if not exist "%FM_PLUGIN%\plugin\index.js" goto copy_failed
if not exist "%FM_PLUGIN%\bin\PresentMon.exe" goto copy_failed
rmdir /s /q "%FM_STAGE%" >nul 2>&1

echo.
echo Installed successfully.
echo.
echo Next steps:
echo   1. Start Stream Controller again.
echo   2. Find the "FPS Monitor" category and drag "FPS Graph" onto one key.
echo   3. Start a game. The key shows its FPS and a graph.
echo   4. Press the key to switch the graph between 15, 30 and 60 seconds.
echo.
echo PresentMon needs Stream Controller to run as administrator (or your user
echo in the Windows "Performance Log Users" group), or use RivaTuner (RTSS)
echo with shared memory support, which needs no admin rights.
echo.
pause
exit /b 0

:wrong_version
echo [ERROR] The local archive is not FPS Monitor %FM_VERSION%.
echo Rebuild it with: python tools/build.py
echo.
pause
exit /b 1

:extract_failed
echo [ERROR] The plugin package could not be extracted or is incomplete.
echo Rebuild it with: python tools/build.py
echo.
pause
exit /b 1

:locked
echo [ERROR] Could not remove the old plugin folder.
echo Quit Stream Controller completely, then run install.bat again.
echo.
pause
exit /b 1

:copy_failed
echo [ERROR] Could not copy the new plugin files.
echo Quit Stream Controller completely, then run install.bat again.
echo.
pause
exit /b 1
