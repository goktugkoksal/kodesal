<#
.SYNOPSIS
    Turns a Windows gaming PC into a seller on PlayMeter.

.DESCRIPTION
    Run once in an elevated PowerShell, from your own administrator account.
    Every step first checks whether it is already done and skips it if so, so
    the script can be run again at any time.

    Buyers never use your account. The setup makes one account of its own for
    them, playmeter-play: an ordinary (not administrator) local account with a
    long random password that the setup generates, hands to Windows for the
    automatic logon and never prints, logs or keeps anywhere else. Windows logs
    it in at start, MoonlightWeb streams its desktop, and everything that
    makes the PC a Steam machine applies to it alone. Your own account is left
    as it is: no Steam-only shell, no policies, no automatic logon. You look
    after the PC from it, e.g. over Remote Desktop, which opens a session of
    its own next to the one buyers are streamed.

    To use the PC yourself: pause the machine under "My machines" on the
    marketplace, then switch user (Ctrl+Alt+Del, "Switch user") to your own
    account. Sign out of it again, or restart, when you are done.

      1. a check that the NVIDIA graphics driver is installed (it stops here
         when it is not, with where to get it)
      2. the account buyers play in, playmeter-play
      3. Node.js 22 LTS, Git for Windows, Steam, ViGEmBus (the virtual
         gamepad driver) and MoonlightWeb 0.5.0, the streaming server buyers
         reach from a browser (https://github.com/linckosz/moonlight-web,
         GPL-3.0). Each is downloaded from its publisher, checked against
         the publisher's SHA-256 (Node.js: its SHASUMS256.txt; the others:
         hashes pinned below) and installed silently. Nothing needs winget,
         which Windows Server does not have.
      4. sound for the stream: the Windows audio services started and set to
         start with Windows, and, on a PC with no sound output (Windows
         Server), Steam's own virtual output "Steam Streaming Speakers",
         taken from Steam's drivers and checked against pinned hashes
      5. this project in C:\kodesal, built
      6. the agent's settings and its own new key (agent\.env.local); a file
         that exists is never changed, since it holds the agent's only key
      7. the account buyers play in made a Steam machine (see -SteamOnly);
         an account an earlier version made a Steam machine gets its desktop
         and its tools back
      8. the agent as a background task that starts with Windows, runs as
         SYSTEM without a window and restarts when it fails; and a second
         task, run in playmeter-play's own session, through which the agent
         puts the display in the mode of each buyer's screen
      9. Windows settings the stream needs (see the notes on each below)
     10. a check of everything, and the link of the seller page

    Without options it sets a PC up the way the installer does: marketplace
    https://playmeter.io, Steam only, automatic logon, public streams, and
    MoonlightWeb's own page reachable from this PC only. Each of those can be
    turned off for advanced use, e.g. -SteamOnly:$false.

    MoonlightWeb captures only the desktop of the Windows session it runs in,
    so it is started in playmeter-play's session at its logon (its own logon
    task, moved to that account), and that account is recorded as its owner.

    A PC set up by an earlier version, where buyers played in the account the
    setup was first run in, is moved over by running this again: the buyers'
    account becomes playmeter-play, and the earlier one gets its desktop back.
    A maintenance account an earlier version made (playmeter-ops) is left as
    it is; it is no longer needed.

    Everything it does is written to C:\ProgramData\kodesal\setup.log. No
    secret is printed or logged: playmeter-play's password and the agent's key
    are generated on this PC and shown to nobody. It asks for no password.

