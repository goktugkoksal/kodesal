<#
.SYNOPSIS
    Lists the displays of this Windows session, changes the mode of one, or
    puts them all back in the mode Windows keeps for them. Also starts a Steam
    game in this session.

.DESCRIPTION
    Part of the Cafe Agent. The agent runs as SYSTEM, outside every desktop,
    and Windows changes a display's mode only for a program in the session
    the display belongs to. So the agent leaves a request in a folder and
    starts the scheduled task that runs this script in the session of the
    account buyers play in (setup-seller.ps1 registers it); the answer is
    left in the same folder.

      <Exchange>\request.json   { id, action: list | set | restore | launch, device, width, height, hz, appid }
      <Exchange>\result.json    { id, ok, error?, displays: [{ device, card, primary, current: [w, h, hz], modes: [[w, h, hz], ...] }] }

    A mode is set for now only (ChangeDisplaySettingsEx without
    CDS_UPDATEREGISTRY): "restore" is Windows' own return to the mode in its
    registry, and so is a restart. Only displays that are part of the desktop
    are listed, with the modes their driver lists at 32 bits per pixel.

    "launch" hands steam://rungameid/<appid> to Steam, which starts the game
    for whoever is signed in; its answer lists no displays. The agent asks for
    it once the buyer has signed in to Steam, for the game they picked.

.PARAMETER Exchange
    The folder the request is read from and the answer is written to.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Exchange
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$Source = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace Kodesal
{
    public static class DisplayMode
    {
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        public struct DEVMODE
        {
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
            public short dmSpecVersion;
            public short dmDriverVersion;
            public short dmSize;
            public short dmDriverExtra;
            public int dmFields;
            public int dmPositionX;
            public int dmPositionY;
            public int dmDisplayOrientation;
            public int dmDisplayFixedOutput;
            public short dmColor;
            public short dmDuplex;
            public short dmYResolution;
            public short dmTTOption;
            public short dmCollate;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
            public short dmLogPixels;
            public int dmBitsPerPel;
            public int dmPelsWidth;
            public int dmPelsHeight;
            public int dmDisplayFlags;
            public int dmDisplayFrequency;
            public int dmICMMethod;
            public int dmICMIntent;
            public int dmMediaType;
            public int dmDitherType;
            public int dmReserved1;
            public int dmReserved2;
            public int dmPanningWidth;
            public int dmPanningHeight;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        public struct DISPLAY_DEVICE
        {
            public int cb;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceString;
            public int StateFlags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceID;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceKey;
        }

        const int AttachedToDesktop = 0x1;
        const int PrimaryDevice = 0x4;
        const int CurrentSettings = -1;
        const int PelsWidth = 0x00080000;
        const int PelsHeight = 0x00100000;
        const int DisplayFrequency = 0x00400000;
        const uint TestOnly = 0x2;

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern bool EnumDisplayDevicesW(string lpDevice, uint iDevNum, ref DISPLAY_DEVICE lpDisplayDevice, uint dwFlags);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern bool EnumDisplaySettingsW(string lpszDeviceName, int iModeNum, ref DEVMODE lpDevMode);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "ChangeDisplaySettingsExW")]
        static extern int ChangeMode(string lpszDeviceName, ref DEVMODE lpDevMode, IntPtr hwnd, uint dwflags, IntPtr lParam);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "ChangeDisplaySettingsExW")]
        static extern int ResetMode(string lpszDeviceName, IntPtr lpDevMode, IntPtr hwnd, uint dwflags, IntPtr lParam);

        static DEVMODE NewMode()
        {
            DEVMODE mode = new DEVMODE();
            mode.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
            return mode;
        }

        static string Written(DEVMODE mode)
        {
            return mode.dmPelsWidth + "," + mode.dmPelsHeight + "," + mode.dmDisplayFrequency;
        }

        // One line per display of the desktop, tab-separated:
        // device, card, 1 when primary, current "w,h,hz", modes "w,h,hz;w,h,hz;..."
        public static string[] List()
        {
            List<string> lines = new List<string>();
            for (uint index = 0; ; index++)
            {
                DISPLAY_DEVICE device = new DISPLAY_DEVICE();
                device.cb = Marshal.SizeOf(typeof(DISPLAY_DEVICE));
                if (!EnumDisplayDevicesW(null, index, ref device, 0)) break;
                if ((device.StateFlags & AttachedToDesktop) == 0) continue;
                DEVMODE current = NewMode();
                if (!EnumDisplaySettingsW(device.DeviceName, CurrentSettings, ref current)) continue;
                List<string> modes = new List<string>();
                HashSet<string> seen = new HashSet<string>();
                for (int number = 0; ; number++)
                {
                    DEVMODE mode = NewMode();
                    if (!EnumDisplaySettingsW(device.DeviceName, number, ref mode)) break;
                    if (mode.dmBitsPerPel != 32) continue;
                    string one = Written(mode);
                    if (seen.Add(one)) modes.Add(one);
                }
                string card = (device.DeviceString ?? "").Replace("\t", " ");
                bool primary = (device.StateFlags & PrimaryDevice) != 0;
                lines.Add(device.DeviceName + "\t" + card + "\t" + (primary ? "1" : "0") + "\t" + Written(current) + "\t" + String.Join(";", modes));
            }
            return lines.ToArray();
        }

        // Windows' answer: 0 when the display is in the mode now.
        public static int Set(string device, int width, int height, int hz)
        {
            DEVMODE mode = NewMode();
            mode.dmPelsWidth = width;
            mode.dmPelsHeight = height;
            mode.dmDisplayFrequency = hz;
            mode.dmFields = PelsWidth | PelsHeight | DisplayFrequency;
            int test = ChangeMode(device, ref mode, IntPtr.Zero, TestOnly, IntPtr.Zero);
            if (test != 0) return test;
            return ChangeMode(device, ref mode, IntPtr.Zero, 0, IntPtr.Zero);
        }

        // Every display back in the mode the registry keeps for it.
        public static int Restore()
        {
            return ResetMode(null, IntPtr.Zero, IntPtr.Zero, 0, IntPtr.Zero);
        }
    }
}
'@

