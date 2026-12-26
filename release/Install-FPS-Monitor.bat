@echo off
setlocal EnableExtensions
title FPS Monitor 1.1.0 - Installer

set "FM_VERSION=1.1.0"
set "FM_ZIP_URL=https://github.com/MeltdownCore/streamdock-fps-monitor/releases/download/v1.1.0/FPS-Monitor-Plugin.zip"
set "FM_LOCAL=%~dp0FPS-Monitor-Plugin.zip"
set "FM_DOWNLOAD=%TEMP%\FPS-Monitor-Plugin-%FM_VERSION%.zip"
set "FM_STAGE=%TEMP%\FPS-Monitor-Install-%FM_VERSION%"
set "FM_DEST=%APPDATA%\HotSpot\StreamDock\plugins"
set "FM_PLUGIN=%FM_DEST%\com.freebuff.streamdock.fpsmonitor.sdPlugin"
set "FM_DOWNLOADED=0"

echo ============================================================
echo  FPS Monitor 1.1.0 - plugin installer for Stream Controller
echo ============================================================
echo.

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

if exist "%FM_LOCAL%" goto check_local
goto download

:check_local
set "FM_ZIP=%FM_LOCAL%"
echo Checking the local FPS-Monitor-Plugin.zip ...
call :extract_check
if "%FM_RC%"=="0" goto use_local
echo.
echo The local FPS-Monitor-Plugin.zip is not FPS Monitor 1.1.0.
echo It will be ignored; downloading FPS Monitor 1.1.0 instead.
echo.
goto download

:use_local
echo Using the local package:
echo   "%FM_ZIP%"
echo.
goto install

:download
if exist "%FM_DOWNLOAD%" del /f /q "%FM_DOWNLOAD%" >nul 2>&1
echo Downloading FPS Monitor 1.1.0 ...
where curl.exe >nul 2>&1
if errorlevel 1 goto download_ps
curl.exe -fL --retry 2 --connect-timeout 20 -o "%FM_DOWNLOAD%" "%FM_ZIP_URL%"
if not errorlevel 1 goto downloaded
:download_ps
if exist "%FM_DOWNLOAD%" del /f /q "%FM_DOWNLOAD%" >nul 2>&1
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -UseBasicParsing -Uri $env:FM_ZIP_URL -OutFile $env:FM_DOWNLOAD; exit 0 } catch { Write-Host $_.Exception.Message; exit 1 }"
if errorlevel 1 goto download_failed
goto downloaded

:downloaded
set "FM_ZIP=%FM_DOWNLOAD%"
set "FM_DOWNLOADED=1"
echo Download complete. Checking the package ...
call :extract_check
if "%FM_RC%"=="0" goto install
if "%FM_RC%"=="2" goto version_mismatch
goto extract_failed

:install
if exist "%FM_DEST%" goto dest_ready
mkdir "%FM_DEST%" >nul 2>&1
if not exist "%FM_DEST%" goto dest_failed
:dest_ready
if exist "%FM_PLUGIN%" rmdir /s /q "%FM_PLUGIN%"
if exist "%FM_PLUGIN%" goto locked
echo Installing FPS Monitor 1.1.0 to:
echo   "%FM_PLUGIN%"
echo.
xcopy "%FM_STAGE%\com.freebuff.streamdock.fpsmonitor.sdPlugin" "%FM_PLUGIN%\" /E /I /Y /Q >nul
if errorlevel 1 goto copy_failed
if not exist "%FM_PLUGIN%\manifest.json" goto copy_failed
if not exist "%FM_PLUGIN%\plugin\index.js" goto copy_failed
if not exist "%FM_PLUGIN%\plugin\rtss-reader.ps1" goto copy_failed
if not exist "%FM_PLUGIN%\bin\PresentMon.exe" goto copy_failed

if "%FM_DOWNLOADED%"=="1" del /f /q "%FM_DOWNLOAD%" >nul 2>&1
rmdir /s /q "%FM_STAGE%" >nul 2>&1

echo.
echo FPS Monitor 1.1.0 is installed.
echo.
echo NEXT STEPS
echo   1. Start Stream Controller again.
echo   2. Find the "FPS Monitor" category and drag "FPS Graph" onto one key.
echo   3. Start a game. The key shows its FPS and a graph.
echo   4. Press the key to switch the graph between 15, 30 and 60 seconds.
echo.
echo FPS SOURCES
echo   - RivaTuner Statistics Server (RTSS): no admin rights needed. Start RTSS
echo     and turn on "Enable shared memory support" in its settings.
echo   - PresentMon: bundled with the plugin. Stream Controller must run as
echo     administrator, or your user must be in the Windows "Performance Log
echo     Users" group. Otherwise the key shows ADMIN; right-click the Stream
echo     Controller shortcut, choose "Run as administrator", then press Retry.
echo.
pause
exit /b 0

:extract_check
set "FM_RC=1"
if exist "%FM_STAGE%" rmdir /s /q "%FM_STAGE%" >nul 2>&1
mkdir "%FM_STAGE%" >nul 2>&1
if not exist "%FM_STAGE%" exit /b 0
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "try { Expand-Archive -LiteralPath $env:FM_ZIP -DestinationPath $env:FM_STAGE -Force; $p = Join-Path $env:FM_STAGE 'com.freebuff.streamdock.fpsmonitor.sdPlugin\manifest.json'; if (-not (Test-Path -LiteralPath $p)) { Write-Host 'manifest.json is missing'; exit 1 }; $m = Get-Content -Raw -LiteralPath $p | ConvertFrom-Json; if ($m.Version -ne $env:FM_VERSION) { Write-Host ('The package contains version ' + $m.Version); exit 2 }; exit 0 } catch { Write-Host $_.Exception.Message; exit 1 }"
if errorlevel 2 goto extract_check_wrong
if errorlevel 1 exit /b 0
if not exist "%FM_STAGE%\com.freebuff.streamdock.fpsmonitor.sdPlugin\plugin\index.js" exit /b 0
if not exist "%FM_STAGE%\com.freebuff.streamdock.fpsmonitor.sdPlugin\bin\PresentMon.exe" exit /b 0
set "FM_RC=0"
exit /b 0
:extract_check_wrong
set "FM_RC=2"
exit /b 0

:download_failed
echo [ERROR] Could not download the plugin package.
echo Download this file by hand and put it next to this installer:
echo   "%FM_ZIP_URL%"
echo.
pause
exit /b 1

:version_mismatch
echo [ERROR] The downloaded package is not FPS Monitor 1.1.0.
echo Run this installer again later.
echo.
pause
exit /b 1

:extract_failed
echo [ERROR] The plugin package could not be extracted.
echo The download may be incomplete. Run this installer again.
echo.
pause
exit /b 1

:dest_failed
echo [ERROR] Could not create the plugins folder:
echo   "%FM_DEST%"
echo.
pause
exit /b 1

:locked
echo [ERROR] Could not remove the old plugin folder.
echo Quit Stream Controller completely, then run this installer again.
echo.
pause
exit /b 1

:copy_failed
echo [ERROR] Could not copy the new plugin files.
echo Quit Stream Controller completely, then run this installer again.
echo.
pause
exit /b 1
