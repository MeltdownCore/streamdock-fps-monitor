# FPS Monitor 1.2.0

Bigger FPS number and bigger graph on the key.

## What changed

- **Bigger FPS number**: 2 digits now use 68 px (was 52), 3 digits use 58 px (was 44), 4 characters use 46 px, 5 or more use 36 px. The number baseline moved down to use the free space.
- **Bigger graph**: the graph is now 128 × 52 in the 144 × 144 key design (was 120 × 35). It is nearly 50% taller and a little wider, with a thicker drawing area for all styles (area, line, bars).
- **Compact header**: the `FPS` label, the game process name (cut to 13 characters) and the source/span badge now share one row at the top. Status text (for example `Waiting for game`) sits in the same row.
- Works with all sources: built-in monitor, RTSS and PresentMon.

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

- Build validation passed; `node tools/selftest.js` passed **178 checks**, including a new check that the 3-digit FPS number uses the larger 58 px font.
- Preview images (`preview/key-samples.png`, `preview/device-preview.png`) were regenerated with the new layout and viewed.
- Installed and loaded in the real Stream Controller on the test PC: the log shows `Starting FPS Monitor 1.2.0` and `Built-in monitor: ok`; `FpsBuiltin.exe` was running with Roblox in front and no admin rights. The agent did not view the physical key face; check the key on the *Windows Controller* profile page.
- Windows 10/11 only. Free under the MIT License. Not affiliated with Intel, RivaTuner/Guru3D, Soomfon, Mirabox or HotSpot.