.PARAMETER BackendUrl
    Where the marketplace runs, as this PC reaches it: https://playmeter.io
    (the default) for the hosted one, or the address of your own
    (http://100.64.0.2:3000).
    Given again on a PC that is set up already, it points the agent at that
    address and leaves the rest of its settings, and its key, as they are.

.PARAMETER PublicPlayUrl
    Optional. Left out, buyers come in through MoonlightWeb's public address
    (https://stream.moonlightweb.top/<id>): MoonlightWeb is installed with its
    "Internet access" on, and nothing has to be forwarded or certified. Given,
    it is the address buyers reach MoonlightWeb's own page on this PC at, e.g.
    a VPN address, https://100.64.0.9; MoonlightWeb is then installed with
    "Internet access" off, and the address is used for as long as it stays off.

.PARAMETER AutoLogon
    Always on: Windows logs playmeter-play in when it starts, so that there is
    a desktop to stream. Windows keeps that account's password for it in its
    logon settings. -AutoLogon:$false is no longer supported and is ignored.

.PARAMETER TailscaleOnly
    Advanced, off unless given. Let MoonlightWeb's page and ports be reached
    only from Tailscale addresses (100.64.0.0/10). Without it, and with
    -PublicStreams, MoonlightWeb's own firewall rule is switched off, so that
    its page is reachable from this PC only.

.PARAMETER PublicStreams
    On unless -PublicStreams:$false. Open the UDP ports MoonlightWeb streams on to every address, and nothing
    else: never its page's port. A buyer who comes in through MoonlightWeb's
    public address is connected to this PC directly, with no relay in between;
    with these ports open that works from networks where it otherwise fails
    (most mobile networks). Goes with -TailscaleOnly, which keeps the rest
    shut. A router or a cloud firewall in front of this PC must let the same
    ports in: UDP 3478-3481, 5349-5352 and 48550-48573.

.PARAMETER SteamOnly
    On unless -SteamOnly:$false. Make the account buyers play in a Steam machine: Steam Big Picture takes
    the place of the desktop (no taskbar, no Start menu), Task Manager, the
    Run dialog, the command prompt, PowerShell and the registry editor are
    switched off for that account, and the agent signs every buyer out of
    Steam when their session ends. Buyers are streamed that account's display
    as on any machine; it shows nothing but Steam. Stays on in later runs until
    -RestoreDesktop. All of it is playmeter-play's alone.

.PARAMETER RestoreDesktop
    Undo -SteamOnly: playmeter-play gets its desktop back.

.PARAMETER AdminUser
    No longer used: the PC is looked after from your own account. Accepted so
    that older command lines still run; an account it made before is left.

.PARAMETER SkipGpuCheck
    Go on without a working NVIDIA driver, e.g. on a PC with another maker's
    graphics card.

.PARAMETER NonInteractive
    Never ask: used by the installer. A step that would need somebody at the
    keyboard stops with a message.

.PARAMETER DryRun
    Change nothing: say for every step whether it is done, or what would be done.

.EXAMPLE
    .\setup-seller.ps1

.EXAMPLE
    .\setup-seller.ps1 -BackendUrl https://market.example.org -TailscaleOnly -AutoLogon:$false

.EXAMPLE
    .\setup-seller.ps1 -BackendUrl http://100.64.0.2:3000 -PublicPlayUrl https://100.64.0.9 -TailscaleOnly

.EXAMPLE
    .\setup-seller.ps1 -BackendUrl http://100.64.0.2:3000 -PublicPlayUrl https://100.64.0.9 -DryRun
#>
[CmdletBinding()]
param(
    [string]$BackendUrl = 'https://playmeter.io',
    [string]$PublicPlayUrl,
    [string]$InstallDir = 'C:\kodesal',
    [string]$RepoUrl = 'https://github.com/goktugkoksal/kodesal.git',
    [string]$Branch = 'main',
    # On by default, as the installer sets a PC up; -Name:$false turns one off.
    [switch]$AutoLogon = $true,
    [switch]$TailscaleOnly,
    [switch]$PublicStreams = $true,
    [switch]$SteamOnly = $true,
    [switch]$RestoreDesktop,
    [string]$AdminUser = '',
    [switch]$SkipGpuCheck,
    [switch]$NonInteractive,
    [switch]$DryRun
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# --- What is installed, and where ---------------------------------------------

$MoonlightWebVersion = '0.5.0'
$MoonlightWebBase = "https://github.com/linckosz/moonlight-web/releases/download/v$MoonlightWebVersion"
# The installers of that release and their SHA-256, as GitHub publishes them.
$MoonlightWebInstallers = @{
    'AMD64' = @{
        File   = "MoonlightWeb-installer-$MoonlightWebVersion-win-x64.exe"
        Sha256 = 'e859aacefb347fd786152189300678adde46ed3dafa6d632db83e7b805060485'
    }
    'ARM64' = @{
        File   = "MoonlightWeb-installer-$MoonlightWebVersion-win-arm64.exe"
        Sha256 = '275ecf835f6f5092262e6e3c1520f1bfb94b32099bac8535872c1e219caa04e4'
    }
}
$MoonlightWebExe = Join-Path $env:ProgramFiles 'MoonlightWeb\MoonlightWeb.exe'
# The task MoonlightWeb's installer registers to start it at logon.
$MoonlightWebTask = 'MoonlightWeb'
$MoonlightWebUrl = 'https://localhost'
# MoonlightWeb's own capture of this PC, as its host list names it.
$MoonlightWebHost = 'moonlightweb-native-host'
# Where MoonlightWeb's installer records the account it streams for (its
# "owner"): only that account's server applies the installer's first-run
# file, which switches its "Internet access" on.
$MoonlightWebOwnerKey = 'HKLM:\SOFTWARE\MoonlightWeb\Setup'
$MoonlightWebProvisioning = Join-Path $env:ProgramFiles 'MoonlightWeb\provisioning.json'

# Node.js: the newest 22.x, the version the project is built and run with,
# checked against the SHASUMS256.txt nodejs.org publishes next to it.
$NodeMajor = 22
$NodeDist = "https://nodejs.org/dist/latest-v$NodeMajor.x"
# The others publish no checksum file a script can read, so their SHA-256 is
# pinned here: Git for Windows' as GitHub lists it on the release, Steam's
# and ViGEmBus' as downloaded from the publisher. A changed file is refused.
$Downloads = @{
    Git      = @{
        Url    = 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/Git-2.56.1.2-64-bit.exe'
        Sha256 = '4666c08263a3d9e2b2631cc27a4b4b4fac67ce9815470b8fe10219dc09bd8b1f'
        # Inno Setup's unattended mode, with Git's default components.
        Args   = @('/VERYSILENT', '/NORESTART', '/NOCANCEL', '/SP-', '/SUPPRESSMSGBOXES')
    }
    Steam    = @{
        Url    = 'https://cdn.cloudflare.steamstatic.com/client/installer/SteamSetup.exe'
        Sha256 = '7d3654531c32d941b8cae81c4137fc542172bfa9635f169cb392f245a0a12bcb'
        # NSIS: silent, into Program Files (x86)\Steam.
        Args   = @('/S')
    }
    ViGEmBus = @{
        Url    = 'https://github.com/nefarius/ViGEmBus/releases/download/v1.22.0/ViGEmBus_1.22.0_x64_x86_arm64.exe'
        Sha256 = '89220a7865076b342892f98865f3499fb7c4cfd673159e89d352c360fd014c6a'
        # Advanced Installer: no window of its own, the MSI inside without UI.
        Args   = @('/exenoui', '/qn', '/norestart')
    }
}
$DownloadDir = Join-Path $env:TEMP 'playmeter-setup'
$GpuGuide = 'https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/install-nvidia-driver.html'
$GpuDownload = 'https://www.nvidia.com/en-us/drivers/'

$DataDir = Join-Path $env:ProgramData 'kodesal'
$SetupLog = Join-Path $DataDir 'setup.log'
$AgentLog = Join-Path $DataDir 'agent.log'
$AgentRunner = Join-Path $DataDir 'run-agent.cmd'
$AgentTask = 'PlayMeter Agent'
# The onboarding link drawn as a QR code, for the wizard's last page. As
# secret as the link: it lies in the administrators-only folder until the
# wizard has shown it and deleted it.
$OnboardQr = Join-Path $DataDir 'onboard-qr.bmp'
$AgentDir = Join-Path $InstallDir 'agent'
$OffChainDir = Join-Path $InstallDir 'off-chain'
$AgentEnv = Join-Path $AgentDir '.env.local'

# The account buyers play in. Made by this script, never anybody's own.
$PlayUser = 'playmeter-play'
# Windows takes at most 48 characters here.
$PlayDescription = 'PlayMeter: the account buyers play in.'
$UsersSid = 'S-1-5-32-545'
$RemoteDesktopUsersSid = 'S-1-5-32-555'
# The account buyers were streamed last, by SID: an earlier version recorded
# the account it was first run in. One that is not playmeter-play gets its
# desktop back, and then playmeter-play is recorded here.
$StreamAccountFile = Join-Path $DataDir 'streamed-account.txt'
# The display's mode follows each buyer's screen. The agent, as SYSTEM, cannot
# change it: this task runs the agent's display-mode.ps1 in the session of the
# account that plays. Requests and answers pass through a folder of their own,
# which that account can write, unlike the log folder.
$DisplayTask = 'PlayMeter Display Mode'
$DisplayDir = Join-Path $env:ProgramData 'kodesal-display'
$DisplayScript = Join-Path $AgentDir 'display-mode.ps1'
# Readable by the account that plays, which the log folder is not.
$KioskDir = Join-Path $env:ProgramFiles 'PlayMeter'
$SteamShell = Join-Path $KioskDir 'steam-shell.vbs'
# While the agent signs a buyer out of Steam it keeps a file here, and the
# shell script keeps Steam closed for as long. The account that plays can
# read the folder and not write it.
$SteamPauseDir = Join-Path $env:ProgramData 'kodesal-steam'
$SteamPause = Join-Path $SteamPauseDir 'pause'
# Steam's first start finishes installing its client; done here, as an
# administrator, because it gets stuck in an account that is not one.
$SteamWarmUpMinutes = 10
# Lets Steam update itself later from the account that plays.
$SteamServiceName = 'Steam Client Service'
$AdministratorsSid = 'S-1-5-32-544'

# Sound for the stream. MoonlightWeb captures the default output device
# (WASAPI loopback) of the session it streams; with no output device there
# it streams silence. Windows Server has none, and its audio services are
# not started. Steam brings a virtual output, "Steam Streaming Speakers"
# (Valve's driver, signed by Microsoft), inside Steam\bin\drivers.exe; only
# the speakers are installed from it, never its microphone, which adds a
# second output Windows could pick as the default. The three files are
# checked against their SHA-256 as found in Steam's client of 2026-10-12.
$AudioServices = @('AudioEndpointBuilder', 'Audiosrv')
$SteamSpeakers = @{
    HardwareId = 'ROOT\SteamStreamingSpeakers'
    Archive    = 'bin\drivers.exe'
    Folder     = 'drivers/Windows10/x64'
    Inf        = 'SteamStreamingSpeakers.inf'
    Files      = [ordered]@{
        'SteamStreamingSpeakers.inf' = '40899fad06a5f0b23f202e96dec9fed3b7fa38979eeeb5f62613b172e927203b'
        'SteamStreamingSpeakers.sys' = 'ee1ee0d1346328da18d70988f01bd961437e95be5ab82059a28cbcc7d4b23239'
        'steamstreamingspeakers.cat' = '97a03a1567e6913eb7972f96f98fb0284e41d10be1de13a846a1a529c2d4bfc1'
    }
}
# Where the driver's files are taken out of Steam's archive before installing.
$SteamSpeakersDir = Join-Path $env:ProgramData 'kodesal-audio'
# The class of sound devices, as the driver's INF names it.
$MediaClassGuid = '4d36e96c-e325-11ce-bfc1-08002be10318'
# What earlier versions of this script made under the project's old name;
# each run removes what is left of them.
$OldTasks = @('Kodesal Cafe Agent', 'Kodesal Display Mode')
$OldFirewallRules = 'Kodesal MoonlightWeb *'
$OldKioskDir = Join-Path $env:ProgramFiles 'Kodesal'

$TailscaleRange = '100.64.0.0/10'
$PolicyKey = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
$WinlogonKey = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'

$script:StepNumber = 0
$script:Phase = 0
$PhaseCount = 15
$script:AutoLogonSecret = $null
$script:Former = $null
$script:RebootNeeded = $false
$script:Stream = $null
$script:Kiosk = $false
$script:Warnings = New-Object System.Collections.Generic.List[string]

# --- Pure helpers ---------------------------------------------------------------

function Get-RandomIndex {
    # A number below $Below from the system's cryptographic generator, every
    # one as likely as the others (values past the last whole round are drawn again).
    param(
        [Parameter(Mandatory = $true)][int]$Below,
        [Parameter(Mandatory = $true)][Security.Cryptography.RandomNumberGenerator]$Generator
    )
    $bytes = New-Object byte[] 4
    $limit = [uint32]::MaxValue - ([uint32]::MaxValue % [uint32]$Below)
    do {
        $Generator.GetBytes($bytes)
        $value = [BitConverter]::ToUInt32($bytes, 0)
    } while ($value -ge $limit)
    return [int]($value % [uint32]$Below)
}

function New-PlayPasswordText {
    # The password of the account buyers play in: $Length characters from the
    # cryptographic generator, with capitals, small letters, digits and
    # symbols, as Windows' complexity rule wants. Nobody types it: Windows
    # logs the account in with it, and nobody else is told it.
    param([int]$Length = 32)
    $sets = @('ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!#%+-=?@^_~')
    $all = -join $sets
    $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $chars = New-Object System.Collections.Generic.List[char]
        foreach ($set in $sets) { $chars.Add($set[(Get-RandomIndex -Below $set.Length -Generator $generator)]) }
        while ($chars.Count -lt $Length) { $chars.Add($all[(Get-RandomIndex -Below $all.Length -Generator $generator)]) }
        # Shuffled, so that the first four are not always one of each kind in order.
        for ($i = $chars.Count - 1; $i -gt 0; $i--) {
            $j = Get-RandomIndex -Below ($i + 1) -Generator $generator
            $swap = $chars[$i]; $chars[$i] = $chars[$j]; $chars[$j] = $swap
        }
        return (-join $chars)
    }
    finally { $generator.Dispose() }
}

function New-PlayPassword {
    # The same, as a SecureString from the start.
    $secure = New-Object Security.SecureString
    foreach ($char in (New-PlayPasswordText).ToCharArray()) { $secure.AppendChar($char) }
    $secure.MakeReadOnly()
    return $secure
}

function Get-FormerStreamAccount {
    # The account an earlier version streamed, as it recorded it, when that
    # is not the account buyers play in now: it gets its desktop back. Nothing
    # for a record that is missing, not a person's account, or that account.
    param(
        [AllowEmptyString()][string]$RecordedSid,
        [AllowEmptyString()][string]$PlaySid
    )
    $recorded = "$RecordedSid".Trim()
    if ($recorded -notmatch '^S-1-5-21(-\d+){4}$') { return $null }
    if ($recorded -eq "$PlaySid".Trim()) { return $null }
    return $recorded
}

function Test-ForeignMoonlightWeb {
    # Whether a running MoonlightWeb.exe is the server of another person's
    # account: it holds the ports playmeter-play's needs, and streams a
    # desktop nobody rents. A process of the system's own (the worker
    # service MoonlightWeb installs) is not one.
    param(
        [AllowEmptyString()][string]$OwnerSid,
        [Parameter(Mandatory = $true)][string]$PlaySid
    )
    return ("$OwnerSid" -match '^S-1-5-21-' -and "$OwnerSid" -ne $PlaySid)
}

function ConvertTo-XmlText {
    param([AllowEmptyString()][string]$Text)
    return [Security.SecurityElement]::Escape($Text)
}

function Get-MoonlightWebTaskXml {
    # MoonlightWeb's own logon task, as its installer registers it, for
    # another account: started at that account's logon, in its session,
    # with its own rights, again when it fails. Only there does it see the
    # desktop buyers are streamed.
    param(
        [Parameter(Mandatory = $true)][string]$Account,
        [Parameter(Mandatory = $true)][string]$ExePath
    )
    $user = ConvertTo-XmlText $Account
    $exe = ConvertTo-XmlText $ExePath
    $lines = @(
        '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
        '  <RegistrationInfo><Author>MoonlightWeb</Author><Description>MoonlightWeb, in the session of the account buyers play in (PlayMeter).</Description></RegistrationInfo>',
        "  <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>$user</UserId></LogonTrigger></Triggers>",
        "  <Principals><Principal id=`"Author`"><UserId>$user</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>",
        '  <Settings><RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><ExecutionTimeLimit>PT0S</ExecutionTimeLimit></Settings>',
        "  <Actions Context=`"Author`"><Exec><Command>`"$exe`"</Command><Arguments>--autostart</Arguments></Exec></Actions>",
        '</Task>'
    )
    return ($lines -join "`r`n") + "`r`n"
}

function Test-TaskAccount {
    # Whether a scheduled task's user is the account named, however Windows
    # wrote it: the name, MACHINE\name or the SID.
    param(
        [AllowEmptyString()][string]$TaskUser,
        [Parameter(Mandatory = $true)][hashtable]$Account
    )
    $user = "$TaskUser".Trim()
    if ($user -eq '') { return $false }
    foreach ($name in @($Account.User, $Account.Account, $Account.Sid)) {
        if (-not [string]::IsNullOrWhiteSpace($name) -and $user -ieq $name) { return $true }
    }
    return ($user -ieq ".\$($Account.User)")
}

function Get-MoonlightWebProvisioningJson {
    # MoonlightWeb's first-run file, as its own installer writes it for a
    # silent install with /INTERNET=yes: its owner's server switches
    # "Internet access" on once, and records the agreement it was given. Here
    # that owner is playmeter-play, whose server has never run.
    $consent = 'PlayMeter seller setup, public streams (no -PublicPlayUrl), as a silent install with /INTERNET=yes: ' +
    'MoonlightWeb will make this machine reachable from outside your local network. While the link is on, your ' +
    'router is asked (UPnP) to open a streaming port during each session, and whoever connects reaches this machine ' +
    'directly - each side of a peer-to-peer connection sees the other''s public IP address.'
    return ([ordered]@{ internet_access_authorized = $true; consent_message = $consent } | ConvertTo-Json -Compress)
}

function Test-ProvisioningWanted {
    # Whether MoonlightWeb's first-run file still has to be written: Internet
    # access is wanted, the account's server has not switched it on, and no
    # file that would is waiting for it.
    param(
        [AllowEmptyString()][string]$Pending,
        [AllowEmptyString()][string]$Settings
    )
    if ("$Settings" -match '"internet_access_enabled"\s*:\s*true') { return $false }
    return ("$Pending" -notmatch '"internet_access_authorized"\s*:\s*true')
}

function Get-AutoLogonValues {
    param(
        [Parameter(Mandatory = $true)][string]$Account,
        [Parameter(Mandatory = $true)][string]$Domain,
        [Parameter(Mandatory = $true)][string]$Secret
    )
    # The values Winlogon reads to log an account in at start. All strings.
    return [ordered]@{
        AutoAdminLogon    = '1'
        DefaultUserName   = $Account
        DefaultDomainName = $Domain
        DefaultPassword   = $Secret
    }
}

function Get-SteamShellScript {
    param(
        [Parameter(Mandatory = $true)][string]$SteamExe,
        [Parameter(Mandatory = $true)][string]$PauseFile
    )
    # The account's shell in place of Explorer: Steam in Big Picture, started
    # again whenever it exits. VBScript, run by wscript.exe, because it shows
    # no window and is not one of the programs the account is denied.
    #
    # While the pause file is there, Steam is asked once to close itself
    # (which only works from this account's own session) and is not started.
    # The agent puts the file there to sign a buyer out and takes it away
    # when that is done. A pause file older than two minutes is one an agent
    # left behind when it was stopped, and does not count.
    #
    # Steam updates itself while it runs, between rentals too, and starts
    # anew after an update: the steam.exe it was started as exits and another
    # one of this account carries on. That one counts as Steam running, so
    # Steam is not started again over it.
    $quoted = $SteamExe.Replace('"', '')
    $pause = $PauseFile.Replace('"', '')
    $lines = @(
        "' PlayMeter: Steam Big Picture as this account's shell.",
        'Set shell = CreateObject("WScript.Shell")',
        'Set files = CreateObject("Scripting.FileSystemObject")',
        "steam = `"`"`"$quoted`"`"`"",
        "pause = `"$pause`"",
        'Set wmi = Nothing',
        'player = ""',
        'On Error Resume Next',
        'Set wmi = GetObject("winmgmts:\\.\root\cimv2")',
        'player = LCase(CreateObject("WScript.Network").UserName)',
        'On Error GoTo 0',
        'Function SteamAlive()',
        '    SteamAlive = False',
        '    If wmi Is Nothing Or player = "" Then Exit Function',
        '    On Error Resume Next',
        '    For Each found In wmi.ExecQuery("SELECT * FROM Win32_Process WHERE Name = ''steam.exe''")',
        '        owner = ""',
        '        domain = ""',
        '        If found.GetOwner(owner, domain) = 0 Then',
        '            If LCase(owner) = player Then SteamAlive = True',
        '        End If',
        '    Next',
        '    On Error GoTo 0',
        'End Function',
        'Set running = Nothing',
        'asked = False',
        'waited = True',
        'Do',
        '    paused = False',
        '    If files.FileExists(pause) Then',
        '        On Error Resume Next',
        '        paused = (DateDiff("s", files.GetFile(pause).DateLastModified, Now) < 120)',
        '        On Error GoTo 0',
        '    End If',
        '    alive = False',
        '    If Not (running Is Nothing) Then alive = (running.Status = 0)',
        '    If Not alive And Not paused Then',
        '        If SteamAlive() Then',
        '            alive = True',
        '            WScript.Sleep 1500',
        '        End If',
        '    End If',
        '    If paused Then',
        '        If Not asked Then shell.Run steam & " -shutdown", 0, False',
        '        asked = True',
        '        WScript.Sleep 500',
        '    ElseIf alive Then',
        '        asked = False',
        '        WScript.Sleep 500',
        '    ElseIf Not waited Then',
        '        asked = False',
        '        waited = True',
        '        WScript.Sleep 3000',
        '    Else',
        '        asked = False',
        '        waited = False',
        '        Set running = shell.Exec(steam & " -bigpicture")',
        '    End If',
        'Loop'
    )
    return ($lines -join "`r`n") + "`r`n"
}

function Test-SteamBootstrapBusy {
    # Whether Steam's bootstrap log (logs\bootstrap_log.txt) ends in a step
    # under way: the last line that says where Steam is is one of an update
    # being checked for, downloaded, extracted, installed or verified. The
    # agent reads it the same way (bootstrapBusy in agent/src/steamready.ts).
    param([AllowNull()][AllowEmptyString()][string]$Log)
    if ([string]::IsNullOrEmpty($Log)) { return $false }
    $done = @('nothing to do', 'update complete', 'verification complete', 'up to date')
    $busy = @('checking for (available )?updates?', 'downloading (manifest|update)', 'package file .* missing or incorrect size',
        'extracting package', 'installing update', 'verifying installation', 'performing checksum verification', 'cleaning up')
    $lines = @($Log -split "`r?`n")
    for ($index = $lines.Count - 1; $index -ge 0; $index--) {
        $line = $lines[$index]
        foreach ($pattern in $done) { if ($line -match $pattern) { return $false } }
        foreach ($pattern in $busy) { if ($line -match $pattern) { return $true } }
    }
    return $false
}

function Get-SteamShellCommand {
    param([Parameter(Mandatory = $true)][string]$ScriptPath)
    return "wscript.exe `"$ScriptPath`""
}

function Test-SteamShell {
    # Whether an account's shell is the Steam shell of this version or of an
    # earlier one, kept under the old name.
    param([Parameter(Mandatory = $true)][string]$Winlogon)
    foreach ($folder in @($KioskDir, $OldKioskDir)) {
        $command = Get-SteamShellCommand -ScriptPath (Join-Path $folder 'steam-shell.vbs')
        if (Test-RegValue -Path $Winlogon -Name 'Shell' -Value $command) { return $true }
    }
    return $false
}

function Get-KioskPolicyValues {
    # What is switched off for the account that plays, as registry values
    # under that account's own hive. Ordinary ways out of Steam, not a
    # sandbox: a program Steam itself starts is not held by these.
    $system = 'Software\Microsoft\Windows\CurrentVersion\Policies\System'
    $explorer = 'Software\Microsoft\Windows\CurrentVersion\Policies\Explorer'
    $values = @(
        @{ Path = $system; Name = 'DisableTaskMgr'; Value = 1; Type = 'DWord' },
        @{ Path = $system; Name = 'DisableRegistryTools'; Value = 1; Type = 'DWord' },
        # 2: no command prompt, but batch files (game launchers use them) still run.
        @{ Path = 'Software\Policies\Microsoft\Windows\System'; Name = 'DisableCMD'; Value = 2; Type = 'DWord' },
        @{ Path = $explorer; Name = 'NoRun'; Value = 1; Type = 'DWord' },
        @{ Path = $explorer; Name = 'NoWinKeys'; Value = 1; Type = 'DWord' },
        @{ Path = $explorer; Name = 'DisallowRun'; Value = 1; Type = 'DWord' }
    )
    $number = 0
    foreach ($program in @('powershell.exe', 'powershell_ise.exe', 'pwsh.exe', 'cmd.exe', 'regedit.exe', 'taskmgr.exe', 'mmc.exe', 'wt.exe')) {
        $number++
        $values += @{ Path = "$explorer\DisallowRun"; Name = "$number"; Value = $program; Type = 'String' }
    }
    return $values
}

function Get-FirewallRuleSpecs {
    param([int]$HttpsPort = 443)
    # What a buyer's browser needs of MoonlightWeb 0.5.0: its HTTPS port (page,
    # API, signalling), the stream media block, and the shared stream ports.
    return @(
        @{ Name = 'PlayMeter MoonlightWeb HTTPS (Tailscale)'; Protocol = 'TCP'; Ports = @("$HttpsPort") },
        @{ Name = 'PlayMeter MoonlightWeb streams (Tailscale)'; Protocol = 'UDP'; Ports = @('48550-48573', '3478-3481') }
    )
}

function Get-PublicStreamRuleSpec {
    # What a buyer who comes in through MoonlightWeb's public address needs of
    # this PC: the UDP ports MoonlightWeb 0.5.0 takes for the entry link and
    # the stream (the first free of 3478-3481 and 5349-5352, and the head of
    # 48550-48573). Never its HTTPS port: such a buyer is served the page
    # through that link, and the owner's page stays on this PC.
    return @{ Name = 'PlayMeter MoonlightWeb streams (public)'; Protocol = 'UDP'; Ports = @('3478-3481', '5349-5352', '48550-48573') }
}

function Get-MoonlightWebInstallArguments {
    param([string]$PublicPlayUrl)
    # Inno Setup's unattended mode. MoonlightWeb's "Internet access" is what
    # gives this PC its public address; a silent install leaves it off unless
    # told otherwise. It is switched on when no other address for buyers was
    # given, and left off when one was.
    $arguments = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART')
    if ([string]::IsNullOrWhiteSpace($PublicPlayUrl)) { $arguments += '/INTERNET=yes' }
    return $arguments
}

function Get-AgentRunnerContent {
    param(
        [Parameter(Mandatory = $true)][string]$NodeExe,
        [Parameter(Mandatory = $true)][string]$AgentDirectory,
        [Parameter(Mandatory = $true)][string]$LogFile,
        [System.Collections.IDictionary]$Environment = @{}
    )
    # What the background task runs: the agent, with everything it prints
    # appended to the log. A log over 10 MB is set aside once, as agent.log.1.
    # Settings this script owns go in as environment variables, sorted by
    # name; they win over agent\.env.local, which is never touched.
    $lines = @('@echo off')
    foreach ($name in @($Environment.Keys | Sort-Object)) {
        $lines += "set `"$name=$($Environment[$name])`""
    }
    $lines += @(
        "cd /d `"$AgentDirectory`"",
        "for %%F in (`"$LogFile`") do if %%~zF GTR 10485760 move /y `"$LogFile`" `"$LogFile.1`" >nul",
        "`"$NodeExe`" `"node_modules\tsx\dist\cli.mjs`" src\main.ts >> `"$LogFile`" 2>&1"
    )
    return ($lines -join "`r`n") + "`r`n"
}

function Get-DisplayTaskArguments {
    param(
        [Parameter(Mandatory = $true)][string]$ScriptPath,
        [Parameter(Mandatory = $true)][string]$ExchangeDir
    )
    # What the display task runs powershell.exe with: the agent's script, no
    # profile, no prompt, no window left open.
    return "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$ScriptPath`" -Exchange `"$ExchangeDir`""
}

function Get-AgentEnvironment {
    param(
        [System.Collections.IDictionary]$Stream,
        [bool]$Kiosk,
        [string]$DisplayTaskName,
        [string]$DisplayExchange,
        [string]$SteamPauseFile
    )
    # The settings this script owns, handed to the agent as environment
    # variables. None of them is a secret.
    $values = @{
        DISPLAY_TASK = $DisplayTaskName
        DISPLAY_DIR  = $DisplayExchange
    }
    if ($Kiosk) {
        $values['STEAM_ONLY'] = '1'
        $values['STREAM_USER_SID'] = $Stream.Sid
        $values['STREAM_USER_PROFILE'] = $Stream.Profile
        if (-not [string]::IsNullOrWhiteSpace($SteamPauseFile)) { $values['STEAM_PAUSE'] = $SteamPauseFile }
    }
    return $values
}

function Test-BuildCurrent {
    param(
        [string]$BuiltCommit,
        [string]$HeadCommit,
        [string[]]$Present = @()
    )
    # True only when the last build was made from the commit checked out now
    # and what it made is still there.
    if ([string]::IsNullOrWhiteSpace($HeadCommit)) { return $false }
    if ("$BuiltCommit".Trim() -ne $HeadCommit.Trim()) { return $false }
    foreach ($path in $Present) {
        if (-not (Test-Path $path)) { return $false }
    }
    return $true
}

function Test-EnvFileSetting {
    param(
        [Parameter(Mandatory = $true)][AllowEmptyString()][string]$Content,
        [Parameter(Mandatory = $true)][string]$Name,
        [Parameter(Mandatory = $true)][AllowEmptyString()][string]$Value
    )
    # Whether a settings file (NAME=value lines) sets $Name to $Value. Slashes
    # at the end of an address make no difference, a commented line is no setting.
    $pattern = '(?m)^[ \t]*' + [regex]::Escape($Name) + '[ \t]*=[ \t]*(.*?)[ \t]*\r?$'
    $found = [regex]::Match($Content, $pattern)
    if (-not $found.Success) { return $false }
    return $found.Groups[1].Value.TrimEnd('/') -eq $Value.Trim().TrimEnd('/')
}

function Get-HttpsPort {
    param([string]$Url)
    if ([string]::IsNullOrWhiteSpace($Url)) { return 443 }
    try { return ([uri]$Url).Port } catch { return 443 }
}

function Get-ChecksumFromList {
    param(
        [Parameter(Mandatory = $true)][AllowEmptyString()][string]$Sums,
        [Parameter(Mandatory = $true)][string]$FileName
    )
    # The SHA-256 a SHASUMS256.txt ("<hash>  <file>" per line) gives a file,
    # lower case; $null when it names the file not exactly once.
    $found = @([regex]::Matches($Sums, '(?m)^([0-9a-fA-F]{64}) [ *]?' + [regex]::Escape($FileName) + '[ \t]*\r?$'))
    if ($found.Count -ne 1) { return $null }
    return $found[0].Groups[1].Value.ToLowerInvariant()
}

function Get-NodeMsiName {
    param(
        [Parameter(Mandatory = $true)][AllowEmptyString()][string]$Sums,
        [Parameter(Mandatory = $true)][string]$Architecture,
        [Parameter(Mandatory = $true)][int]$Major
    )
    # The Windows installer of that major version for this processor, as the
    # checksum list of nodejs.org names it: node-v22.x.y-x64.msi.
    $suffix = switch ($Architecture) { 'AMD64' { 'x64' } 'ARM64' { 'arm64' } default { $null } }
    if ($null -eq $suffix) { return $null }
    $found = @([regex]::Matches($Sums, "(?m)^[0-9a-fA-F]{64} [ *]?(node-v$Major\.\d+\.\d+-$suffix\.msi)[ \t]*\r?$"))
    if ($found.Count -ne 1) { return $null }
    return $found[0].Groups[1].Value
}

function Test-NodeVersion {
    param([AllowEmptyString()][string]$Version, [Parameter(Mandatory = $true)][int]$Major)
    # What "node --version" prints ("v22.11.0"), at least that major version.
    if ("$Version".Trim() -notmatch '^v?(\d+)\.\d+\.\d+') { return $false }
    return ([int]$Matches[1] -ge $Major)
}

function Get-InstallerOutcome {
    param([int]$ExitCode)
    # Installers' exit codes: 0 done; 3010 and 1641 done, Windows must restart.
    if ($ExitCode -eq 0) { return 'done' }
    if ($ExitCode -eq 3010 -or $ExitCode -eq 1641) { return 'restart' }
    return 'failed'
}

function Get-GpuProblem {
    param([object[]]$Devices = @())
    # $null when an NVIDIA graphics card works with its own driver; else what
    # to tell the seller. Each device has Class, FriendlyName, InstanceId and
    # Status, as Get-PnpDevice gives them. Without the driver the card is a
    # "Microsoft Basic Display Adapter" or a device with no driver at all.
    foreach ($device in $Devices) {
        $nvidia = ("$($device.InstanceId)" -like 'PCI\VEN_10DE*') -or ("$($device.FriendlyName)" -like '*NVIDIA*')
        if ($nvidia -and "$($device.Class)" -eq 'Display' -and "$($device.Status)" -eq 'OK' -and
            "$($device.FriendlyName)" -notlike '*Basic Display*') { return $null }
    }
    $card = @($Devices | Where-Object { "$($_.InstanceId)" -like 'PCI\VEN_10DE*' })
    $start = if ($card.Count -gt 0) { 'This PC has an NVIDIA graphics card without its driver.' } else { 'No NVIDIA graphics card with a working driver was found.' }
    return "$start Buyers are streamed what the card draws, so install the NVIDIA driver first, restart, and run this setup again. On an AWS instance (g4dn, g5, g6) follow $GpuGuide (the gaming driver); on your own PC get it from $GpuDownload."
}

function Test-RenderEndpoint {
    # Whether a sound device, as Get-PnpDevice -Class AudioEndpoint lists it,
    # is an output (render) endpoint: MMDevice ids of outputs start {0.0.0.,
    # of inputs {0.0.1.
    param([Parameter(Mandatory = $true)]$Endpoint)
    return ("$($Endpoint.InstanceId)" -like 'SWD\MMDEVAPI\{0.0.0.*')
}

function Test-ActiveRenderEndpoint {
    # Whether any of these endpoints is an output that works (Status OK).
    param([object[]]$Endpoints = @())
    foreach ($endpoint in @($Endpoints)) {
        if ($null -ne $endpoint -and (Test-RenderEndpoint -Endpoint $endpoint) -and "$($endpoint.Status)" -eq 'OK') { return $true }
    }
    return $false
}

function Get-RenderEndpointLine {
    # The outputs among these endpoints, one line each for the log: "Speakers (Steam Streaming Speakers): OK".
    param([object[]]$Endpoints = @())
    return @(@($Endpoints) | Where-Object { $null -ne $_ -and (Test-RenderEndpoint -Endpoint $_) } | ForEach-Object {
            $name = if ("$($_.FriendlyName)") { "$($_.FriendlyName)" } else { "$($_.InstanceId)" }
            '{0}: {1}' -f $name, $_.Status
        })
}

function Test-AudioServiceReady {
    # Whether the audio services start with Windows and run, as Get-Service lists them.
    param([object[]]$Services = @(), [string[]]$Names = $AudioServices)
    foreach ($name in $Names) {
        $service = @($Services) | Where-Object { $null -ne $_ -and $_.Name -eq $name } | Select-Object -First 1
        if ($null -eq $service) { return $false }
        if ("$($service.StartType)" -ne 'Automatic' -or "$($service.Status)" -ne 'Running') { return $false }
    }
    return $true
}

function Get-SteamSpeakersMember {
    # The paths of the speakers' files inside Steam's drivers.exe, as tar.exe names them.
    param([Parameter(Mandatory = $true)]$Driver)
    return @($Driver.Files.Keys | ForEach-Object { '{0}/{1}' -f $Driver.Folder, $_ })
}

function Test-PinnedFile {
    # Whether every file of the list is in the folder with its pinned SHA-256.
    param(
        [Parameter(Mandatory = $true)][string]$Folder,
        [Parameter(Mandatory = $true)]$Expected
    )
    foreach ($name in $Expected.Keys) {
        $path = Join-Path $Folder $name
        if (-not (Test-Path -LiteralPath $path)) { return $false }
        if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne "$($Expected[$name])".ToUpperInvariant()) { return $false }
    }
    return $true
}

# --- Logging and running things ---------------------------------------------------

function Write-Log {
    param([string]$Message)
    $line = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
    Write-Host $line
    if (-not $DryRun) {
        try { Add-Content -Path $SetupLog -Value $line -Encoding UTF8 } catch { }
    }
}

function Add-Warning {
    param([string]$Message)
    $script:Warnings.Add($Message)
    Write-Log "WARNING: $Message"
}

function Invoke-Step {
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [Parameter(Mandatory = $true)][scriptblock]$Done,
        [Parameter(Mandatory = $true)][string]$Plan,
        [Parameter(Mandatory = $true)][scriptblock]$Do
    )
    $script:StepNumber++
    $label = '[{0}] {1}' -f $script:StepNumber, $Name
    $isDone = $false
    try { $isDone = [bool](& $Done) } catch { $isDone = $false }
    if ($isDone) {
        Write-Log "$label - already done, skipped."
        return
    }
    if ($DryRun) {
        Write-Log "$label - would: $Plan"
        return
    }
    Write-Log "$label - $Plan"
    & $Do
    Write-Log "$label - done."
}

function Invoke-Tool {
    # Runs a program and logs what it prints. Returns its exit code. Not for
    # commands whose output could hold a secret.
    param(
        [Parameter(Mandatory = $true)][string]$Exe,
        [string[]]$Arguments = @(),
        [string]$WorkDir = (Get-Location).Path,
        [switch]$ShowOutput
    )
    $previous = $ErrorActionPreference
    # Programs write progress to stderr; that must not stop the script.
    $ErrorActionPreference = 'Continue'
    $code = 1
    Push-Location $WorkDir
    try {
        $output = & $Exe @Arguments 2>&1 | ForEach-Object { "$_" }
        $code = $LASTEXITCODE
        foreach ($line in @($output)) {
            if ($null -eq $line -or $line -eq '') { continue }
            if ($ShowOutput) { Write-Host "      $line" }
            if (-not $DryRun) {
                try { Add-Content -Path $SetupLog -Value "      $line" -Encoding UTF8 } catch { }
            }
        }
    }
    finally {
        Pop-Location
        $ErrorActionPreference = $previous
    }
    if ($null -eq $code) { $code = 0 }
    return $code
}

function Assert-Tool {
    param([string]$What, [int]$ExitCode)
    if ($ExitCode -ne 0) { throw "$What failed (exit code $ExitCode). See $SetupLog." }
}

function Test-Command {
    param([string]$Name)
    return ($null -ne (Get-Command $Name -ErrorAction SilentlyContinue))
}

function Update-PathFromRegistry {
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = (@($machine, $user) | Where-Object { $_ }) -join ';'
}

function ConvertTo-PlainText {
    param([Security.SecureString]$Secure)
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secure)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}

