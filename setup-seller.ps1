<#
.SYNOPSIS
    Turns a Windows gaming PC into a seller on the Virtual Internet Cafe.

.DESCRIPTION
    Run once in an elevated PowerShell, logged in as the Windows account that
    buyers will play in. Every step first checks whether it is already done and
    skips it if so, so the script can be run again at any time.

      1. Node.js LTS and Git (through winget when they are missing)
      2. MoonlightWeb 0.5.0, the streaming server buyers reach from a browser
         (https://github.com/linckosz/moonlight-web, GPL-3.0, installed as
         released; the download is checked against its SHA-256)
      3. this project in C:\kodesal, built
      4. the agent's settings and its own new key (agent\.env.local); a file
         that exists is never changed, since it holds the agent's only key
      5. the agent as a background task that starts with Windows, runs as
         SYSTEM without a window and restarts when it fails; and a second
         task, run in the playing account's own session, through which the
         agent puts the display in the mode of each buyer's screen
      6. Windows settings the stream needs (see the notes on each below)
      7. a check of everything, and the link of the seller page

    The account it is first run in is remembered as the one buyers play in.
    Run later from another administrator account, it updates the project and
    the agent and applies the account's settings to that same account.

    Everything it does is written to C:\ProgramData\kodesal\setup.log. No
    secret is printed or logged: passwords are typed hidden, and the agent's
    key is generated on this PC and shown to nobody.

