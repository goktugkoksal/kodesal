<#
.SYNOPSIS
    Turns a Windows gaming PC into a seller on PlayMeter.

.DESCRIPTION
    Run once in an elevated PowerShell, logged in as the Windows account that
    buyers will play in. Every step first checks whether it is already done and
    skips it if so, so the script can be run again at any time.

      1. a check that the NVIDIA graphics driver is installed (it stops here
         when it is not, with where to get it)
      2. the maintenance account (see -AdminUser)
      3. Node.js 22 LTS, Git for Windows, Steam, ViGEmBus (the virtual
         gamepad driver) and MoonlightWeb 0.5.0, the streaming server buyers
         reach from a browser (https://github.com/linckosz/moonlight-web,
         GPL-3.0). Each is downloaded from its publisher, checked against
         the publisher's SHA-256 (Node.js: its SHASUMS256.txt; the others:
         hashes pinned below) and installed silently. Nothing needs winget,
         which Windows Server does not have.
      4. this project in C:\kodesal, built
      5. the agent's settings and its own new key (agent\.env.local); a file
         that exists is never changed, since it holds the agent's only key
      6. the account buyers play in made a Steam machine (see -SteamOnly)
      7. the agent as a background task that starts with Windows, runs as
         SYSTEM without a window and restarts when it fails; and a second
         task, run in the playing account's own session, through which the
         agent puts the display in the mode of each buyer's screen
      8. Windows settings the stream needs (see the notes on each below)
      9. a check of everything, and the link of the seller page

    Without options it sets a PC up the way the installer does: marketplace
    https://playmeter.io, Steam only, automatic logon, public streams, and
    MoonlightWeb's own page reachable from this PC only. Each of those can be
    turned off for advanced use, e.g. -SteamOnly:$false.

    The account it is first run in is remembered as the one buyers play in.
    Run later from another administrator account, it updates the project and
    the agent and applies the account's settings to that same account.

    Everything it does is written to C:\ProgramData\kodesal\setup.log. No
    secret is printed or logged: passwords are typed hidden (or come from the
    installer's own page), and the agent's key is generated on this PC and
    shown to nobody. The passwords it needs are asked for at the start, before
    anything is downloaded.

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
    On unless -AutoLogon:$false. For machines nobody sits at (cloud,
    headless): log the account buyers play in in automatically when Windows
    starts, so that there is a desktop to stream.
    Asks for the account's password, hidden. Windows keeps that password in
    the registry in clear text; use it only on a machine made for this.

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
    -RestoreDesktop. The PC is then looked after from the -AdminUser account.

.PARAMETER RestoreDesktop
    Undo -SteamOnly: the account gets its desktop back.

.PARAMETER AdminUser
    The name of a separate administrator account for looking after the PC,
    playmeter-ops unless given. It is created when it does not exist; its
    password is asked for, hidden. -AdminUser '' makes none.

.PARAMETER SkipGpuCheck
    Go on without a working NVIDIA driver, e.g. on a PC with another maker's
    graphics card.

.PARAMETER NonInteractive
    Never ask: used by the installer. Passwords are then taken from the
    environment variables KODESAL_AUTOLOGON_PASSWORD and KODESAL_ADMIN_PASSWORD,
    and a step that would need somebody at the keyboard stops with a message.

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
    [string]$AdminUser = 'playmeter-ops',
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
$AdministratorsSid = 'S-1-5-32-544'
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
$PhaseCount = 14
$script:AutoLogonSecret = $null
$script:AdminSecret = $null
$script:RebootNeeded = $false
$script:Stream = $null
$script:Kiosk = $false
$script:Warnings = New-Object System.Collections.Generic.List[string]

# --- Pure helpers ---------------------------------------------------------------

function Get-UacPolicyValues {
    # Admin Approval Mode for the built-in Administrator: its programs run
    # without administrator rights until one asks to elevate, and elevating
    # asks for the password (ConsentPromptBehaviorAdmin 1).
    return [ordered]@{
        EnableLUA                  = 1
        FilterAdministratorToken   = 1
        ConsentPromptBehaviorAdmin = 1
    }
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
    $quoted = $SteamExe.Replace('"', '')
    $pause = $PauseFile.Replace('"', '')
    $lines = @(
        "' PlayMeter: Steam Big Picture as this account's shell.",
        'Set shell = CreateObject("WScript.Shell")',
        'Set files = CreateObject("Scripting.FileSystemObject")',
        "steam = `"`"`"$quoted`"`"`"",
        "pause = `"$pause`"",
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

function Test-BuiltInAdministratorSid {
    param([Parameter(Mandatory = $true)][string]$Sid)
    # The built-in Administrator of any machine or domain has the relative id 500.
    return ($Sid -match '^S-1-5-21-\d+-\d+-\d+-500$')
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

function Read-Secret {
    # A password, never shown: from the named environment variable when the
    # installer put it there (it is removed from the environment at once),
    # else typed hidden. Returns a SecureString.
    param(
        [Parameter(Mandatory = $true)][string]$Prompt,
        [Parameter(Mandatory = $true)][string]$EnvName
    )
    $given = [Environment]::GetEnvironmentVariable($EnvName, 'Process')
    if (-not [string]::IsNullOrEmpty($given)) {
        [Environment]::SetEnvironmentVariable($EnvName, $null, 'Process')
        $secure = New-Object Security.SecureString
        foreach ($char in $given.ToCharArray()) { $secure.AppendChar($char) }
        $given = $null
        return $secure
    }
    if ($NonInteractive) { throw "$Prompt was not given." }
    return (Read-Host -Prompt "  $Prompt (hidden)" -AsSecureString)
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

function Get-StreamAccount {
    # The Windows account buyers play in: the one this script was first run
    # in, written down so that later runs from another account still mean it.
    $current = [Security.Principal.WindowsIdentity]::GetCurrent()
    $sid = $current.User.Value
    if (Test-Path $StreamAccountFile) {
        $recorded = ([IO.File]::ReadAllText($StreamAccountFile)).Trim()
        if ($recorded -match '^S-1-5-21(-\d+){4}$') { $sid = $recorded }
    }
    $account = (New-Object Security.Principal.SecurityIdentifier($sid)).Translate([Security.Principal.NTAccount]).Value
    $parts = $account.Split('\')
    $profilePath = ''
    $profileKey = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$sid"
    if (Test-Path $profileKey) { $profilePath = [Environment]::ExpandEnvironmentVariables((Get-ItemProperty $profileKey).ProfileImagePath) }
    return @{
        Sid       = $sid
        Account   = $account
        Domain    = $parts[0]
        User      = $parts[$parts.Length - 1]
        Profile   = $profilePath
        Hive      = "Registry::HKEY_USERS\$sid"
        IsCurrent = ($sid -eq $current.User.Value)
    }
}

function Find-SteamExe {
    $candidates = @()
    $steamKey = Join-Path $script:Stream.Hive 'Software\Valve\Steam'
    if (Test-Path $steamKey) {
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

function Request-Secrets {
    # Every password this run needs, asked for before anything is downloaded,
    # so that a wrong one stops the setup at once and not after half an hour.
    # Nothing is asked for what is set up already.
    if ($DryRun) { return }
    $stream = $script:Stream
    if ($AutoLogon -and -not (Test-AutoLogonSet -User $stream.User)) {
        $secure = Read-Secret -Prompt "Password of $($stream.User), for the automatic logon" -EnvName 'KODESAL_AUTOLOGON_PASSWORD'
        $secret = ConvertTo-PlainText $secure
        if ([string]::IsNullOrEmpty($secret)) { throw "No password was given for the automatic logon of $($stream.User)." }
        $valid = $null
        try {
            Add-Type -AssemblyName System.DirectoryServices.AccountManagement
            $context = New-Object System.DirectoryServices.AccountManagement.PrincipalContext([System.DirectoryServices.AccountManagement.ContextType]::Machine)
            $valid = $context.ValidateCredentials($stream.User, $secret)
        }
        catch { $valid = $null }
        $secret = $null
        if ($valid -eq $false) { throw "That is not the password of $($stream.User). Nothing was changed; run the setup again with the right one." }
        if ($null -eq $valid) { Add-Warning 'The password could not be checked on this machine; make sure it is right, or the PC will stop at the logon screen.' }
        $script:AutoLogonSecret = $secure
    }
    if (-not [string]::IsNullOrWhiteSpace($AdminUser) -and $null -eq (Get-LocalUser -Name $AdminUser -ErrorAction SilentlyContinue)) {
        $secure = Read-Secret -Prompt "A password for the new maintenance account $AdminUser" -EnvName 'KODESAL_ADMIN_PASSWORD'
        if ($secure.Length -lt 8) { throw "The password of the maintenance account $AdminUser must have at least 8 characters. Nothing was changed." }
        $script:AdminSecret = $secure
    }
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

function Step-MoonlightWeb {
    Write-Phase "MoonlightWeb $MoonlightWebVersion"
    Invoke-Step -Name "MoonlightWeb $MoonlightWebVersion" -Done { Test-Path $MoonlightWebExe } `
        -Plan 'download the pinned installer, verify its SHA-256 and install it silently' -Do {
        if (-not $script:Stream.IsCurrent) {
            throw "MoonlightWeb streams the account it is installed from. Log in as $($script:Stream.Account) and run this there once."
        }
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

    Invoke-Step -Name 'MoonlightWeb is running' -Done { (Test-MoonlightWebAnswers) -or (-not $script:Stream.IsCurrent) } `
        -Plan 'start it through its own logon task and wait for it to answer on https://localhost' -Do {
        # Through its task, so that it runs as the logged-in user without
        # administrator rights, the way it starts at every logon.
        [void](Invoke-Tool -Exe 'schtasks.exe' -Arguments @('/Run', '/TN', $MoonlightWebTask))
        $deadline = (Get-Date).AddSeconds(90)
        while (-not (Test-MoonlightWebAnswers) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 3 }
        if (-not (Test-MoonlightWebAnswers)) {
            Add-Warning "MoonlightWeb does not answer on $MoonlightWebUrl yet. Start it from the Start menu; if its page shows another port, set MOONLIGHTWEB_URL in $AgentEnv."
        }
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
    Write-Log "      Buyers play in this Windows account: $($stream.Account) (MoonlightWeb streams the account it was set up in)."

    # MoonlightWeb holds a buyer's keyboard and mouse back while a window with
    # administrator rights has the focus. The built-in Administrator runs
    # everything that way, the desktop included, unless Admin Approval Mode
    # is on for it.
    if (Test-BuiltInAdministratorSid -Sid $stream.Sid) {
        $wanted = Get-UacPolicyValues
        Invoke-Step -Name 'Built-in Administrator runs without administrator rights until asked' -Done {
            foreach ($key in $wanted.Keys) {
                if (-not (Test-RegValue -Path $PolicyKey -Name $key -Value $wanted[$key])) { return $false }
            }
            return $true
        } -Plan 'set EnableLUA=1, FilterAdministratorToken=1, ConsentPromptBehaviorAdmin=1 (a reboot applies it)' -Do {
            foreach ($key in $wanted.Keys) {
                Set-ItemProperty -Path $PolicyKey -Name $key -Value $wanted[$key] -Type DWord
            }
            $script:RebootNeeded = $true
        }
    }
    else {
        Write-Log '      That is not the built-in Administrator account; its User Account Control settings are left alone.'
    }

    if ($AutoLogon) {
        Invoke-Step -Name "Automatic logon of $($stream.User) at start-up" -Done { Test-AutoLogonSet -User $stream.User } `
            -Plan 'set Windows to log that account in at start-up, with the password given at the start' -Do {
            $current = Get-ItemProperty -Path $WinlogonKey
            $before = $current.PSObject.Properties['DefaultUserName']
            if ($null -ne $before -and "$($before.Value)" -ne '' -and "$($before.Value)" -ne $stream.User) {
                Write-Log "      Automatic logon was set for '$($before.Value)'; it is replaced by '$($stream.User)'."
            }
            if ($null -eq $script:AutoLogonSecret) { throw 'No password was given for the automatic logon. Automatic logon was not changed.' }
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

function Step-AdminUser {
    Write-Phase 'Maintenance account'
    if ([string]::IsNullOrWhiteSpace($AdminUser)) { return }
    if ($AdminUser -eq $script:Stream.User) {
        throw "-AdminUser must be another account than the one buyers play in ($($script:Stream.User))."
    }
    Invoke-Step -Name "Separate administrator account '$AdminUser'" -Done {
        $user = Get-LocalUser -Name $AdminUser -ErrorAction SilentlyContinue
        if ($null -eq $user -or -not $user.Enabled) { return $false }
        $members = @(Get-LocalGroupMember -SID $AdministratorsSid | ForEach-Object { $_.SID.Value })
        return ($members -contains $user.SID.Value)
    } -Plan 'create it if it is missing (its password is taken hidden) and make it an administrator' -Do {
        $user = Get-LocalUser -Name $AdminUser -ErrorAction SilentlyContinue
        if ($null -eq $user) {
            if ($null -eq $script:AdminSecret) { throw "No password was given for the new maintenance account $AdminUser." }
            try {
                [void](New-LocalUser -Name $AdminUser -Password $script:AdminSecret -PasswordNeverExpires `
                        -Description 'PlayMeter maintenance. Buyers never use it.')
            }
            catch {
                # Only a password-policy refusal is the seller's to fix; anything else is ours.
                if ($_.Exception -is [Microsoft.PowerShell.Commands.InvalidPasswordException]) {
                    throw "Windows did not accept that password for $AdminUser ($($_.Exception.Message)) Choose a longer one with upper- and lower-case letters, digits and a symbol, and run the setup again."
                }
                throw "Could not create the maintenance account $AdminUser ($($_.Exception.Message))."
            }
            $script:AdminSecret = $null
            Write-Log "      Created the account $AdminUser."
        }
        elseif (-not $user.Enabled) { Enable-LocalUser -Name $AdminUser }
        $members = @(Get-LocalGroupMember -SID $AdministratorsSid | ForEach-Object { $_.SID.Value })
        $user = Get-LocalUser -Name $AdminUser
        if (-not ($members -contains $user.SID.Value)) { Add-LocalGroupMember -SID $AdministratorsSid -Member $AdminUser }
    }
}

function Step-Kiosk {
    Write-Phase 'Steam only'
    $stream = $script:Stream
    $winlogon = Join-Path $stream.Hive 'Software\Microsoft\Windows NT\CurrentVersion\Winlogon'
    $command = Get-SteamShellCommand -ScriptPath $SteamShell
    $policies = Get-KioskPolicyValues

    if ($RestoreDesktop) {
        Invoke-Step -Name "Desktop of $($stream.User) restored" -Done {
            if (-not (Test-Path $stream.Hive)) { return $true }
            if (Test-SteamShell -Winlogon $winlogon) { return $false }
            foreach ($policy in $policies) {
                if (Test-RegValue -Path (Join-Path $stream.Hive $policy.Path) -Name $policy.Name -Value $policy.Value) { return $false }
            }
            return $true
        } -Plan 'remove the Steam shell and the Steam-only restrictions of that account (applies at its next logon)' -Do {
            if (Test-SteamShell -Winlogon $winlogon) { Remove-ItemProperty -Path $winlogon -Name 'Shell' }
            foreach ($policy in $policies) {
                $key = Join-Path $stream.Hive $policy.Path
                if (Test-RegValue -Path $key -Name $policy.Name -Value $policy.Value) { Remove-ItemProperty -Path $key -Name $policy.Name }
            }
            $script:RebootNeeded = $true
        }
        return
    }
    if (-not $script:Kiosk) { return }

    if (-not (Test-Path $stream.Hive)) {
        Add-Warning "The account $($stream.Account) is not logged in, so its Steam-only settings could not be read or set. Log it in and run this again."
        return
    }
    if ([string]::IsNullOrWhiteSpace($AdminUser)) {
        Add-Warning 'Steam only leaves that account without a desktop. Give -AdminUser to have another account for looking after this PC.'
    }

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
            if (-not (Test-RegValue -Path (Join-Path $stream.Hive $policy.Path) -Name $policy.Name -Value $policy.Value)) { return $false }
        }
        return $true
    } -Plan 'set that account''s policies' -Do {
        foreach ($policy in $policies) {
            Set-RegValue -Path (Join-Path $stream.Hive $policy.Path) -Name $policy.Name -Value $policy.Value -Type $policy.Type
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
    Write-Log '[end] The agent''s own check:'
    # As the background task has them, so that the check tries the display task too.
    $agentEnvironment = Get-AgentEnvironment -Stream $script:Stream -Kiosk $script:Kiosk `
        -DisplayTaskName $DisplayTask -DisplayExchange $DisplayDir -SteamPauseFile $SteamPause
    foreach ($name in $agentEnvironment.Keys) { [Environment]::SetEnvironmentVariable($name, $agentEnvironment[$name], 'Process') }
    $code = Invoke-Tool -Exe 'npm.cmd' -Arguments @('run', '--silent', 'start', 'check') -WorkDir $AgentDir -ShowOutput
    if ($code -ne 0) { Add-Warning 'The agent''s check reports a problem (see the lines marked FAILED above).' }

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

    $script:Stream = Get-StreamAccount
    if (-not $DryRun -and -not (Test-Path $StreamAccountFile)) {
        [IO.File]::WriteAllText($StreamAccountFile, $script:Stream.Sid, (New-Object Text.ASCIIEncoding))
    }
    if (-not $script:Stream.IsCurrent) {
        Write-Log "This is not the account buyers play in ($($script:Stream.Account)); that account's settings are applied to it from here."
    }
    # Steam only stays on once set, until -RestoreDesktop, which wins.
    $shellKey = Join-Path $script:Stream.Hive 'Software\Microsoft\Windows NT\CurrentVersion\Winlogon'
    $script:Kiosk = (-not $RestoreDesktop) -and ($SteamOnly -or (Test-SteamShell -Winlogon $shellKey))

    Request-Secrets
    Step-Gpu
    Step-AdminUser
    Step-Prerequisites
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
        Write-Log 'Steam only: buyers are streamed the display on the graphics card, which shows nothing but Steam. MOONLIGHTWEB_APP is not needed for that in agent\.env.local.'
    }
    if ($script:RebootNeeded) {
        Write-Log 'Restart Windows for the account settings to apply. The agent and MoonlightWeb start again by themselves.'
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
