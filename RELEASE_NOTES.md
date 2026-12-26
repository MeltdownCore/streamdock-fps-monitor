# FPS Monitor 1.1.0

Adds a **built-in FPS monitor** that comes with the plugin. It needs no administrator rights, no RTSS and no extra download, and it works with Roblox.

## What's new

- **Built-in (screen) source**: a native helper (`bin\FpsBuiltin.exe`, source in `native/FpsBuiltin.cpp`) counts frames shown on screen with the Windows Desktop Duplication API. It reports FPS, average frame time, 1% low and the foreground process. It does not hook or touch the game.
- **Auto now has three steps**: RTSS when it has frames -> PresentMon when it runs -> built-in screen monitor. For Roblox without admin rights, Auto now shows the real game FPS with the `BUILTIN` badge instead of `ADMIN` or `CefViewWing.exe`.
- **New FPS source option**: Auto (best available), Built-in (screen), RivaTuner (RTSS), PresentMon.
- **Automatic selection** also ignores browsers (Chrome, Edge, Firefox, Opera, Brave, Vivaldi) so the built-in monitor does not show a browser as a game.
- **Settings panel** explains the built-in option and the built-in waiting/error states.

## Limits of the built-in monitor

- It measures **displayed frames**. The value cannot go above what the screen shows; other visible animations or videos can raise it; it needs the game in front.
- Exclusive fullscreen may make screen capture unavailable. Use windowed or borderless mode.
- For true game frame times, use PresentMon (run Stream Controller as administrator) or RTSS.

## Roblox

- **No setup**: leave **FPS source** on **Auto**. With Stream Controller as a normal user, Auto uses the built-in monitor for Roblox and shows `RobloxPlayerBeta…` with the `BUILTIN` badge.
- **More accurate**: run Stream Controller as administrator. Auto then uses PresentMon and shows the `PM` badge with true game frame times.

## Install

1. Quit Stream Controller completely, including the tray icon.
2. Download **`Install-FPS-Monitor.bat`** from this release and double-click it. It downloads `FPS-Monitor-Plugin.zip` for this version (or uses a local copy next to it), checks the version and installs the plugin into `%APPDATA%\HotSpot\StreamDock\plugins\com.freebuff.streamdock.fpsmonitor.sdPlugin`.
3. Start Stream Controller again.
4. Drag **FPS Graph** from the **FPS Monitor** category onto one key if it is not there already.

Manual install: extract `FPS-Monitor-Plugin.zip` into `%APPDATA%\HotSpot\StreamDock\plugins\` and restart Stream Controller.

## Files

- `FPS-Monitor-Plugin.zip` — installable plugin (extract into the plugins folder).
- `Install-FPS-Monitor.bat` — Windows one-step installer.

## Notes and verification

- Build validation passed; `node tools/selftest.js` passed **177 checks**, including new built-in helper, built-in source and Roblox Auto fallback tests.
- Live check on the test PC: the built-in helper ran with Roblox in front and read about **180 FPS** (frame time 5.5 ms, 1% low about 110 FPS, foreground `robloxplayerbeta.exe`). PresentMon run as administrator in the same session read about **173 FPS** for `RobloxPlayerBeta.exe`.
- The 1.1.0 plugin was **not tested inside the real Stream Controller app** here, and the built-in monitor was not tested in exclusive fullscreen, with other games, or with multiple monitors in active use. See the README for details.
- Windows 10/11 only. Free under the MIT License. Not affiliated with Intel, RivaTuner/Guru3D, Soomfon, Mirabox or HotSpot.