.PARAMETER BackendUrl
    Where the marketplace runs, as this PC reaches it: https://playmeter.io
    for the hosted one, or the address of your own (http://100.64.0.2:3000).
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
    For machines nobody sits at (cloud, headless): log the current account in
    automatically when Windows starts, so that there is a desktop to stream.
    Asks for the account's password, hidden. Windows keeps that password in
    the registry in clear text; use it only on a machine made for this.

.PARAMETER TailscaleOnly
    Let MoonlightWeb's page and ports be reached only from Tailscale addresses
    (100.64.0.0/10). Its owner's page is then out of reach from anywhere else.

.PARAMETER PublicStreams
    Open the UDP ports MoonlightWeb streams on to every address, and nothing
    else: never its page's port. A buyer who comes in through MoonlightWeb's
    public address is connected to this PC directly, with no relay in between;
    with these ports open that works from networks where it otherwise fails
    (most mobile networks). Goes with -TailscaleOnly, which keeps the rest
    shut. A router or a cloud firewall in front of this PC must let the same
    ports in: UDP 3478-3481, 5349-5352 and 48550-48573.

.PARAMETER SteamOnly
    Make the account buyers play in a Steam machine: Steam Big Picture takes
    the place of the desktop (no taskbar, no Start menu), Task Manager, the
    Run dialog, the command prompt, PowerShell and the registry editor are
    switched off for that account, and the agent signs every buyer out of
    Steam when their session ends. Buyers are streamed that account's display
    as on any machine; it shows nothing but Steam. Stays on in later runs until
    -RestoreDesktop. Use -AdminUser with it: the PC is then looked after from
    that other account.

.PARAMETER RestoreDesktop
    Undo -SteamOnly: the account gets its desktop back.

.PARAMETER AdminUser
    The name of a separate administrator account for looking after the PC. It
    is created when it does not exist; its password is asked for, hidden.

.PARAMETER NonInteractive
    Never ask: used by the installer. Passwords are then taken from the
    environment variables KODESAL_AUTOLOGON_PASSWORD and KODESAL_ADMIN_PASSWORD,
    and a step that would need somebody at the keyboard stops with a message.

.PARAMETER DryRun
    Change nothing: say for every step whether it is done, or what would be done.

.EXAMPLE
    .\setup-seller.ps1 -BackendUrl https://playmeter.io

.EXAMPLE
    .\setup-seller.ps1 -BackendUrl https://market.example.org -TailscaleOnly -PublicStreams

.EXAMPLE
    .\setup-seller.ps1 -BackendUrl http://100.64.0.2:3000 -PublicPlayUrl https://100.64.0.9 -TailscaleOnly

.EXAMPLE
    .\setup-seller.ps1 -BackendUrl http://100.64.0.2:3000 -PublicPlayUrl https://100.64.0.9 -DryRun
#>
[CmdletBinding()]
param(
    [string]$BackendUrl,
    [string]$PublicPlayUrl,
    [string]$InstallDir = 'C:\kodesal',
    [string]$RepoUrl = 'https://github.com/goktugkoksal/kodesal.git',
    [string]$Branch = 'main',
    [switch]$AutoLogon,
    [switch]$TailscaleOnly,
    [switch]$PublicStreams,
    [switch]$SteamOnly,
    [switch]$RestoreDesktop,
    [string]$AdminUser,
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

$DataDir = Join-Path $env:ProgramData 'kodesal'
$SetupLog = Join-Path $DataDir 'setup.log'
$AgentLog = Join-Path $DataDir 'agent.log'
$AgentRunner = Join-Path $DataDir 'run-agent.cmd'
$AgentTask = 'Kodesal Cafe Agent'
$AgentDir = Join-Path $InstallDir 'agent'
$OffChainDir = Join-Path $InstallDir 'off-chain'
$AgentEnv = Join-Path $AgentDir '.env.local'

$StreamAccountFile = Join-Path $DataDir 'streamed-account.txt'
# The display's mode follows each buyer's screen. The agent, as SYSTEM, cannot
# change it: this task runs the agent's display-mode.ps1 in the session of the
# account that plays. Requests and answers pass through a folder of their own,
# which that account can write, unlike the log folder.
$DisplayTask = 'Kodesal Display Mode'
$DisplayDir = Join-Path $env:ProgramData 'kodesal-display'
$DisplayScript = Join-Path $AgentDir 'display-mode.ps1'
# Readable by the account that plays, which the log folder is not.
$KioskDir = Join-Path $env:ProgramFiles 'Kodesal'
$SteamShell = Join-Path $KioskDir 'steam-shell.vbs'
# While the agent signs a buyer out of Steam it keeps a file here, and the
# shell script keeps Steam closed for as long. The account that plays can
# read the folder and not write it.
$SteamPauseDir = Join-Path $env:ProgramData 'kodesal-steam'
$SteamPause = Join-Path $SteamPauseDir 'pause'
$AdministratorsSid = 'S-1-5-32-544'

$TailscaleRange = '100.64.0.0/10'
$PolicyKey = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
$WinlogonKey = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'

$script:StepNumber = 0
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
        "' Virtual Internet Cafe: Steam Big Picture as this account's shell.",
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
        @{ Name = 'Kodesal MoonlightWeb HTTPS (Tailscale)'; Protocol = 'TCP'; Ports = @("$HttpsPort") },
        @{ Name = 'Kodesal MoonlightWeb streams (Tailscale)'; Protocol = 'UDP'; Ports = @('48550-48573', '3478-3481') }
    )
}