function Wait-ForUser {
    # Something only a person can do. Without one at the keyboard, stop.
    param([Parameter(Mandatory = $true)][string]$Message)
    if ($NonInteractive) { throw $Message }
    Write-Host ''
    Write-Host "  $Message"
    [void](Read-Host '  Press Enter when that is done')
}

function Set-RegValue {
    param([string]$Path, [string]$Name, $Value, [string]$Type)
    if (-not (Test-Path $Path)) { [void](New-Item -Path $Path -Force) }
    Set-ItemProperty -Path $Path -Name $Name -Value $Value -Type $Type
}

function Test-RegValue {
    param([string]$Path, [string]$Name, $Value)
    if (-not (Test-Path $Path)) { return $false }
    $item = Get-ItemProperty -Path $Path
    $property = $item.PSObject.Properties[$Name]
    return ($null -ne $property -and "$($property.Value)" -eq "$Value")
}

function Get-PlayAccount {
    # The account buyers play in, as far as it exists yet: before the setup
    # has made it (a dry run) it has a name and no SID; before its first
    # logon, or the setup's making of its profile, no profile.
    $user = Get-LocalUser -Name $PlayUser -ErrorAction SilentlyContinue
    $sid = if ($null -ne $user) { $user.SID.Value } else { '' }
    return @{
        Sid     = $sid
        Account = "$env:COMPUTERNAME\$PlayUser"
        Domain  = $env:COMPUTERNAME
        User    = $PlayUser
        Profile = (Get-ProfilePath -Sid $sid)
        Hive    = ''
        Exists  = ($null -ne $user)
    }
}

