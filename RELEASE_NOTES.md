# FPS Monitor 1.0.1

Fixes the wrong reading in Roblox, where the key showed `CefViewWing.exe` at about 4 FPS instead of the game.

## What changed

- **`CefViewWing.exe` is now ignored.** It is the Roblox web-view helper, not the game. Roblox blocks RTSS hooks, so RTSS reports only this helper at a few FPS. The plugin now ignores it, and also ignores other web-view helpers and crash handlers (`steamwebhelper.exe`, `robloxcrashhandler.exe`, `crashpad_handler.exe`, `werfault.exe`, `gameoverlayui.exe`).
- **Auto source now follows the game in front.** The helper reports the foreground window process. Auto uses RTSS when RTSS has a usable app. If a real app is in front and RTSS has no frames for it (Roblox), Auto switches to PresentMon.
- **Automatic game selection now follows the app in front** for both sources, then falls back to the busiest usable app.
- **Clearer ADMIN text** for games that block RTSS hooks, such as Roblox.

## Roblox setup

Roblox needs PresentMon, so Stream Controller must run as administrator.

1. Quit Stream Controller completely, including the tray icon.
2. Right-click the Stream Controller shortcut and choose **Run as administrator**.
3. Start Stream Controller. Leave **FPS source** on **Auto** (or set it to **PresentMon**).
4. Start Roblox. The key shows `RobloxPlayerBeta…` and the real FPS with the `PM` badge.

If Stream Controller is not elevated and Roblox is in front, the key shows `ADMIN` with the hint "Run app as admin" instead of a wrong FPS.

## Install

1. Quit Stream Controller completely, including the tray icon.
2. Download **`Install-FPS-Monitor.bat`** from this release and double-click it. It downloads `FPS-Monitor-Plugin.zip` for this version (or uses a local copy next to it), checks the version and installs the plugin into `%APPDATA%\HotSpot\StreamDock\plugins\com.freebuff.streamdock.fpsmonitor.sdPlugin`.
3. Start Stream Controller again (as administrator for Roblox / PresentMon).
4. Drag **FPS Graph** from the **FPS Monitor** category onto one key if it is not there already.

Manual install: extract `FPS-Monitor-Plugin.zip` into `%APPDATA%\HotSpot\StreamDock\plugins\` and restart Stream Controller.

## Files

- `FPS-Monitor-Plugin.zip` — installable plugin (extract into the plugins folder).
- `Install-FPS-Monitor.bat` — Windows one-step installer.

## Notes and verification

- Build validation passed; `node tools/selftest.js` passed **158 checks**, including new Roblox auto-source tests (`CefViewWing.exe` skipped, Auto switches to PresentMon, ADMIN state without admin rights).
- On the test PC with Roblox and RTSS running: real RTSS shared memory listed only `CefViewWing.exe` at about 2.9 FPS, the helper reported foreground `RobloxPlayerBeta.exe`, and the bundled PresentMon 2.6.1 run as administrator captured `RobloxPlayerBeta.exe` at about 173 FPS.
- The 1.0.1 plugin was **not tested inside the real Stream Controller app** here. The full path with Stream Controller running as administrator was not observed live. See the README for details.
- Windows 10/11 only. Free under the MIT License. Not affiliated with Intel, RivaTuner/Guru3D, Soomfon, Mirabox or HotSpot.