function Get-PublicStreamRuleSpec {
    # What a buyer who comes in through MoonlightWeb's public address needs of
    # this PC: the UDP ports MoonlightWeb 0.5.0 takes for the entry link and
    # the stream (the first free of 3478-3481 and 5349-5352, and the head of
    # 48550-48573). Never its HTTPS port: such a buyer is served the page
    # through that link, and the owner's page stays on this PC.
    return @{ Name = 'Kodesal MoonlightWeb streams (public)'; Protocol = 'UDP'; Ports = @('3478-3481', '5349-5352', '48550-48573') }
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

function Install-WithWinget {
    param([string]$Id, [string]$Name, [string]$Command, [string]$Link)
    if (Test-Command 'winget') {
        $code = Invoke-Tool -Exe 'winget' -Arguments @(
            'install', '--id', $Id, '--exact', '--source', 'winget', '--silent',
            '--accept-package-agreements', '--accept-source-agreements'
        )
        Update-PathFromRegistry
        if ($code -ne 0 -and -not (Test-Command $Command)) {
            Write-Log "winget could not install $Name (exit code $code)."
        }
    }
    while (-not (Test-Command $Command)) {
        Wait-ForUser "$Name is needed and could not be installed automatically. Install it from $Link (default options)."
        Update-PathFromRegistry
    }
}

# --- The steps -----------------------------------------------------------------------

function Step-Prerequisites {
    Invoke-Step -Name 'Node.js LTS' -Done { Test-Command 'node' } `
        -Plan 'install Node.js LTS with winget (or ask for it to be installed by hand)' -Do {
        Install-WithWinget -Id 'OpenJS.NodeJS.LTS' -Name 'Node.js LTS' -Command 'node' -Link 'https://nodejs.org/en/download'
    }
    Invoke-Step -Name 'Git' -Done { Test-Command 'git' } `
        -Plan 'install Git with winget (or ask for it to be installed by hand)' -Do {
        Install-WithWinget -Id 'Git.Git' -Name 'Git' -Command 'git' -Link 'https://git-scm.com/download/win'
    }
}

function Step-MoonlightWeb {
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
        $target = Join-Path $env:TEMP $installer.File
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -Uri "$MoonlightWebBase/$($installer.File)" -OutFile $target -UseBasicParsing
        $hash = (Get-FileHash -Path $target -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($hash -ne $installer.Sha256) {
            Remove-Item $target -Force
            throw "The downloaded MoonlightWeb installer is not the released one (SHA-256 $hash). It was deleted and nothing was installed."
        }
        Write-Log "      SHA-256 matches the release: $hash"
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
                -Settings $settings -Description 'Virtual Internet Cafe: serves and settles rental sessions.' -Force)
    }
}

function Step-DisplayTask {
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
                -Settings $settings -Description 'Virtual Internet Cafe: puts the display in the mode of a buyer''s screen.' -Force)
    }
}