function Get-ProfilePath {
    param([AllowEmptyString()][string]$Sid)
    if ([string]::IsNullOrWhiteSpace($Sid)) { return '' }
    $profileKey = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$Sid"
    if (-not (Test-Path $profileKey)) { return '' }
    return [Environment]::ExpandEnvironmentVariables((Get-ItemProperty $profileKey).ProfileImagePath)
}

function Test-LoggedOn {
    # An account's registry hive is loaded under its SID while it is logged
    # on. (The setup loads one under a name of its own, never that.)
    param([AllowEmptyString()][string]$Sid)
    if ([string]::IsNullOrWhiteSpace($Sid)) { return $false }
    return (Test-Path "Registry::HKEY_USERS\$Sid")
}

function New-AccountProfile {
    # The account's profile folder and registry hive, made the way its first
    # logon would make them, so that its settings can be written before it
    # has ever logged on.
    param([Parameter(Mandatory = $true)][string]$Sid, [Parameter(Mandatory = $true)][string]$User)
    if (-not ('PlayMeter.UserEnv' -as [type])) {
        Add-Type -Namespace PlayMeter -Name UserEnv -MemberDefinition @'
[DllImport("userenv.dll", CharSet = CharSet.Unicode)]
public static extern int CreateProfile(string pszUserSid, string pszUserName, System.Text.StringBuilder pszProfilePath, uint cchProfilePath);
'@
    }
    $path = New-Object Text.StringBuilder 260
    $result = [PlayMeter.UserEnv]::CreateProfile($Sid, $User, $path, 260)
    # 0x800700B7: it exists already.
    if ($result -ne 0 -and $result -ne -2147024713) {
        throw ('The profile of {0} could not be made (0x{1:X8}).' -f $User, $result)
    }
}

function Mount-AccountHive {
    # The registry hive of an account: the one loaded while it is logged on,
    # else its NTUSER.DAT, loaded by the setup under a name of its own until
    # Dismount-AccountHive. $null when there is none to read.
    param([AllowEmptyString()][string]$Sid)
    if ([string]::IsNullOrWhiteSpace($Sid)) { return $null }
    if (Test-LoggedOn -Sid $Sid) { return @{ Path = "Registry::HKEY_USERS\$Sid"; Name = $null } }
    $folder = Get-ProfilePath -Sid $Sid
    if ($folder -eq '' -or $DryRun) { return $null }
    $file = Join-Path $folder 'NTUSER.DAT'
    if (-not (Test-Path $file)) { return $null }
    $name = "PlayMeter-$Sid"
    if (-not (Test-Path "Registry::HKEY_USERS\$name")) {
        if ((Invoke-Tool -Exe 'reg.exe' -Arguments @('load', "HKU\$name", $file)) -ne 0) { return $null }
    }
    return @{ Path = "Registry::HKEY_USERS\$name"; Name = $name }
}

function Dismount-AccountHive {
    param([hashtable]$Hive)
    if ($null -eq $Hive -or $null -eq $Hive.Name) { return }
    # PowerShell lets go of the keys it read only when they are collected.
    for ($attempt = 1; $attempt -le 5; $attempt++) {
        [GC]::Collect()
        [GC]::WaitForPendingFinalizers()
        if ((Invoke-Tool -Exe 'reg.exe' -Arguments @('unload', "HKU\$($Hive.Name)")) -eq 0) { return }
        Start-Sleep -Seconds 1
    }
    Add-Warning "The registry of an account stays loaded as HKU\$($Hive.Name) until Windows restarts."
}

function Find-SteamExe {
    $candidates = @()
    $steamKey = if ($script:Stream.Hive) { Join-Path $script:Stream.Hive 'Software\Valve\Steam' } else { '' }
    if ($steamKey -and (Test-Path $steamKey)) {
        $property = (Get-ItemProperty $steamKey).PSObject.Properties['SteamExe']
        if ($null -ne $property) { $candidates += "$($property.Value)".Replace('/', '\') }
    }
    $candidates += (Join-Path ${env:ProgramFiles(x86)} 'Steam\steam.exe')
    $candidates += (Join-Path $env:ProgramFiles 'Steam\steam.exe')
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path $candidate)) { return $candidate }
    }
    return $null
}

function Get-SteamBootstrapLog {
    # The last 64 KiB of Steam's bootstrap log, or $null when there is none.
    # Steam keeps the file open, so it is read with others' writes allowed.
    param([Parameter(Mandatory = $true)][string]$SteamDir)
    $path = Join-Path $SteamDir 'logs\bootstrap_log.txt'
    if (-not (Test-Path $path)) { return $null }
    try {
        $stream = [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
        try {
            $length = [int][Math]::Min($stream.Length, 65536)
            [void]$stream.Seek(-$length, [IO.SeekOrigin]::End)
            $buffer = New-Object byte[] $length
            $read = $stream.Read($buffer, 0, $length)
            return [Text.Encoding]::UTF8.GetString($buffer, 0, $read)
        }
        finally { $stream.Dispose() }
    }
    catch { return $null }
}

function Test-SteamClientReady {
    # Steam's client is installed (what its bootstrapper downloads on the
    # first start) and no update of it is under way.
    param([Parameter(Mandatory = $true)][string]$SteamDir)
    if (-not (Test-Path (Join-Path $SteamDir 'package\steam_client_win32.installed'))) { return $false }
    if (-not (Test-Path (Join-Path $SteamDir 'steamui.dll'))) { return $false }
    return (-not (Test-SteamBootstrapBusy -Log (Get-SteamBootstrapLog -SteamDir $SteamDir)))
}

function Get-SteamProcess {
    # Steam's processes in this setup's own session, or with -Others in every other one.
    param(
        [string]$Name = 'steam',
        [switch]$Others
    )
    $session = (Get-Process -Id $PID).SessionId
    return @(Get-Process -Name $Name -ErrorAction SilentlyContinue | Where-Object {
            ($_.SessionId -eq $session) -ne [bool]$Others
        })
}

function Set-SteamPause {
    # The pause file, written anew: the account's shell keeps Steam closed
    # while it is younger than two minutes.
    [void](New-Item -ItemType Directory -Path $SteamPauseDir -Force)
    [IO.File]::WriteAllText($SteamPause, 'setup')
}

function Stop-SetupSteam {
    # Has the Steam this setup started close itself, and ends it after a minute.
    param([Parameter(Mandatory = $true)][string]$SteamExe)
    if ((Get-SteamProcess).Count -eq 0) { return }
    Start-Process -FilePath $SteamExe -ArgumentList '-shutdown' | Out-Null
    $deadline = (Get-Date).AddSeconds(60)
    while ((Get-Date) -lt $deadline -and (Get-SteamProcess).Count -gt 0) { Start-Sleep -Seconds 2 }
    $left = Get-SteamProcess
    if ($left.Count -gt 0) {
        Write-Log '      Steam did not close within a minute; it was ended.'
        $left | Stop-Process -Force -ErrorAction SilentlyContinue
    }
}

function Invoke-SteamWarmUp {
    # Starts Steam once as administrator, waits until its client is fully
    # installed and it runs (its web helper is up), and closes it again. Ten
    # minutes at most, tried twice. The account that plays keeps its Steam
    # closed meanwhile (the pause file); one that is still running after 30
    # seconds is ended, since two Steams must not install into one folder.
    param([Parameter(Mandatory = $true)][string]$SteamExe)
    $steamDir = Split-Path -Parent $SteamExe
    try {
        Set-SteamPause
        $deadline = (Get-Date).AddSeconds(30)
        while ((Get-Date) -lt $deadline -and (Get-SteamProcess -Others).Count -gt 0) { Start-Sleep -Seconds 2 }
        $others = Get-SteamProcess -Others
        if ($others.Count -gt 0) {
            Write-Log '      Steam of the account that plays did not close; it was ended.'
            $others | Stop-Process -Force -ErrorAction SilentlyContinue
        }
        for ($attempt = 1; $attempt -le 2; $attempt++) {
            Write-Log "      Starting Steam to finish installing its client (try $attempt of 2, $SteamWarmUpMinutes minutes at most)"
            Start-Process -FilePath $SteamExe -ArgumentList '-silent' | Out-Null
            $deadline = (Get-Date).AddMinutes($SteamWarmUpMinutes)
            $readyLooks = 0
            while ((Get-Date) -lt $deadline -and $readyLooks -lt 2) {
                Start-Sleep -Seconds 5
                Set-SteamPause
                $running = (Get-SteamProcess -Name 'steamwebhelper').Count -gt 0
                if ($running -and (Test-SteamClientReady -SteamDir $steamDir)) { $readyLooks++ } else { $readyLooks = 0 }
            }
            Stop-SetupSteam -SteamExe $SteamExe
            if ($readyLooks -ge 2) {
                Write-Log '      Steam''s client is installed and up to date.'
                return
            }
            Write-Log "      Steam's client was not installed within $SteamWarmUpMinutes minutes."
        }
        throw "Steam could not finish installing its client (tried twice, $SteamWarmUpMinutes minutes each). Check that this PC reaches the internet and run the setup again. Steam's own log: $(Join-Path $steamDir 'logs\bootstrap_log.txt')"
    }
    finally {
        Remove-Item -Path $SteamPause -Force -ErrorAction SilentlyContinue
    }
}

function Test-SteamService {
    return ($null -ne (Get-Service -Name $SteamServiceName -ErrorAction SilentlyContinue))
}

function Get-AudioEndpoint {
    # Every sound endpoint Windows has, outputs and inputs.
    return @(Get-PnpDevice -Class AudioEndpoint -PresentOnly -ErrorAction SilentlyContinue |
            Select-Object FriendlyName, InstanceId, Status)
}

function Write-RenderEndpoint {
    # The check that the stream has sound to capture: every output device, logged.
    $lines = @(Get-RenderEndpointLine -Endpoints (Get-AudioEndpoint))
    if ($lines.Count -eq 0) { Write-Log '      Sound outputs: none.' }
    foreach ($line in $lines) { Write-Log "      Sound output: $line" }
}

function Wait-ActiveRenderEndpoint {
    param([int]$Seconds = 30)
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        if (Test-ActiveRenderEndpoint -Endpoints (Get-AudioEndpoint)) { return $true }
        Start-Sleep -Seconds 2
    }
    return (Test-ActiveRenderEndpoint -Endpoints (Get-AudioEndpoint))
}

function Get-SteamSpeakersDevice {
    return @(Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object {
            @($_.HardwareID) -contains $SteamSpeakers.HardwareId
        })
}