$ChangeAnswers = @{
    '1'  = 'DISP_CHANGE_RESTART'
    '-1' = 'DISP_CHANGE_FAILED'
    '-2' = 'DISP_CHANGE_BADMODE'
    '-3' = 'DISP_CHANGE_NOTUPDATED'
    '-4' = 'DISP_CHANGE_BADFLAGS'
    '-5' = 'DISP_CHANGE_BADPARAM'
    '-6' = 'DISP_CHANGE_BADDUALVIEW'
}

function Get-ChangeAnswerName {
    param([int]$Code)
    $name = $ChangeAnswers["$Code"]
    if ($null -eq $name) { return "code $Code" }
    return $name
}

function ConvertTo-ModeTriple {
    param([string]$Text)
    # "1920,1080,60" as three whole numbers.
    $parts = $Text -split ','
    return @([int]$parts[0], [int]$parts[1], [int]$parts[2])
}

function ConvertTo-DisplayRecord {
    param([string]$Line)
    # One line of [Kodesal.DisplayMode]::List() as what the answer holds.
    $parts = $Line -split "`t"
    $modes = @()
    if ($parts.Length -gt 4 -and $parts[4] -ne '') {
        foreach ($one in ($parts[4] -split ';')) { $modes += , (ConvertTo-ModeTriple -Text $one) }
    }
    return @{
        device  = $parts[0]
        card    = $parts[1].Trim()
        primary = ($parts[2] -eq '1')
        current = (ConvertTo-ModeTriple -Text $parts[3])
        modes   = $modes
    }
}

function Get-GameUrl {
    param([string]$AppId)
    # What starts a game through Steam, for an app id of digits only; nothing otherwise.
    if ($AppId -notmatch '^[1-9][0-9]{0,9}$') { return $null }
    return "steam://rungameid/$AppId"
}

function Write-Answer {
    param([System.Collections.IDictionary]$Answer)
    # Written whole or not at all: under another name first, then moved.
    $file = Join-Path $Exchange 'result.json'
    $json = $Answer | ConvertTo-Json -Depth 6 -Compress
    [IO.File]::WriteAllText("$file.tmp", $json, (New-Object Text.UTF8Encoding($false)))
    Move-Item -Path "$file.tmp" -Destination $file -Force
}

# Dot-sourcing the file only defines its functions.
if ($MyInvocation.InvocationName -eq '.') { return }

$id = ''
try {
    $request = [IO.File]::ReadAllText((Join-Path $Exchange 'request.json')) | ConvertFrom-Json
    $id = "$($request.id)"
    if ($id -notmatch '^[0-9a-f]{16}$') { throw 'the request carries no id' }
    $action = "$($request.action)"
    if ($action -eq 'launch') {
        $url = Get-GameUrl -AppId "$($request.appid)"
        if ($null -eq $url) { throw 'the request names no game' }
        # Steam itself when this account knows where it is: that also works
        # where Steam is the account's shell and nothing else opens links.
        $steam = $null
        try { $steam = "$((Get-ItemProperty 'HKCU:\Software\Valve\Steam' -ErrorAction Stop).SteamExe)" } catch { $steam = $null }
        if (-not [string]::IsNullOrWhiteSpace($steam) -and (Test-Path -LiteralPath $steam)) {
            Start-Process -FilePath $steam -ArgumentList $url
        }
        else {
            Start-Process -FilePath $url
        }
        Write-Answer -Answer @{ id = $id; ok = $true; displays = @() }
        return
    }

    Add-Type -TypeDefinition $Source
    if ($action -eq 'set') {
        $device = "$($request.device)"
        if ($device -notmatch '^\\\\\.\\DISPLAY\d{1,3}$') { throw 'the request names no display' }
        $code = [Kodesal.DisplayMode]::Set($device, [int]$request.width, [int]$request.height, [int]$request.hz)
        if ($code -ne 0) {
            throw "Windows did not put $device in $([int]$request.width)x$([int]$request.height) @ $([int]$request.hz) Hz: $(Get-ChangeAnswerName -Code $code)"
        }
    }
    elseif ($action -eq 'restore') {
        $code = [Kodesal.DisplayMode]::Restore()
        if ($code -ne 0) { throw "Windows did not put the displays back: $(Get-ChangeAnswerName -Code $code)" }
    }
    elseif ($action -ne 'list') {
        throw 'the request asks for nothing this script does'
    }

    $displays = @()
    foreach ($line in [Kodesal.DisplayMode]::List()) { $displays += , (ConvertTo-DisplayRecord -Line $line) }
    Write-Answer -Answer @{ id = $id; ok = $true; displays = $displays }
}
catch {
    Write-Answer -Answer @{ id = $id; ok = $false; error = "$($_.Exception.Message)"; displays = @() }
    exit 1
}