function Step-WindowsSettings {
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
        Invoke-Step -Name "Automatic logon of $($stream.User) at start-up" -Done {
            $current = Get-ItemProperty -Path $WinlogonKey
            $password = $current.PSObject.Properties['DefaultPassword']
            return ((Test-RegValue -Path $WinlogonKey -Name 'AutoAdminLogon' -Value '1') -and
                (Test-RegValue -Path $WinlogonKey -Name 'DefaultUserName' -Value $stream.User) -and
                $null -ne $password -and "$($password.Value)" -ne '')
        } -Plan 'take the account''s password (hidden) and set Windows to log it in at start-up' -Do {
            $current = Get-ItemProperty -Path $WinlogonKey
            $before = $current.PSObject.Properties['DefaultUserName']
            if ($null -ne $before -and "$($before.Value)" -ne '' -and "$($before.Value)" -ne $stream.User) {
                Write-Log "      Automatic logon was set for '$($before.Value)'; it is replaced by '$($stream.User)'."
            }
            $secret = ConvertTo-PlainText (Read-Secret -Prompt "Password of $($stream.User), for the automatic logon" -EnvName 'KODESAL_AUTOLOGON_PASSWORD')
            if ([string]::IsNullOrEmpty($secret)) { throw 'No password was given. Automatic logon was not changed.' }
            $valid = $null
            try {
                Add-Type -AssemblyName System.DirectoryServices.AccountManagement
                $context = New-Object System.DirectoryServices.AccountManagement.PrincipalContext([System.DirectoryServices.AccountManagement.ContextType]::Machine)
                $valid = $context.ValidateCredentials($stream.User, $secret)
            }
            catch { $valid = $null }
            if ($valid -eq $false) { throw "That is not the password of $($stream.User). Automatic logon was not changed." }
            if ($null -eq $valid) { Add-Warning 'The password could not be checked on this machine; make sure it is right, or the PC will stop at the logon screen.' }
            $values = Get-AutoLogonValues -Account $stream.User -Domain $stream.Domain -Secret $secret
            foreach ($key in $values.Keys) {
                Set-ItemProperty -Path $WinlogonKey -Name $key -Value $values[$key] -Type String
            }
            # A count would switch automatic logon off again after that many starts.
            Remove-ItemProperty -Path $WinlogonKey -Name 'AutoLogonCount' -ErrorAction SilentlyContinue
            $secret = $null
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

function Step-AdminUser {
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
            $secure = Read-Secret -Prompt "A password for the new administrator account $AdminUser" -EnvName 'KODESAL_ADMIN_PASSWORD'
            if ($secure.Length -lt 8) { throw 'The administrator password must have at least 8 characters. No account was made.' }
            [void](New-LocalUser -Name $AdminUser -Password $secure -PasswordNeverExpires `
                    -Description 'Virtual Internet Cafe: looks after this PC. Buyers never use it.')
            Write-Log "      Created the account $AdminUser."
        }
        elseif (-not $user.Enabled) { Enable-LocalUser -Name $AdminUser }
        $members = @(Get-LocalGroupMember -SID $AdministratorsSid | ForEach-Object { $_.SID.Value })
        $user = Get-LocalUser -Name $AdminUser
        if (-not ($members -contains $user.SID.Value)) { Add-LocalGroupMember -SID $AdministratorsSid -Member $AdminUser }
    }
}

function Step-Kiosk {
    $stream = $script:Stream
    $winlogon = Join-Path $stream.Hive 'Software\Microsoft\Windows NT\CurrentVersion\Winlogon'
    $command = Get-SteamShellCommand -ScriptPath $SteamShell
    $policies = Get-KioskPolicyValues

    if ($RestoreDesktop) {
        Invoke-Step -Name "Desktop of $($stream.User) restored" -Done {
            if (-not (Test-Path $stream.Hive)) { return $true }
            if (Test-RegValue -Path $winlogon -Name 'Shell' -Value $command) { return $false }
            foreach ($policy in $policies) {
                if (Test-RegValue -Path (Join-Path $stream.Hive $policy.Path) -Name $policy.Name -Value $policy.Value) { return $false }
            }
            return $true
        } -Plan 'remove the Steam shell and the Steam-only restrictions of that account (applies at its next logon)' -Do {
            if (Test-RegValue -Path $winlogon -Name 'Shell' -Value $command) { Remove-ItemProperty -Path $winlogon -Name 'Shell' }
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
    if ([string]::IsNullOrWhiteSpace($AdminUser) -and $SteamOnly) {
        Add-Warning 'Steam only leaves that account without a desktop. Give -AdminUser to have another account for looking after this PC.'
    }

    Invoke-Step -Name 'Steam' -Done { $null -ne (Find-SteamExe) } `
        -Plan 'install Steam with winget (or ask for it to be installed by hand)' -Do {
        if (Test-Command 'winget') {
            [void](Invoke-Tool -Exe 'winget' -Arguments @(
                    'install', '--id', 'Valve.Steam', '--exact', '--source', 'winget', '--silent',
                    '--accept-package-agreements', '--accept-source-agreements'))
        }
        while ($null -eq (Find-SteamExe)) {
            Wait-ForUser 'Steam is needed and could not be installed automatically. Install it from https://store.steampowered.com/about/'
        }
    }
    $steamExe = Find-SteamExe
    if ($null -eq $steamExe) {
        # Only on a dry run: the step above would have installed it.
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
    try {
        & npm.cmd run --silent start onboard 2>&1 | ForEach-Object { Write-Host "      $_" }
        if ($LASTEXITCODE -ne 0) { Add-Warning 'The link of the seller page could not be made; run "npm start onboard" in the agent folder once the marketplace is reachable.' }
    }
    finally {
        Pop-Location
        $ErrorActionPreference = $previous
    }
    Protect-File (Join-Path $AgentDir '.agent-state.json')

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
    if ($SteamOnly -and $RestoreDesktop) { throw 'Give -SteamOnly or -RestoreDesktop, not both.' }
    # Steam only stays on once set, until -RestoreDesktop.
    $shellKey = Join-Path $script:Stream.Hive 'Software\Microsoft\Windows NT\CurrentVersion\Winlogon'
    $script:Kiosk = (-not $RestoreDesktop) -and
        ($SteamOnly -or (Test-RegValue -Path $shellKey -Name 'Shell' -Value (Get-SteamShellCommand -ScriptPath $SteamShell)))

    Step-Prerequisites
    Step-MoonlightWeb
    Step-Repository
    Step-AgentConfig
    Step-AdminUser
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