function Add-DriverInstallType {
    # SetupAPI and newdev.dll, the calls Windows' own device installers use.
    if ('PlayMeter.DriverInstall' -as [type]) { return }
    Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

namespace PlayMeter {
    public static class DriverInstall {
        [StructLayout(LayoutKind.Sequential)]
        struct SP_DEVINFO_DATA { public int cbSize; public Guid ClassGuid; public int DevInst; public IntPtr Reserved; }

        [DllImport("newdev.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool DiInstallDriverW(IntPtr hwnd, string infPath, int flags, out bool needReboot);
        [DllImport("newdev.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool UpdateDriverForPlugAndPlayDevicesW(IntPtr hwnd, string hardwareId, string infPath, int flags, out bool needReboot);
        [DllImport("setupapi.dll", SetLastError = true)]
        static extern IntPtr SetupDiCreateDeviceInfoList(ref Guid classGuid, IntPtr hwnd);
        [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool SetupDiCreateDeviceInfoW(IntPtr set, string name, ref Guid classGuid, string description, IntPtr hwnd, int flags, ref SP_DEVINFO_DATA data);
        [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool SetupDiSetDeviceRegistryPropertyW(IntPtr set, ref SP_DEVINFO_DATA data, int property, byte[] buffer, int size);
        [DllImport("setupapi.dll", SetLastError = true)]
        static extern bool SetupDiCallClassInstaller(int function, IntPtr set, ref SP_DEVINFO_DATA data);
        [DllImport("setupapi.dll", SetLastError = true)]
        static extern bool SetupDiDestroyDeviceInfoList(IntPtr set);

        const int DICD_GENERATE_ID = 1;
        const int SPDRP_HARDWAREID = 1;
        const int DIF_REGISTERDEVICE = 0x19;
        const int INSTALLFLAG_FORCE = 1;

        static Exception Failed(string what) {
            return new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), what + " failed");
        }

        // Puts the driver in Windows' store and installs it. An INF that names
        // its own root device (Steam's does, in [DeviceInstall32]) gets it.
        public static bool InstallInf(string infPath) {
            bool reboot;
            if (!DiInstallDriverW(IntPtr.Zero, infPath, 0, out reboot)) throw Failed("DiInstallDriver");
            return reboot;
        }

        // A root device of its own for a hardware id, then the driver on it:
        // what devcon install does, for an INF that makes no device itself.
        public static bool CreateRootDevice(string hardwareId, string className, Guid classGuid, string infPath) {
            IntPtr set = SetupDiCreateDeviceInfoList(ref classGuid, IntPtr.Zero);
            if (set == new IntPtr(-1)) throw Failed("SetupDiCreateDeviceInfoList");
            try {
                SP_DEVINFO_DATA data = new SP_DEVINFO_DATA();
                data.cbSize = Marshal.SizeOf(typeof(SP_DEVINFO_DATA));
                if (!SetupDiCreateDeviceInfoW(set, className, ref classGuid, null, IntPtr.Zero, DICD_GENERATE_ID, ref data)) throw Failed("SetupDiCreateDeviceInfo");
                byte[] ids = Encoding.Unicode.GetBytes(hardwareId + "\0\0");
                if (!SetupDiSetDeviceRegistryPropertyW(set, ref data, SPDRP_HARDWAREID, ids, ids.Length)) throw Failed("SetupDiSetDeviceRegistryProperty");
                if (!SetupDiCallClassInstaller(DIF_REGISTERDEVICE, set, ref data)) throw Failed("SetupDiCallClassInstaller");
            }
            finally { SetupDiDestroyDeviceInfoList(set); }
            bool reboot;
            if (!UpdateDriverForPlugAndPlayDevicesW(IntPtr.Zero, hardwareId, infPath, INSTALLFLAG_FORCE, out reboot)) throw Failed("UpdateDriverForPlugAndPlayDevices");
            return reboot;
        }
    }
}
'@
}

function Install-SteamSpeaker {
    # Takes Steam Streaming Speakers out of Steam's drivers.exe, checks the
    # files against their pinned SHA-256 and installs the driver, which makes
    # its own root device. If none appears, the device is made here.
    if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { throw "Steam's sound driver is for x64 Windows; this PC is $($env:PROCESSOR_ARCHITECTURE)." }
    $steamExe = Find-SteamExe
    if ($null -eq $steamExe) { throw 'Steam is not installed, so its sound driver is not there.' }
    $archive = Join-Path (Split-Path -Parent $steamExe) $SteamSpeakers.Archive
    if (-not (Test-Path -LiteralPath $archive)) { throw "Steam's driver archive is not there ($archive). Run the setup again once Steam has updated itself." }
    if (-not (Test-Command 'tar.exe')) { throw 'tar.exe, which Windows has from Windows 10 1803 and Server 2019 on, is not on this PC.' }

    Remove-Item -LiteralPath $SteamSpeakersDir -Recurse -Force -ErrorAction SilentlyContinue
    [void](New-Item -ItemType Directory -Path $SteamSpeakersDir -Force)
    $code = Invoke-Tool -Exe 'tar.exe' -Arguments (@('-xf', $archive, '-C', $SteamSpeakersDir) + (Get-SteamSpeakersMember -Driver $SteamSpeakers))
    Assert-Tool -What "Taking the sound driver out of $archive" -ExitCode $code
    $folder = Join-Path $SteamSpeakersDir ($SteamSpeakers.Folder -replace '/', '\')
    if (-not (Test-PinnedFile -Folder $folder -Expected $SteamSpeakers.Files)) {
        throw "The sound driver in $archive is not the one this setup knows (its SHA-256 differs), so it was not installed."
    }
    $inf = Join-Path $folder $SteamSpeakers.Inf

    Add-DriverInstallType
    $reboot = [PlayMeter.DriverInstall]::InstallInf($inf)
    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $deadline -and @(Get-SteamSpeakersDevice).Count -eq 0) { Start-Sleep -Seconds 1 }
    if (@(Get-SteamSpeakersDevice).Count -eq 0) {
        Write-Log '      The driver made no device of its own; making it.'
        $reboot = [PlayMeter.DriverInstall]::CreateRootDevice($SteamSpeakers.HardwareId, 'MEDIA', [Guid]$MediaClassGuid, $inf) -or $reboot
    }
    foreach ($device in Get-SteamSpeakersDevice) {
        Write-Log "      $($device.FriendlyName): $($device.Status)"
    }
    if ($reboot) { $script:RebootNeeded = $true }
}

function Test-MoonlightWebAnswers {
    if (-not (Test-Command 'curl.exe')) { return $false }
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $answer = & curl.exe -k -s -m 5 "$MoonlightWebUrl/api/health" 2>$null
        return ($LASTEXITCODE -eq 0 -and "$answer" -match '"version"')
    }
    catch { return $false }
    finally { $ErrorActionPreference = $previous }
}

function Test-MoonlightWebPublic {
    # Whether MoonlightWeb's "Internet access" is on. Asked of it as this PC,
    # which it answers in full.
    if (-not (Test-Command 'curl.exe')) { return $false }
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $answer = & curl.exe -k -s -m 5 "$MoonlightWebUrl/api/internet/status" 2>$null
        return ($LASTEXITCODE -eq 0 -and "$answer" -match '"internet_access_enabled"\s*:\s*true')
    }
    catch { return $false }
    finally { $ErrorActionPreference = $previous }
}

function Protect-File {
    # Only SYSTEM and Administrators may read it: a buyer's programs, which
    # run without administrator rights, cannot.
    param([string]$Path)
    if (Test-Path $Path) {
        [void](Invoke-Tool -Exe 'icacls.exe' -Arguments @($Path, '/inheritance:r', '/grant:r', '*S-1-5-18:F', '*S-1-5-32-544:F'))
    }
}

function Write-Phase {
    # A line the installer reads to move its progress bar: "==> [4/14] Git for Windows".
    param([Parameter(Mandatory = $true)][string]$Title)
    $script:Phase++
    Write-Log ('==> [{0}/{1}] {2}' -f $script:Phase, $PhaseCount, $Title)
}

function Save-VerifiedDownload {
    # Downloads $Url into the setup's own folder and returns its path, only
    # once its SHA-256 is $Sha256. A file already there with that hash is
    # used again; one with another hash is deleted.
    param(
        [Parameter(Mandatory = $true)][string]$Url,
        [Parameter(Mandatory = $true)][string]$Sha256,
        [string]$FileName = ([uri]$Url).Segments[-1]
    )
    [void](New-Item -ItemType Directory -Path $DownloadDir -Force)
    $target = Join-Path $DownloadDir $FileName
    $wanted = $Sha256.ToLowerInvariant()
    if ((Test-Path $target) -and (Get-FileHash -Path $target -Algorithm SHA256).Hash.ToLowerInvariant() -eq $wanted) {
        Write-Log "      $FileName was downloaded before and its SHA-256 matches."
        return $target
    }
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Write-Log "      Downloading $Url"
    Invoke-WebRequest -Uri $Url -OutFile $target -UseBasicParsing
    $hash = (Get-FileHash -Path $target -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($hash -ne $wanted) {
        Remove-Item $target -Force
        throw "The download of $FileName is not the published file (SHA-256 $hash, expected $wanted). It was deleted and nothing was installed."
    }
    Write-Log "      SHA-256 matches the publisher's: $hash"
    return $target
}

function Install-Downloaded {
    # Runs an installer silently and waits for it. A restart it asks for is
    # remembered for the end.
    param(
        [Parameter(Mandatory = $true)][string]$What,
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$Arguments = @()
    )
    Write-Log "      Installing $What silently"
    $process = Start-Process -FilePath $FilePath -ArgumentList $Arguments -Wait -PassThru
    $outcome = Get-InstallerOutcome -ExitCode $process.ExitCode
    if ($outcome -eq 'failed') { throw "The installer of $What stopped with exit code $($process.ExitCode). See $SetupLog." }
    if ($outcome -eq 'restart') { $script:RebootNeeded = $true }
    Update-PathFromRegistry
}

function Test-NodeReady {
    if (-not (Test-Command 'node')) { return $false }
    return (Test-NodeVersion -Version "$(& node --version 2>$null)" -Major $NodeMajor)
}

function Test-ViGEmBus {
    return ($null -ne (Get-Service -Name 'ViGEmBus' -ErrorAction SilentlyContinue))
}

function Get-GpuDevices {
    # The display adapters and every NVIDIA device on the PCI bus.
    return @(Get-PnpDevice -PresentOnly -ErrorAction Stop | Where-Object {
            $_.Class -eq 'Display' -or "$($_.InstanceId)" -like 'PCI\VEN_10DE*'
        } | ForEach-Object {
            @{ Class = "$($_.Class)"; FriendlyName = "$($_.FriendlyName)"; InstanceId = "$($_.InstanceId)"; Status = "$($_.Status)" }
        })
}

# --- The steps -----------------------------------------------------------------------

function Step-Gpu {
    Write-Phase 'Graphics driver'
    if ($SkipGpuCheck) {
        Write-Log '      -SkipGpuCheck: the NVIDIA driver is not looked for.'
        return
    }
    $devices = @()
    try { $devices = Get-GpuDevices }
    catch { Add-Warning 'The graphics cards could not be listed, so the NVIDIA driver was not checked.'; return }
    $problem = Get-GpuProblem -Devices $devices
    if ($null -eq $problem) {
        $card = @($devices | Where-Object { $_.Class -eq 'Display' -and $_.Status -eq 'OK' -and $_.FriendlyName -like '*NVIDIA*' })
        if ($card.Count -gt 0) { Write-Log "      $($card[0].FriendlyName), driver installed." }
        return
    }
    if ($DryRun) {
        Write-Log "      would stop here: $problem"
        return
    }
    throw $problem
}

function Test-AutoLogonSet {
    param([Parameter(Mandatory = $true)][string]$User)
    if (-not (Test-Path $WinlogonKey)) { return $false }
    $current = Get-ItemProperty -Path $WinlogonKey
    $password = $current.PSObject.Properties['DefaultPassword']
    return ((Test-RegValue -Path $WinlogonKey -Name 'AutoAdminLogon' -Value '1') -and
        (Test-RegValue -Path $WinlogonKey -Name 'DefaultUserName' -Value $User) -and
        $null -ne $password -and "$($password.Value)" -ne '')
}

function Step-Prerequisites {
    Write-Phase "Node.js $NodeMajor LTS"
    Invoke-Step -Name "Node.js $NodeMajor LTS" -Done { Test-NodeReady } `
        -Plan "download the newest Node.js $NodeMajor MSI from nodejs.org, check it against its SHASUMS256.txt and install it silently" -Do {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $sums = (Invoke-WebRequest -Uri "$NodeDist/SHASUMS256.txt" -UseBasicParsing).Content
        if ($sums -is [byte[]]) { $sums = [Text.Encoding]::ASCII.GetString($sums) }
        $msi = Get-NodeMsiName -Sums $sums -Architecture $env:PROCESSOR_ARCHITECTURE -Major $NodeMajor
        if ($null -eq $msi) { throw "nodejs.org lists no Node.js $NodeMajor installer for this processor ($($env:PROCESSOR_ARCHITECTURE))." }
        $file = Save-VerifiedDownload -Url "$NodeDist/$msi" -Sha256 (Get-ChecksumFromList -Sums $sums -FileName $msi)
        Install-Downloaded -What $msi -FilePath "$env:SystemRoot\System32\msiexec.exe" -Arguments @('/i', "`"$file`"", '/qn', '/norestart')
        if (-not (Test-NodeReady)) { throw "Node.js was installed but node.exe is not found. Restart Windows and run this setup again." }
    }

    Write-Phase 'Git for Windows'
    Invoke-Step -Name 'Git' -Done { Test-Command 'git' } `
        -Plan 'download Git for Windows from its GitHub release, check its SHA-256 and install it silently' -Do {
        $file = Save-VerifiedDownload -Url $Downloads.Git.Url -Sha256 $Downloads.Git.Sha256
        Install-Downloaded -What 'Git for Windows' -FilePath $file -Arguments $Downloads.Git.Args
        if (-not (Test-Command 'git')) { throw 'Git was installed but git.exe is not found. Restart Windows and run this setup again.' }
    }

    Write-Phase 'Steam'
    Invoke-Step -Name 'Steam' -Done { $null -ne (Find-SteamExe) } `
        -Plan 'download Steam''s installer from Valve, check its SHA-256 and install it silently' -Do {
        $file = Save-VerifiedDownload -Url $Downloads.Steam.Url -Sha256 $Downloads.Steam.Sha256
        Install-Downloaded -What 'Steam' -FilePath $file -Arguments $Downloads.Steam.Args
        if ($null -eq (Find-SteamExe)) { throw 'Steam was installed but steam.exe is not found.' }
    }

    # Steam's installer puts only its bootstrapper there; the client comes on
    # its first start, which does not get through in an account that is not
    # an administrator. So it is done here, and the service that lets Steam
    # update itself from such an account is made sure of.
    Invoke-Step -Name 'Steam''s client' -Done { Test-SteamClientReady -SteamDir (Split-Path -Parent (Find-SteamExe)) } `
        -Plan "start Steam once as administrator until its client is installed and up to date ($SteamWarmUpMinutes minutes at most, tried twice), then close it" -Do {
        Invoke-SteamWarmUp -SteamExe (Find-SteamExe)
    }
    Invoke-Step -Name $SteamServiceName -Done { Test-SteamService } `
        -Plan "install the $SteamServiceName (Steam\bin\steamservice.exe /install), so that Steam can update itself in the account buyers play in" -Do {
        $service = Join-Path (Split-Path -Parent (Find-SteamExe)) 'bin\steamservice.exe'
        if (-not (Test-Path $service)) { throw "Steam's service program is not there ($service). Run the setup again." }
        [void](Invoke-Tool -Exe $service -Arguments @('/install'))
        if (-not (Test-SteamService)) { [void](Invoke-Tool -Exe $service -Arguments @('/repair')) }
        if (-not (Test-SteamService)) { throw "The $SteamServiceName could not be installed. See $SetupLog." }
    }

    Write-Phase 'ViGEmBus (gamepads)'
    Invoke-Step -Name 'ViGEmBus, the virtual gamepad driver' -Done { Test-ViGEmBus } `
        -Plan 'download ViGEmBus from its GitHub release, check its SHA-256 and install it silently' -Do {
        $file = Save-VerifiedDownload -Url $Downloads.ViGEmBus.Url -Sha256 $Downloads.ViGEmBus.Sha256
        # Gamepads are optional: a failed driver install must not stop the seller.
        # The MSI log tells us why (exit code 1603 is a generic MSI failure).
        $msiLog = Join-Path $DownloadDir 'vigembus-msi.log'
        try {
            Install-Downloaded -What 'ViGEmBus' -FilePath $file -Arguments ($Downloads.ViGEmBus.Args + @('/L*V', "`"$msiLog`""))
        }
        catch {
            Add-Warning "ViGEmBus (gamepads) could not be installed: $($_.Exception.Message) Keyboard and mouse work; for gamepads, restart Windows and run the setup again. MSI log: $msiLog"
            return
        }
        if (-not (Test-ViGEmBus)) { Add-Warning 'ViGEmBus was installed but its driver is not there yet; buyers'' gamepads may not work until Windows is restarted.' }
    }
}

