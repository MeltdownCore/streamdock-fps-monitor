# RTSS shared memory reader for FPS Monitor.
# Opens RTSSSharedMemoryV2 (no admin rights needed), reads the frame window
# for each hooked process and prints one JSON line per poll.
# Also reports the process of the foreground window (no admin rights needed).
# Emits {"type":"status","status":"ok"|"not_running"|"error"} and
#       {"type":"apps","apps":[{"name","pid","fps","frameTimeMs"}],"foreground":"game.exe"}.
param(
  [int]$IntervalMs = 500,
  [int]$DurationMs = 0
)

$ErrorActionPreference = 'Stop'
$code = @"
using System;
using System.Runtime.InteropServices;
public static class FpsMonRtss {
  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern IntPtr OpenFileMapping(uint access, bool inherit, string name);
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern IntPtr MapViewOfFile(IntPtr mapping, uint access, uint offHigh, uint offLow, UIntPtr bytes);
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern bool UnmapViewOfFile(IntPtr address);
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")]
  public static extern uint GetTickCount();
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  public static int GetForegroundPid() {
    IntPtr h = GetForegroundWindow();
    if (h == IntPtr.Zero) return 0;
    uint pid = 0;
    GetWindowThreadProcessId(h, out pid);
    return (int)pid;
  }
  public static byte[] Read(int size) {
    if (size <= 0 || size > 33554432) return null;
    IntPtr h = OpenFileMapping(0x0004, false, "RTSSSharedMemoryV2");
    if (h == IntPtr.Zero) return null;
    try {
      IntPtr p = MapViewOfFile(h, 0x0004, 0, 0, (UIntPtr)(uint)size);
      if (p == IntPtr.Zero) return null;
      try {
        byte[] buf = new byte[size];
        Marshal.Copy(p, buf, 0, size);
        return buf;
      } finally { UnmapViewOfFile(p); }
    } finally { CloseHandle(h); }
  }
}
"@

function Write-JsonLine($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 5))
  [Console]::Out.Flush()
}

function Get-U32([byte[]]$buf, [int]$offset) {
  return [BitConverter]::ToUInt32($buf, $offset)
}

try {
  Add-Type -TypeDefinition $code -ErrorAction Stop
} catch {
  Write-JsonLine @{ type = 'status'; status = 'error'; message = 'RTSS helper could not start.' }
  exit 1
}

$lastStatus = ''
$started = [DateTime]::UtcNow
while ($true) {
  if ($DurationMs -gt 0 -and ([DateTime]::UtcNow - $started).TotalMilliseconds -ge $DurationMs) { break }
  $status = 'ok'
  $message = ''
  $apps = @()
  $fg = ''
  try {
    $fgPid = [FpsMonRtss]::GetForegroundPid()
    if ($fgPid -gt 4) {
      $fgProc = [System.Diagnostics.Process]::GetProcessById($fgPid)
      if ($fgProc -and $fgProc.ProcessName) { $fg = $fgProc.ProcessName + '.exe' }
    }
  } catch { $fg = '' }
  try {
    $hdr = [FpsMonRtss]::Read(36)
    if ($null -eq $hdr) {
      $status = 'not_running'
      $message = 'RTSS shared memory is not available.'
    } else {
      $sig = [Text.Encoding]::ASCII.GetString($hdr, 0, 4)
      $version = Get-U32 $hdr 4
      $entrySize = Get-U32 $hdr 8
      $arrOffset = Get-U32 $hdr 12
      $arrSize = Get-U32 $hdr 16
      if (($sig -ne 'RTSS' -and $sig -ne 'SSTR') -or $version -lt 0x00020000 -or $entrySize -lt 288 -or $arrSize -eq 0 -or $arrSize -gt 4096) {
        $status = 'not_running'
        $message = 'RTSS shared memory is not ready.'
      } else {
        $need = [int64]$arrOffset + [int64]$entrySize * [int64]$arrSize
        if ($need -gt 33554432) { $need = 33554432 }
        $mem = [FpsMonRtss]::Read([int]$need)
        if ($null -eq $mem) {
          $status = 'not_running'
          $message = 'RTSS shared memory closed.'
        } else {
          $now = [FpsMonRtss]::GetTickCount()
          $list = New-Object System.Collections.ArrayList
          for ($i = 0; $i -lt $arrSize; $i++) {
            $o = [int]($arrOffset + $i * $entrySize)
            if (($o + 284) -gt $mem.Length) { break }
            $pid2 = Get-U32 $mem $o
            if ($pid2 -eq 0) { continue }
            $name = [Text.Encoding]::UTF8.GetString($mem, $o + 4, 260)
            $z = $name.IndexOf([char]0)
            if ($z -ge 0) { $name = $name.Substring(0, $z) }
            $t0 = Get-U32 $mem ($o + 268)
            $t1 = Get-U32 $mem ($o + 272)
            $frames = Get-U32 $mem ($o + 276)
            $win = ([int64]$t1 - [int64]$t0) -band 0xFFFFFFFF
            $age = ([int64]$now - [int64]$t1) -band 0xFFFFFFFF
            if ($frames -gt 0 -and $win -gt 0 -and $win -le 10000 -and $age -le 3000) {
              $fps = 1000.0 * [double]$frames / [double]$win
              if ($fps -gt 0 -and $fps -lt 2000) {
                [void]$list.Add(@{ name = $name; pid = [int]$pid2; fps = [Math]::Round($fps, 2); frameTimeMs = [Math]::Round(1000.0 / $fps, 2) })
              }
            }
          }
          $apps = @($list.ToArray())
        }
      }
    }
  } catch {
    $status = 'error'
    $message = $_.Exception.Message
  }
  if ($status -ne $lastStatus) {
    Write-JsonLine @{ type = 'status'; status = $status; message = $message }
    $lastStatus = $status
  }
  if ($status -eq 'ok') {
    Write-JsonLine @{ type = 'apps'; apps = $apps; foreground = $fg }
  } else {
    Write-JsonLine @{ type = 'apps'; apps = @(); foreground = $fg }
  }
  Start-Sleep -Milliseconds $IntervalMs
}