function Step-Audio {
    # Sound is not worth stopping the setup for: whatever goes wrong here is
    # a warning, and the stream works without it.
    Write-Phase 'Sound for the stream'
    Invoke-Step -Name 'Windows audio services' -Done { Test-AudioServiceReady -Services (Get-Service -Name $AudioServices -ErrorAction SilentlyContinue) } `
        -Plan 'set Windows Audio and Windows Audio Endpoint Builder to start with Windows, and start them' -Do {
        try {
            foreach ($name in $AudioServices) {
                Set-Service -Name $name -StartupType Automatic
                Start-Service -Name $name
            }
        }
        catch { Add-Warning "The Windows audio services could not be started ($($_.Exception.Message)), so buyers may hear no sound." }
    }
    Invoke-Step -Name 'A sound output the stream can capture' -Done { Test-ActiveRenderEndpoint -Endpoints (Get-AudioEndpoint) } `
        -Plan 'install Steam Streaming Speakers, the virtual sound output in Steam''s own drivers, checked against its pinned SHA-256' -Do {
        try {
            Install-SteamSpeaker
            if (-not (Wait-ActiveRenderEndpoint -Seconds 30)) {
                Add-Warning 'Steam Streaming Speakers was installed but Windows shows no working sound output yet. Restart Windows; buyers hear no sound until there is one.'
                $script:RebootNeeded = $true
            }
        }
        catch { Add-Warning "No sound output could be added ($($_.Exception.Message)). Buyers hear no sound; the stream works without it." }
    }
    # The check that the stream has sound to capture, in every run (it only reads).
    Write-RenderEndpoint
}

function Step-MoonlightWeb {
    Write-Phase "MoonlightWeb $MoonlightWebVersion"
    Invoke-Step -Name "MoonlightWeb $MoonlightWebVersion" -Done { Test-Path $MoonlightWebExe } `
        -Plan 'download the pinned installer, verify its SHA-256 and install it silently' -Do {
        $architecture = $env:PROCESSOR_ARCHITECTURE
        if (-not $MoonlightWebInstallers.ContainsKey($architecture)) {
            throw "MoonlightWeb has no installer for this processor ($architecture)."
        }
        $installer = $MoonlightWebInstallers[$architecture]
        $target = Save-VerifiedDownload -Url "$MoonlightWebBase/$($installer.File)" -Sha256 $installer.Sha256
        $installArguments = Get-MoonlightWebInstallArguments -PublicPlayUrl $PublicPlayUrl
        if ($installArguments -contains '/INTERNET=yes') {
            Write-Log '      Installing with MoonlightWeb''s "Internet access" on: buyers come in through its public address.'
        }
        $process = Start-Process -FilePath $target -ArgumentList $installArguments -Wait -PassThru
        if ($process.ExitCode -ne 0 -or -not (Test-Path $MoonlightWebExe)) {
            Write-Log "      The silent install did not finish (exit code $($process.ExitCode)). Opening the installer."
            if (-not $NonInteractive) { Start-Process -FilePath $target }
            Wait-ForUser "MoonlightWeb could not be installed silently. Go through its installer ($target)."
        }
        if (-not (Test-Path $MoonlightWebExe)) { throw "MoonlightWeb is not installed at $MoonlightWebExe." }
    }

    # Installed from your account, it would stream your desktop. It is moved
    # to the account buyers play in: that account is recorded as its owner,
    # its logon task starts it in that account's session, and a server of any
    # other account is stopped, since only one can hold its ports.
    $play = $script:Stream
    Invoke-Step -Name "MoonlightWeb streams for $PlayUser (its recorded owner)" -Done {
        Test-RegValue -Path $MoonlightWebOwnerKey -Name 'OwnerSid' -Value $play.Sid
    } -Plan "record $PlayUser as the account MoonlightWeb streams for ($MoonlightWebOwnerKey, OwnerSid)" -Do {
        Set-RegValue -Path $MoonlightWebOwnerKey -Name 'OwnerSid' -Value $play.Sid -Type 'String'
    }

    $taskXml = Get-MoonlightWebTaskXml -Account $play.Account -ExePath $MoonlightWebExe
    Invoke-Step -Name "MoonlightWeb starts at the logon of $PlayUser, in its session" -Done {
        $task = Get-ScheduledTask -TaskName $MoonlightWebTask -ErrorAction SilentlyContinue
        if ($null -eq $task) { return $false }
        $logon = @($task.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' })
        return ((Test-TaskAccount -TaskUser "$($task.Principal.UserId)" -Account $play) -and
            $logon.Count -eq 1 -and (Test-TaskAccount -TaskUser "$($logon[0].UserId)" -Account $play) -and
            "$($task.Actions[0].Execute)".Trim('"') -eq $MoonlightWebExe)
    } -Plan "register MoonlightWeb's task '$MoonlightWebTask' for ${PlayUser}: at its logon, in its session, with its own rights (it was for the account that installed it)" -Do {
        Stop-ScheduledTask -TaskName $MoonlightWebTask -ErrorAction SilentlyContinue
        [void](Register-ScheduledTask -TaskName $MoonlightWebTask -Xml $taskXml -Force)
        if (-not (Test-LoggedOn -Sid $play.Sid)) { $script:RebootNeeded = $true }
    }

    if ([string]::IsNullOrWhiteSpace($PublicPlayUrl)) {
        # Its server's own settings, in its profile (none before it first ran).
        $settingsFile = if ($play.Profile -ne '') { Join-Path $play.Profile 'AppData\Roaming\MoonlightWeb\MoonlightWeb\settings.json' } else { '' }
        Invoke-Step -Name "MoonlightWeb's ""Internet access"" on for $PlayUser" -Done {
            $pending = if (Test-Path $MoonlightWebProvisioning) { [IO.File]::ReadAllText($MoonlightWebProvisioning) } else { '' }
            $settings = if ($settingsFile -ne '' -and (Test-Path $settingsFile)) { [IO.File]::ReadAllText($settingsFile) } else { '' }
            -not (Test-ProvisioningWanted -Pending $pending -Settings $settings)
        } -Plan 'write MoonlightWeb''s first-run file, which has the server of playmeter-play switch it on when it first starts' -Do {
            [IO.File]::WriteAllText($MoonlightWebProvisioning, (Get-MoonlightWebProvisioningJson), (New-Object Text.UTF8Encoding($false)))
            # MoonlightWeb applies the file only when an administrator alone could have written it.
            [void](Invoke-Tool -Exe 'icacls.exe' -Arguments @($MoonlightWebProvisioning, '/setowner', '*S-1-5-32-544'))
        }
    }

    Invoke-Step -Name 'No MoonlightWeb server of another account running' -Done {
        foreach ($process in @(Get-CimInstance -ClassName Win32_Process -Filter "Name = 'MoonlightWeb.exe'" -ErrorAction SilentlyContinue)) {
            $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid -ErrorAction SilentlyContinue
            if (Test-ForeignMoonlightWeb -OwnerSid "$($owner.Sid)" -PlaySid $play.Sid) { return $false }
        }
        return $true
    } -Plan 'stop it: it holds the ports, and streams a desktop nobody rents' -Do {
        foreach ($process in @(Get-CimInstance -ClassName Win32_Process -Filter "Name = 'MoonlightWeb.exe'" -ErrorAction SilentlyContinue)) {
            $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid -ErrorAction SilentlyContinue
            if (Test-ForeignMoonlightWeb -OwnerSid "$($owner.Sid)" -PlaySid $play.Sid) {
                Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
                Write-Log "      Stopped MoonlightWeb.exe (process $($process.ProcessId)) of $($owner.Sid)."
            }
        }
    }

    Invoke-Step -Name 'MoonlightWeb is running' -Done { (Test-MoonlightWebAnswers) -or -not (Test-LoggedOn -Sid $play.Sid) } `
        -Plan "start it through its logon task in $PlayUser's session and wait for it to answer on https://localhost" -Do {
        [void](Invoke-Tool -Exe 'schtasks.exe' -Arguments @('/Run', '/TN', $MoonlightWebTask))
        $deadline = (Get-Date).AddSeconds(90)
        while (-not (Test-MoonlightWebAnswers) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 3 }
        if (-not (Test-MoonlightWebAnswers)) {
            Add-Warning "MoonlightWeb does not answer on $MoonlightWebUrl yet. Restart Windows: it starts when $PlayUser is logged in."
        }
    }
    if (-not $DryRun -and -not (Test-LoggedOn -Sid $play.Sid)) {
        Write-Log "      MoonlightWeb starts when Windows logs $PlayUser in, after the restart."
        $script:RebootNeeded = $true
    }
}

function Step-Repository {
    Write-Phase 'This project, built'
    Invoke-Step -Name "Project in $InstallDir" -Done { Test-Path (Join-Path $InstallDir '.git') } `
        -Plan "clone $RepoUrl ($Branch)" -Do {
        Assert-Tool 'git clone' (Invoke-Tool -Exe 'git' -Arguments @('clone', '--branch', $Branch, $RepoUrl, $InstallDir))
    }

    Invoke-Step -Name 'Project is up to date' -Done {
        if (-not (Test-Path (Join-Path $InstallDir '.git'))) { return $false }
        [void](Invoke-Tool -Exe 'git' -Arguments @('-C', $InstallDir, 'fetch', '--quiet', 'origin', $Branch))
        $local = (& git -C $InstallDir rev-parse HEAD)
        $remote = (& git -C $InstallDir rev-parse "origin/$Branch")
        return ($local -eq $remote)
    } -Plan "pull the latest $Branch" -Do {
        $code = Invoke-Tool -Exe 'git' -Arguments @('-C', $InstallDir, 'pull', '--ff-only', 'origin', $Branch)
        if ($code -ne 0) {
            Add-Warning "git pull did not go through (local changes in ${InstallDir}). Continuing with the code that is there."
        }
    }

    # Built means: built from the commit that is checked out now. The commit of
    # the last build is written down, so new code is always installed and built
    # again, whether this script pulled it or somebody did by hand.
    $stamp = Join-Path $InstallDir '.git\kodesal-built'
    Invoke-Step -Name 'Dependencies installed and off-chain library built for this version' -Done {
        if (-not (Test-Path $stamp)) { return $false }
        $head = "$(& git -C $InstallDir rev-parse HEAD)".Trim()
        return (Test-BuildCurrent -BuiltCommit ([IO.File]::ReadAllText($stamp)) -HeadCommit $head `
                -Present @((Join-Path $OffChainDir 'dist\index.js'), (Join-Path $OffChainDir 'node_modules'), (Join-Path $AgentDir 'node_modules\tsx\dist\cli.mjs')))
    } -Plan 'npm install and build in off-chain, npm install in agent' -Do {
        # The stamp goes first: a build that stops halfway is not "built".
        if (Test-Path $stamp) { Remove-Item $stamp -Force }
        Assert-Tool 'npm install (off-chain)' (Invoke-Tool -Exe 'npm.cmd' -Arguments @('install', '--no-fund', '--no-audit', '--loglevel=error') -WorkDir $OffChainDir)
        Assert-Tool 'npm run build (off-chain)' (Invoke-Tool -Exe 'npm.cmd' -Arguments @('run', '--silent', 'build') -WorkDir $OffChainDir)
        Assert-Tool 'npm install (agent)' (Invoke-Tool -Exe 'npm.cmd' -Arguments @('install', '--no-fund', '--no-audit', '--loglevel=error') -WorkDir $AgentDir)
        $head = "$(& git -C $InstallDir rev-parse HEAD)".Trim()
        [IO.File]::WriteAllText($stamp, $head, (New-Object Text.ASCIIEncoding))
        Write-Log "      Built from commit $head"
    }
}

function Step-AgentConfig {
    Write-Phase 'The agent''s settings and key'
    Invoke-Step -Name 'Agent settings and key (agent\.env.local)' -Done { Test-Path $AgentEnv } `
        -Plan 'generate the agent''s key and write its settings' -Do {
        if ([string]::IsNullOrWhiteSpace($BackendUrl)) { throw 'Give -BackendUrl: where the marketplace runs, e.g. https://playmeter.io' }

        # The agent writes its own file: it generates the key and takes these
        # settings from the environment of that one command. It needs no
        # provider key: it reads the chain through the marketplace.
        $names = @('BACKEND_URL', 'PUBLIC_PLAY_URL', 'BUYER_ACCESS', 'MOONLIGHTWEB_URL', 'MOONLIGHTWEB_HOST')
        $code = 1
        try {
            $env:BACKEND_URL = $BackendUrl
            $env:PUBLIC_PLAY_URL = $PublicPlayUrl
            $env:BUYER_ACCESS = 'browser'
            $env:MOONLIGHTWEB_URL = $MoonlightWebUrl
            $env:MOONLIGHTWEB_HOST = $MoonlightWebHost
            # What it prints is the agent's address and key hash, both public.
            $code = Invoke-Tool -Exe 'npm.cmd' -Arguments @('run', '--silent', 'start', 'init') -WorkDir $AgentDir -ShowOutput
        }
        finally {
            foreach ($name in $names) { Remove-Item "Env:\$name" -ErrorAction SilentlyContinue }
        }
        Assert-Tool 'The agent''s first set-up' $code
        if (-not (Test-Path $AgentEnv)) { throw "The agent did not write $AgentEnv." }
    }

    # A PC that is set up already follows the marketplace to a new address:
    # the agent changes that one line of its file and nothing else in it.
    Invoke-Step -Name 'Agent reaches the marketplace at the address given (BACKEND_URL)' -Done {
        if ([string]::IsNullOrWhiteSpace($BackendUrl) -or -not (Test-Path $AgentEnv)) { return $true }
        Test-EnvFileSetting -Content ([IO.File]::ReadAllText($AgentEnv)) -Name 'BACKEND_URL' -Value $BackendUrl
    } -Plan "set BACKEND_URL in agent\.env.local to $BackendUrl" -Do {
        $code = 1
        try {
            $env:BACKEND_URL = $BackendUrl
            $code = Invoke-Tool -Exe 'npm.cmd' -Arguments @('run', '--silent', 'start', 'init') -WorkDir $AgentDir -ShowOutput
        }
        finally {
            Remove-Item 'Env:\BACKEND_URL' -ErrorAction SilentlyContinue
        }
        Assert-Tool 'Pointing the agent at the marketplace' $code
    }

    Invoke-Step -Name 'Agent files readable by administrators only' -Done {
        if (-not (Test-Path $AgentEnv)) { return $true }
        $acl = Get-Acl $AgentEnv
        $others = @($acl.Access | Where-Object {
                $sid = $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
                $sid -ne 'S-1-5-18' -and $sid -ne 'S-1-5-32-544'
            })
        return ($acl.AreAccessRulesProtected -and $others.Count -eq 0)
    } -Plan 'limit agent\.env.local and the agent''s state file to SYSTEM and Administrators' -Do {
        Protect-File $AgentEnv
        Protect-File (Join-Path $AgentDir '.agent-state.json')
    }
}

function Step-AgentService {
    Write-Phase 'The agent in the background'
    Invoke-Step -Name "Folder $DataDir" -Done { Test-Path $DataDir } -Plan 'create it for the logs' -Do {
        [void](New-Item -ItemType Directory -Path $DataDir -Force)
    }

    # The agent's log shows the link of the seller page while the PC has no
    # seller, so a buyer's programs must not be able to read it.
    Invoke-Step -Name "Folder $DataDir readable by administrators only" -Done {
        $acl = Get-Acl $DataDir
        $others = @($acl.Access | Where-Object {
                $sid = $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
                $sid -ne 'S-1-5-18' -and $sid -ne 'S-1-5-32-544'
            })
        return ($acl.AreAccessRulesProtected -and $others.Count -eq 0)
    } -Plan 'limit it, and the logs in it, to SYSTEM and Administrators' -Do {
        [void](Invoke-Tool -Exe 'icacls.exe' -Arguments @($DataDir, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'))
        [void](Invoke-Tool -Exe 'icacls.exe' -Arguments @((Join-Path $DataDir '*'), '/reset', '/T', '/Q'))
    }

    $nodeCommand = Get-Command 'node' -ErrorAction SilentlyContinue
    $nodeExe = 'node.exe'
    if ($null -ne $nodeCommand) { $nodeExe = $nodeCommand.Source }
    $agentEnvironment = Get-AgentEnvironment -Stream $script:Stream -Kiosk $script:Kiosk `
        -DisplayTaskName $DisplayTask -DisplayExchange $DisplayDir -SteamPauseFile $SteamPause
    $runner = Get-AgentRunnerContent -NodeExe $nodeExe -AgentDirectory $AgentDir -LogFile $AgentLog -Environment $agentEnvironment

    Invoke-Step -Name 'Agent start script' -Done {
        (Test-Path $AgentRunner) -and ([IO.File]::ReadAllText($AgentRunner) -eq $runner)
    } -Plan "write $AgentRunner" -Do {
        [IO.File]::WriteAllText($AgentRunner, $runner, (New-Object Text.ASCIIEncoding))
    }

    Invoke-Step -Name "Background task '$AgentTask'" -Done {
        $task = Get-ScheduledTask -TaskName $AgentTask -ErrorAction SilentlyContinue
        if ($null -eq $task) { return $false }
        return ($task.Principal.UserId -eq 'SYSTEM' -and "$($task.Actions[0].Arguments)" -like "*$AgentRunner*")
    } -Plan 'register it: at start-up, as SYSTEM, no window, restarted every minute when it fails' -Do {
        # As SYSTEM the agent has no console window: nothing a buyer could see,
        # close or freeze by clicking into it.
        $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\cmd.exe" -Argument "/c `"$AgentRunner`""
        $trigger = New-ScheduledTaskTrigger -AtStartup
        $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
        $settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
            -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries `
            -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
        [void](Register-ScheduledTask -TaskName $AgentTask -Action $action -Trigger $trigger -Principal $principal `
                -Settings $settings -Description 'PlayMeter: serves and settles rental sessions.' -Force)
    }
}

function Step-DisplayTask {
    Write-Phase 'The display follows the buyer''s screen'
    $stream = $script:Stream
    $arguments = Get-DisplayTaskArguments -ScriptPath $DisplayScript -ExchangeDir $DisplayDir

    Invoke-Step -Name "Folder $DisplayDir, writable by $($stream.User)" -Done {
        if (-not (Test-Path $DisplayDir)) { return $false }
        $acl = Get-Acl $DisplayDir
        $theirs = @($acl.Access | Where-Object {
                $_.AccessControlType -eq 'Allow' -and
                $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -eq $stream.Sid
            })
        return ($acl.AreAccessRulesProtected -and $theirs.Count -gt 0)
    } -Plan 'create it: SYSTEM and Administrators in full, that account to read and write' -Do {
        [void](New-Item -ItemType Directory -Path $DisplayDir -Force)
        [void](Invoke-Tool -Exe 'icacls.exe' -Arguments @($DisplayDir, '/inheritance:r', '/grant:r',
                '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', "*$($stream.Sid):(OI)(CI)M"))
    }

    Invoke-Step -Name "Task '$DisplayTask'" -Done {
        $task = Get-ScheduledTask -TaskName $DisplayTask -ErrorAction SilentlyContinue
        if ($null -eq $task) { return $false }
        $user = "$($task.Principal.UserId)"
        return (($user -eq $stream.User -or $user -eq $stream.Account -or $user -eq $stream.Sid) -and
            "$($task.Actions[0].Arguments)" -eq $arguments)
    } -Plan "register it: started by the agent, runs as $($stream.Account) in that account's own session, sets the display's mode for a buyer's screen" -Do {
        # No trigger: only the agent starts it. Interactive: it runs only while
        # that account is logged in, inside its session, where Windows lets a
        # program change the display's mode. No password is stored for it.
        $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument $arguments
        $principal = New-ScheduledTaskPrincipal -UserId $stream.Account -LogonType Interactive -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries `
            -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
        [void](Register-ScheduledTask -TaskName $DisplayTask -Action $action -Principal $principal `
                -Settings $settings -Description 'PlayMeter: puts the display in the mode of a buyer''s screen.' -Force)
    }
}

function Step-WindowsSettings {
    Write-Phase 'Windows settings and firewall'
    $stream = $script:Stream
    Write-Log "      Buyers play in $($stream.Account). Your own account is not changed."

    # Always: without it there is no desktop to stream after a restart.
    # A password made in this run is always handed on: the one Windows has may be an older one's.
    Invoke-Step -Name "Automatic logon of $($stream.User) at start-up" -Done { (Test-AutoLogonSet -User $stream.User) -and $null -eq $script:AutoLogonSecret } `
        -Plan 'set Windows to log that account in at start-up, with its random password (shown to nobody)' -Do {
        $current = Get-ItemProperty -Path $WinlogonKey
        $before = $current.PSObject.Properties['DefaultUserName']
        if ($null -ne $before -and "$($before.Value)" -ne '' -and "$($before.Value)" -ne $stream.User) {
            Write-Log "      Automatic logon was set for '$($before.Value)'; it is replaced by '$($stream.User)'."
        }
        if ($null -eq $script:AutoLogonSecret) { throw 'The password for the automatic logon was not made. Automatic logon was not changed.' }
        $secret = ConvertTo-PlainText $script:AutoLogonSecret
        $values = Get-AutoLogonValues -Account $stream.User -Domain $stream.Domain -Secret $secret
        foreach ($key in $values.Keys) {
            Set-ItemProperty -Path $WinlogonKey -Name $key -Value $values[$key] -Type String
        }
        # A count would switch automatic logon off again after that many starts.
        Remove-ItemProperty -Path $WinlogonKey -Name 'AutoLogonCount' -ErrorAction SilentlyContinue
        $secret = $null
        $script:AutoLogonSecret = $null
        $script:RebootNeeded = $true
    }

    # A "Microsoft Basic Display Adapter" next to a real NVIDIA card can become
    # the primary display, and then there is no picture to capture.
    $basic = @()
    $nvidia = @()
    try {
        $displays = @(Get-PnpDevice -Class Display -ErrorAction Stop)
        $basic = @($displays | Where-Object { $_.FriendlyName -like '*Microsoft Basic Display Adapter*' -and $_.Status -eq 'OK' })
        $nvidia = @($displays | Where-Object { $_.FriendlyName -like '*NVIDIA*' -and $_.Status -eq 'OK' })
    }
    catch { Write-Log '      The display adapters could not be listed; none is changed.' }
    if ($nvidia.Count -gt 0) {
        Invoke-Step -Name 'No Basic Display Adapter next to the NVIDIA card' -Done { $basic.Count -eq 0 } `
            -Plan 'disable the Microsoft Basic Display Adapter' -Do {
            foreach ($device in $basic) {
                Disable-PnpDevice -InstanceId $device.InstanceId -Confirm:$false
                Write-Log "      Disabled: $($device.FriendlyName) ($($device.InstanceId))"
            }
        }
    }

    if ($TailscaleOnly) {
        $port = Get-HttpsPort -Url $PublicPlayUrl
        foreach ($spec in (Get-FirewallRuleSpecs -HttpsPort $port)) {
            # Not $name: inside Invoke-Step that is its own -Name parameter.
            $ruleName = $spec.Name
            $protocol = $spec.Protocol
            $ports = $spec.Ports
            Invoke-Step -Name "Firewall: $ruleName" -Done {
                $null -ne (Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue)
            } -Plan "allow $protocol $($ports -join ', ') from $TailscaleRange only" -Do {
                [void](New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol $protocol `
                        -LocalPort $ports -RemoteAddress $TailscaleRange -Profile Any)
            }
        }
        # MoonlightWeb's installer allows its program from everywhere; with
        # that rule left as it is, the two above would limit nothing.
        Invoke-Step -Name 'Firewall: MoonlightWeb''s own rule limited to Tailscale' -Done {
            $rules = @(Get-NetFirewallRule -DisplayName $MoonlightWebTask -ErrorAction SilentlyContinue)
            if ($rules.Count -eq 0) { return $true }
            foreach ($rule in $rules) {
                $remote = @(($rule | Get-NetFirewallAddressFilter).RemoteAddress)
                if ($remote.Count -ne 1 -or $remote[0] -notlike '100.64.0.0/*') { return $false }
            }
            return $true
        } -Plan "set the remote address of the rule '$MoonlightWebTask' to $TailscaleRange" -Do {
            Get-NetFirewallRule -DisplayName $MoonlightWebTask | Set-NetFirewallRule -RemoteAddress $TailscaleRange
        }
    }

    if ($PublicStreams -and -not $TailscaleOnly) {
        # MoonlightWeb's installer lets its program in from everywhere, its
        # HTTPS page (port 443) included. Buyers come in through its public
        # address and the UDP ports below, so the rule goes off: the page is
        # then reached from this PC only (https://localhost).
        Invoke-Step -Name 'Firewall: MoonlightWeb''s page reachable from this PC only' -Done {
            foreach ($rule in @(Get-NetFirewallRule -DisplayName $MoonlightWebTask -ErrorAction SilentlyContinue)) {
                if ("$($rule.Enabled)" -eq 'True') { return $false }
            }
            return $true
        } -Plan "switch off the rule '$MoonlightWebTask' its installer made, which lets its program in from every address" -Do {
            Get-NetFirewallRule -DisplayName $MoonlightWebTask | Disable-NetFirewallRule
        }
    }

    if ($PublicStreams) {
        $spec = Get-PublicStreamRuleSpec
        $ruleName = $spec.Name
        $protocol = $spec.Protocol
        $ports = $spec.Ports
        Invoke-Step -Name "Firewall: $ruleName" -Done {
            $null -ne (Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue)
        } -Plan "allow $protocol $($ports -join ', ') from every address" -Do {
            [void](New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol $protocol `
                    -LocalPort $ports -Profile Any)
            Write-Log "      A router or a cloud firewall in front of this PC must let the same ports in: $protocol $($ports -join ', ')."
        }
    }
}

function Step-OldNames {
    # Tasks and firewall rules earlier versions made under the old name. The
    # ones of this version are made in the steps after this one.
    foreach ($taskName in $OldTasks) {
        Invoke-Step -Name "Old task '$taskName' removed" -Done {
            $null -eq (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue)
        } -Plan 'stop it and remove it' -Do {
            Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
            Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
        }
    }
    Invoke-Step -Name 'Old firewall rules removed' -Done {
        @(Get-NetFirewallRule -DisplayName $OldFirewallRules -ErrorAction SilentlyContinue).Count -eq 0
    } -Plan "remove the rules named '$OldFirewallRules'" -Do {
        Get-NetFirewallRule -DisplayName $OldFirewallRules | Remove-NetFirewallRule
    }
}

function Step-PlayAccount {
    Write-Phase 'The account buyers play in'
    if (-not [string]::IsNullOrWhiteSpace($AdminUser)) {
        Write-Log "      -AdminUser is no longer used: the PC is looked after from your own account. Nothing is done with '$AdminUser'."
    }
    if (-not $AutoLogon) {
        Add-Warning '-AutoLogon:$false is no longer supported: Windows logs playmeter-play in at start, or there is no desktop to stream.'
    }

    Invoke-Step -Name "Account '$PlayUser'" -Done { $null -ne (Get-LocalUser -Name $PlayUser -ErrorAction SilentlyContinue) } `
        -Plan 'create it: a local account without administrator rights, with a random password nobody is told' -Do {
        $secret = New-PlayPassword
        [void](New-LocalUser -Name $PlayUser -Password $secret -PasswordNeverExpires -UserMayNotChangePassword `
                -AccountNeverExpires -Description $PlayDescription)
        # Kept for the automatic logon below, which is the only place it goes.
        $script:AutoLogonSecret = $secret
    }
    $script:Stream = Get-PlayAccount
    $play = $script:Stream

    Invoke-Step -Name "$PlayUser is enabled, an ordinary user, no administrator and no Remote Desktop user" -Done {
        $user = Get-LocalUser -Name $PlayUser -ErrorAction SilentlyContinue
        if ($null -eq $user -or -not $user.Enabled) { return $false }
        $in = { param($group) @(Get-LocalGroupMember -SID $group -ErrorAction SilentlyContinue | ForEach-Object { $_.SID.Value }) -contains $user.SID.Value }
        return ((& $in $UsersSid) -and -not (& $in $AdministratorsSid) -and -not (& $in $RemoteDesktopUsersSid))
    } -Plan 'enable it, put it in Users (to log on at the console) and take it out of Administrators and Remote Desktop Users' -Do {
        $user = Get-LocalUser -Name $PlayUser
        if (-not $user.Enabled) { Enable-LocalUser -Name $PlayUser }
        $in = { param($group) @(Get-LocalGroupMember -SID $group -ErrorAction SilentlyContinue | ForEach-Object { $_.SID.Value }) -contains $user.SID.Value }
        # Get-LocalGroupMember can fail on a group that holds a deleted account's
        # SID; then the change is made anyway, and "already so" is no error.
        if (-not (& $in $UsersSid)) {
            try { Add-LocalGroupMember -SID $UsersSid -Member $PlayUser -ErrorAction Stop }
            catch [Microsoft.PowerShell.Commands.MemberExistsException] { }
        }
        foreach ($group in @($AdministratorsSid, $RemoteDesktopUsersSid)) {
            if (& $in $group) {
                try { Remove-LocalGroupMember -SID $group -Member $PlayUser -ErrorAction Stop }
                catch [Microsoft.PowerShell.Commands.MemberNotFoundException] { }
            }
        }
    }

    Invoke-Step -Name "Profile of $PlayUser" -Done { $play.Sid -ne '' -and (Get-ProfilePath -Sid $play.Sid) -ne '' } `
        -Plan 'make its profile now, as its first logon would, so that its settings can be written before it logs on' -Do {
        New-AccountProfile -Sid $play.Sid -User $PlayUser
        $play.Profile = Get-ProfilePath -Sid $play.Sid
    }

    # The automatic logon needs the password. One made above is at hand; for
    # an account made before and not logged in automatically yet, a new one
    # is made, since nobody knows the old one.
    if (-not $DryRun -and $null -eq $script:AutoLogonSecret -and -not (Test-AutoLogonSet -User $PlayUser)) {
        $secret = New-PlayPassword
        Set-LocalUser -Name $PlayUser -Password $secret
        $script:AutoLogonSecret = $secret
        Write-Log "      $PlayUser has a new random password, for its automatic logon."
    }

    # The account an earlier version streamed, which gets its desktop back.
    $recorded = ''
    if (Test-Path $StreamAccountFile) { $recorded = ([IO.File]::ReadAllText($StreamAccountFile)).Trim() }
    $script:Former = Get-FormerStreamAccount -RecordedSid $recorded -PlaySid $play.Sid
    if ($null -ne $script:Former) {
        $name = $script:Former
        try { $name = (New-Object Security.Principal.SecurityIdentifier($script:Former)).Translate([Security.Principal.NTAccount]).Value } catch { }
        Write-Log "      Buyers played in $name until now. From now on they play in $PlayUser, and $name gets its desktop back."
    }
}

function Remove-KioskSettings {
    # The Steam shell and the Steam-only policies out of an account's hive.
    # Whether anything was there to take out.
    param([Parameter(Mandatory = $true)][string]$HivePath)
    $winlogon = Join-Path $HivePath 'Software\Microsoft\Windows NT\CurrentVersion\Winlogon'
    $removed = $false
    if (Test-SteamShell -Winlogon $winlogon) { Remove-ItemProperty -Path $winlogon -Name 'Shell'; $removed = $true }
    foreach ($policy in (Get-KioskPolicyValues)) {
        $key = Join-Path $HivePath $policy.Path
        if (Test-RegValue -Path $key -Name $policy.Name -Value $policy.Value) { Remove-ItemProperty -Path $key -Name $policy.Name; $removed = $true }
    }
    return $removed
}

function Test-KioskSettingsLeft {
    param([Parameter(Mandatory = $true)][string]$HivePath)
    if (Test-SteamShell -Winlogon (Join-Path $HivePath 'Software\Microsoft\Windows NT\CurrentVersion\Winlogon')) { return $true }
    foreach ($policy in (Get-KioskPolicyValues)) {
        if (Test-RegValue -Path (Join-Path $HivePath $policy.Path) -Name $policy.Name -Value $policy.Value) { return $true }
    }
    return $false
}

function Step-Kiosk {
    Write-Phase 'Steam only'
    $stream = $script:Stream

    # The account buyers were streamed in before: its desktop and its tools
    # back, then playmeter-play recorded in its place.
    $formerDone = $true
    if ($null -ne $script:Former) {
        $former = $script:Former
        $hive = Mount-AccountHive -Sid $former
        try {
            Invoke-Step -Name "The earlier buyers' account ($former) has its desktop back" -Done {
                ($null -ne $hive) -and -not (Test-KioskSettingsLeft -HivePath $hive.Path)
            } -Plan 'remove the Steam shell and the Steam-only restrictions an earlier version set on it' -Do {
                if ($null -eq $hive) {
                    Add-Warning "The registry of $former could not be read, so its Steam-only settings are still there. Log it in once and run this again."
                    return
                }
                if (Remove-KioskSettings -HivePath $hive.Path) { $script:RebootNeeded = $true }
            }
            $formerDone = ($null -ne $hive) -and -not (Test-KioskSettingsLeft -HivePath $hive.Path)
        }
        finally { Dismount-AccountHive -Hive $hive }
    }
    # Recorded once the earlier account is done with, so that a run that
    # stops before still knows which one to give its desktop back.
    if (-not $DryRun -and $stream.Sid -ne '' -and $formerDone) {
        $recorded = if (Test-Path $StreamAccountFile) { ([IO.File]::ReadAllText($StreamAccountFile)).Trim() } else { '' }
        if ($recorded -ne $stream.Sid) { [IO.File]::WriteAllText($StreamAccountFile, $stream.Sid, (New-Object Text.ASCIIEncoding)) }
    }

    $hive = Mount-AccountHive -Sid $stream.Sid
    try {
        if ($null -ne $hive) { $script:Stream.Hive = $hive.Path }
        Step-KioskOf -Hive $hive
    }
    finally {
        Dismount-AccountHive -Hive $hive
        $script:Stream.Hive = if (Test-LoggedOn -Sid $stream.Sid) { "Registry::HKEY_USERS\$($stream.Sid)" } else { '' }
    }
}

function Step-KioskOf {
    # playmeter-play made a Steam machine, or given its desktop back.
    param([hashtable]$Hive)
    $stream = $script:Stream
    $policies = Get-KioskPolicyValues
    $command = Get-SteamShellCommand -ScriptPath $SteamShell

    if ($RestoreDesktop) {
        Invoke-Step -Name "Desktop of $($stream.User) restored" -Done {
            ($null -eq $Hive) -or -not (Test-KioskSettingsLeft -HivePath $Hive.Path)
        } -Plan 'remove the Steam shell and the Steam-only restrictions of that account (applies at its next logon)' -Do {
            if (Remove-KioskSettings -HivePath $Hive.Path) { $script:RebootNeeded = $true }
        }
        return
    }
    if (-not $script:Kiosk) { return }

    if ($null -eq $Hive) {
        if ($DryRun) {
            Write-Log "      would: give $($stream.User) Steam Big Picture in place of the desktop, and the Steam-only restrictions"
            return
        }
        Add-Warning "The registry of $($stream.User) could not be read, so its Steam-only settings were not set. Run this again."
        return
    }
    $winlogon = Join-Path $Hive.Path 'Software\Microsoft\Windows NT\CurrentVersion\Winlogon'

    $steamExe = Find-SteamExe
    if ($null -eq $steamExe) {
        # Only on a dry run: the Steam step would have installed it.
        Write-Log '      Steam is not installed yet; the Steam-only settings follow once it is.'
        return
    }
    $shellScript = Get-SteamShellScript -SteamExe $steamExe -PauseFile $SteamPause
    Invoke-Step -Name 'Folder for the Steam pause file' -Done {
        if (-not (Test-Path $SteamPauseDir)) { return $false }
        return (Get-Acl -Path $SteamPauseDir).AreAccessRulesProtected
    } -Plan "create ${SteamPauseDir}: SYSTEM and Administrators in full, everybody else only to read" -Do {
        [void](New-Item -ItemType Directory -Path $SteamPauseDir -Force)
        [void](Invoke-Tool -Exe 'icacls.exe' -Arguments @($SteamPauseDir, '/inheritance:r', '/grant:r',
                '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-32-545:(OI)(CI)RX'))
    }

    Invoke-Step -Name 'Steam shell script' -Done {
        (Test-Path $SteamShell) -and ([IO.File]::ReadAllText($SteamShell) -eq $shellScript)
    } -Plan "write $SteamShell (the account runs the new one from its next logon)" -Do {
        $changed = Test-Path $SteamShell
        [void](New-Item -ItemType Directory -Path $KioskDir -Force)
        [IO.File]::WriteAllText($SteamShell, $shellScript, (New-Object Text.ASCIIEncoding))
        # The script that runs now was read when the account logged on.
        if ($changed) { $script:RebootNeeded = $true }
    }

    Invoke-Step -Name "Steam Big Picture in place of the desktop for $($stream.User)" -Done {
        Test-RegValue -Path $winlogon -Name 'Shell' -Value $command
    } -Plan 'set that account''s shell to Steam Big Picture (applies at its next logon)' -Do {
        Set-RegValue -Path $winlogon -Name 'Shell' -Value $command -Type 'String'
        $script:RebootNeeded = $true
    }

    Invoke-Step -Name "Old folder $OldKioskDir removed" -Done { -not (Test-Path $OldKioskDir) } `
        -Plan 'remove the Steam shell kept there under the old name' -Do {
        Remove-Item -Path $OldKioskDir -Recurse -Force
    }

    Invoke-Step -Name "No Task Manager, Run dialog, command prompt, PowerShell or registry editor for $($stream.User)" -Done {
        foreach ($policy in $policies) {
            if (-not (Test-RegValue -Path (Join-Path $Hive.Path $policy.Path) -Name $policy.Name -Value $policy.Value)) { return $false }
        }
        return $true
    } -Plan 'set that account''s policies' -Do {
        foreach ($policy in $policies) {
            Set-RegValue -Path (Join-Path $Hive.Path $policy.Path) -Name $policy.Name -Value $policy.Value -Type $policy.Type
        }
        $script:RebootNeeded = $true
    }
}


function Step-Finish {
    Write-Phase 'Check, and the link of the seller page'
    if ($DryRun) {
        Write-Log '[end] would: run the agent''s check, print the link of the seller page and start the background task.'
        return
    }
    if (-not (Test-Path $AgentEnv)) {
        Add-Warning 'The agent has no settings yet, so it was not checked or started.'
        return
    }
    if ([string]::IsNullOrWhiteSpace($PublicPlayUrl) -and (Test-MoonlightWebAnswers) -and -not (Test-MoonlightWebPublic)) {
        Add-Warning "MoonlightWeb's ""Internet access"" is off, so buyers from outside this PC's network have no address to reach it at. Switch it on in MoonlightWeb's admin page on this PC ($MoonlightWebUrl), or run this again with -PublicPlayUrl."
    }
    if (Test-LoggedOn -Sid $script:Stream.Sid) {
        Write-Log '[end] The agent''s own check:'
        # As the background task has them, so that the check tries the display task too.
        $agentEnvironment = Get-AgentEnvironment -Stream $script:Stream -Kiosk $script:Kiosk `
            -DisplayTaskName $DisplayTask -DisplayExchange $DisplayDir -SteamPauseFile $SteamPause
        foreach ($name in $agentEnvironment.Keys) { [Environment]::SetEnvironmentVariable($name, $agentEnvironment[$name], 'Process') }
        $code = Invoke-Tool -Exe 'npm.cmd' -Arguments @('run', '--silent', 'start', 'check') -WorkDir $AgentDir -ShowOutput
        if ($code -ne 0) { Add-Warning 'The agent''s check reports a problem (see the lines marked FAILED above).' }
    }
    else {
        # MoonlightWeb and the display task run in that account's session, which starts with the restart.
        Write-Log "[end] The agent's own check is left for after the restart, once $PlayUser is logged in: run ""npm start check"" in $AgentDir then."
    }

    # Stopped while the link is made, so that the task and this command do not
    # both write the agent's state at once.
    $task = Get-ScheduledTask -TaskName $AgentTask -ErrorAction SilentlyContinue
    if ($null -ne $task -and $task.State -eq 'Running') { Stop-ScheduledTask -TaskName $AgentTask }

    Write-Host ''
    Write-Log '[end] The seller page:'
    # Shown, not logged: while the PC has no seller, the link makes whoever
    # opens it the seller.
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    Push-Location $AgentDir
    Remove-Item $OnboardQr -Force -ErrorAction SilentlyContinue
    $env:ONBOARD_QR = $OnboardQr
    try {
        & npm.cmd run --silent start onboard 2>&1 | ForEach-Object { Write-Host "      $_" }
        if ($LASTEXITCODE -ne 0) { Add-Warning 'The link of the seller page could not be made; run "npm start onboard" in the agent folder once the marketplace is reachable.' }
    }
    finally {
        Remove-Item 'Env:\ONBOARD_QR' -ErrorAction SilentlyContinue
        Pop-Location
        $ErrorActionPreference = $previous
    }
    Protect-File (Join-Path $AgentDir '.agent-state.json')
    # Run by hand, with nobody to show it to, the picture of the link goes again.
    if (-not $NonInteractive) { Remove-Item $OnboardQr -Force -ErrorAction SilentlyContinue }

    if ($null -ne $task) {
        Start-ScheduledTask -TaskName $AgentTask
        Write-Log "[end] The agent runs in the background (task '$AgentTask'). Its log: $AgentLog"
    }
}

# --- Main ----------------------------------------------------------------------------

function Invoke-Setup {
    if ($env:OS -ne 'Windows_NT') { throw 'This script sets up a Windows PC.' }
    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    $elevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if (-not $elevated -and -not $DryRun) {
        throw 'Run this in an elevated PowerShell (right-click PowerShell, "Run as administrator").'
    }
    if (-not $DryRun) { [void](New-Item -ItemType Directory -Path $DataDir -Force) }

    if ($DryRun) { Write-Log 'Dry run: nothing is changed.' }
    Write-Log "Setting up this PC as a seller. Project folder: $InstallDir"
    if (-not $elevated) { Write-Log 'Not elevated: some checks may not see everything.' }

    $script:Stream = Get-PlayAccount
    # Steam only stays on once set, until -RestoreDesktop, which wins.
    $shellHive = Mount-AccountHive -Sid $script:Stream.Sid
    try {
        $wasKiosk = ($null -ne $shellHive) -and (Test-SteamShell -Winlogon (Join-Path $shellHive.Path 'Software\Microsoft\Windows NT\CurrentVersion\Winlogon'))
    }
    finally { Dismount-AccountHive -Hive $shellHive }
    $script:Kiosk = (-not $RestoreDesktop) -and ($SteamOnly -or $wasKiosk)

    Step-Gpu
    Step-PlayAccount
    Step-Prerequisites
    Step-Audio
    Step-MoonlightWeb
    Step-Repository
    Step-AgentConfig
    Step-OldNames
    Step-Kiosk
    Step-DisplayTask
    Step-AgentService
    Step-WindowsSettings
    Step-Finish

    Write-Host ''
    if ($script:Warnings.Count -gt 0) {
        Write-Log 'Finished, with things to look at:'
        foreach ($warning in $script:Warnings) { Write-Log "  - $warning" }
    }
    else {
        Write-Log 'Finished.'
    }
    if ($script:Kiosk) {
        Write-Log "Steam only: buyers are streamed $PlayUser's display, which shows nothing but Steam."
    }
    Write-Log "To use this PC yourself: pause the machine under ""My machines"" on the marketplace, then switch user (Ctrl+Alt+Del, ""Switch user"") to your own account. Over Remote Desktop, sign in to your own account: buyers' stream goes on beside it."
    if ($script:RebootNeeded) {
        Write-Log "Restart Windows: it then logs $PlayUser in, and MoonlightWeb and the agent start by themselves."
    }
}

# Dot-sourcing the file (". .\setup-seller.ps1") only defines its functions.
if ($MyInvocation.InvocationName -ne '.') {
    try {
        Invoke-Setup
    }
    catch {
        Write-Log "STOPPED: $($_.Exception.Message)"
        exit 1
    }
    # 3010 is Windows' own code for "done, restart needed"; the installer reads it.
    if ($script:RebootNeeded) { exit 3010 }
    exit 0
}
