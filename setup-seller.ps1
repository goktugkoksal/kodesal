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
         SYSTEM without a window and restarts when it fails
      6. Windows settings the stream needs (see the notes on each below)
      7. a check of everything, and the link of the seller page

    Everything it does is written to C:\ProgramData\kodesal\setup.log. No
    secret is printed or logged: the provider key and the auto-logon password
    are typed hidden, and the agent's key is generated on this PC and shown to
    nobody.

.PARAMETER BackendUrl
    Where the marketplace runs, as this PC reaches it, e.g. http://100.64.0.2:3000

.PARAMETER PublicPlayUrl
    The address buyers reach MoonlightWeb on this PC at, e.g. https://100.64.0.9

.PARAMETER AutoLogon
    For machines nobody sits at (cloud, headless): log the current account in
    automatically when Windows starts, so that there is a desktop to stream.
    Asks for the account's password, hidden. Windows keeps that password in
    the registry in clear text; use it only on a machine made for this.

.PARAMETER TailscaleOnly
    Let MoonlightWeb be reached only from Tailscale addresses (100.64.0.0/10).

.PARAMETER DryRun
    Change nothing: say for every step whether it is done, or what would be done.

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

$TailscaleRange = '100.64.0.0/10'
$PolicyKey = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
$WinlogonKey = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'

$script:StepNumber = 0
$script:RebootNeeded = $false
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
        [Parameter(Mandatory = $true)][string]$UserName,
        [Parameter(Mandatory = $true)][string]$Domain,
        [Parameter(Mandatory = $true)][string]$Password
    )
    # The values Winlogon reads to log an account in at start. All strings.
    return [ordered]@{
        AutoAdminLogon    = '1'
        DefaultUserName   = $UserName
        DefaultDomainName = $Domain
        DefaultPassword   = $Password
    }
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

function Get-AgentRunnerContent {
    param(
        [Parameter(Mandatory = $true)][string]$NodeExe,
        [Parameter(Mandatory = $true)][string]$AgentDirectory,
        [Parameter(Mandatory = $true)][string]$LogFile
    )
    # What the background task runs: the agent, with everything it prints
    # appended to the log. A log over 10 MB is set aside once, as agent.log.1.
    $lines = @(
        '@echo off',
        "cd /d `"$AgentDirectory`"",
        "for %%F in (`"$LogFile`") do if %%~zF GTR 10485760 move /y `"$LogFile`" `"$LogFile.1`" >nul",
        "`"$NodeExe`" `"node_modules\tsx\dist\cli.mjs`" src\main.ts >> `"$LogFile`" 2>&1"
    )
    return ($lines -join "`r`n") + "`r`n"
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

function Read-Hidden {
    param([string]$Prompt)
    $secure = Read-Host -Prompt $Prompt -AsSecureString
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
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
        Write-Host ''
        Write-Host "  $Name is needed and could not be installed automatically."
        Write-Host "  Install it from $Link (default options), then come back here."
        [void](Read-Host '  Press Enter when it is installed')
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
        # Inno Setup's unattended mode. It leaves MoonlightWeb's "Internet
        # access" off: buyers reach this PC at the address given to this script.
        $process = Start-Process -FilePath $target -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART' -Wait -PassThru
        if ($process.ExitCode -ne 0 -or -not (Test-Path $MoonlightWebExe)) {
            Write-Log "      The silent install did not finish (exit code $($process.ExitCode)). Opening the installer."
            Start-Process -FilePath $target
            [void](Read-Host '  Go through the MoonlightWeb installer, then press Enter here')
        }
        if (-not (Test-Path $MoonlightWebExe)) { throw "MoonlightWeb is not installed at $MoonlightWebExe." }
    }

    Invoke-Step -Name 'MoonlightWeb is running' -Done { Test-MoonlightWebAnswers } `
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

    $script:Updated = $false
    Invoke-Step -Name 'Project is up to date' -Done {
        if (-not (Test-Path (Join-Path $InstallDir '.git'))) { return $false }
        [void](Invoke-Tool -Exe 'git' -Arguments @('-C', $InstallDir, 'fetch', '--quiet', 'origin', $Branch))
        $local = (& git -C $InstallDir rev-parse HEAD)
        $remote = (& git -C $InstallDir rev-parse "origin/$Branch")
        return ($local -eq $remote)
    } -Plan "pull the latest $Branch" -Do {
        $code = Invoke-Tool -Exe 'git' -Arguments @('-C', $InstallDir, 'pull', '--ff-only', 'origin', $Branch)
        if ($code -ne 0) {
            Add-Warning "git pull did not go through (local changes in $InstallDir?). Continuing with the code that is there."
        }
        else { $script:Updated = $true }
    }

    Invoke-Step -Name 'Off-chain library is built' -Done {
        (-not $script:Updated) -and (Test-Path (Join-Path $OffChainDir 'dist\index.js')) -and (Test-Path (Join-Path $OffChainDir 'node_modules'))
    } -Plan 'npm install and npm run build in off-chain' -Do {
        Assert-Tool 'npm install (off-chain)' (Invoke-Tool -Exe 'npm.cmd' -Arguments @('install', '--no-fund', '--no-audit', '--loglevel=error') -WorkDir $OffChainDir)
        Assert-Tool 'npm run build (off-chain)' (Invoke-Tool -Exe 'npm.cmd' -Arguments @('run', '--silent', 'build') -WorkDir $OffChainDir)
    }

    Invoke-Step -Name 'Agent dependencies' -Done {
        (-not $script:Updated) -and (Test-Path (Join-Path $AgentDir 'node_modules\tsx\dist\cli.mjs'))
    } -Plan 'npm install in agent' -Do {
        Assert-Tool 'npm install (agent)' (Invoke-Tool -Exe 'npm.cmd' -Arguments @('install', '--no-fund', '--no-audit', '--loglevel=error') -WorkDir $AgentDir)
    }
}

function Step-AgentConfig {
    Invoke-Step -Name 'Agent settings and key (agent\.env.local)' -Done { Test-Path $AgentEnv } `
        -Plan 'ask for the Demeter key (hidden), generate the agent''s key and write the settings' -Do {
        if ([string]::IsNullOrWhiteSpace($BackendUrl)) { throw 'Give -BackendUrl: where the marketplace runs, e.g. http://100.64.0.2:3000' }
        if ([string]::IsNullOrWhiteSpace($PublicPlayUrl)) { throw 'Give -PublicPlayUrl: the address buyers reach this PC at, e.g. https://100.64.0.9' }
        Write-Host ''
        Write-Host '  The agent reads the chain through Demeter (https://demeter.run): create a'
        Write-Host '  "Blockfrost RYO" port for Cardano preprod there and copy its API key.'
        $providerKey = Read-Hidden '  Demeter API key (hidden)'
        if ([string]::IsNullOrWhiteSpace($providerKey)) { throw 'No Demeter API key was given. Nothing was written.' }

        # The agent writes its own file: it generates the key, takes these
        # settings from the environment, and asks MoonlightWeb for the first
        # display it offers (MOONLIGHTWEB_APP). The settings are handed over in
        # the environment of that one command, never on a command line.
        $names = @('DEMETER_API_KEY', 'BACKEND_URL', 'PUBLIC_PLAY_URL', 'BUYER_ACCESS', 'MOONLIGHTWEB_URL', 'MOONLIGHTWEB_HOST')
        try {
            $env:DEMETER_API_KEY = $providerKey.Trim()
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
            $providerKey = $null
        }
        Assert-Tool 'The agent''s first set-up' $code
        if (-not (Test-Path $AgentEnv)) { throw "The agent did not write $AgentEnv." }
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
    $runner = Get-AgentRunnerContent -NodeExe $nodeExe -AgentDirectory $AgentDir -LogFile $AgentLog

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

function Step-WindowsSettings {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $account = $identity.Name
    Write-Log "      Buyers will play in this Windows account: $account (MoonlightWeb streams the account it was set up in)."

    # MoonlightWeb holds a buyer's keyboard and mouse back while a window with
    # administrator rights has the focus. The built-in Administrator runs
    # everything that way, the desktop included, unless Admin Approval Mode
    # is on for it.
    if (Test-BuiltInAdministratorSid -Sid $identity.User.Value) {
        $wanted = Get-UacPolicyValues
        Invoke-Step -Name 'Built-in Administrator runs without administrator rights until asked' -Done {
            $current = Get-ItemProperty -Path $PolicyKey
            foreach ($name in $wanted.Keys) {
                if ($null -eq $current.PSObject.Properties[$name] -or $current.$name -ne $wanted[$name]) { return $false }
            }
            return $true
        } -Plan 'set EnableLUA=1, FilterAdministratorToken=1, ConsentPromptBehaviorAdmin=1 (a reboot applies it)' -Do {
            foreach ($name in $wanted.Keys) {
                Set-ItemProperty -Path $PolicyKey -Name $name -Value $wanted[$name] -Type DWord
            }
            $script:RebootNeeded = $true
        }
    }
    else {
        Write-Log '      This is not the built-in Administrator account; its User Account Control settings are left alone.'
    }

    if ($AutoLogon) {
        $userName = $env:USERNAME
        $domain = $env:USERDOMAIN
        Invoke-Step -Name "Automatic logon of $userName at start-up" -Done {
            $current = Get-ItemProperty -Path $WinlogonKey
            $has = { param($name) $null -ne $current.PSObject.Properties[$name] }
            return ((& $has 'AutoAdminLogon') -and $current.AutoAdminLogon -eq '1' -and
                (& $has 'DefaultUserName') -and $current.DefaultUserName -eq $userName -and
                (& $has 'DefaultPassword') -and $current.DefaultPassword -ne '')
        } -Plan 'ask for the account''s password (hidden) and set Windows to log it in at start-up' -Do {
            $current = Get-ItemProperty -Path $WinlogonKey
            if ($null -ne $current.PSObject.Properties['DefaultUserName'] -and $current.DefaultUserName -and $current.DefaultUserName -ne $userName) {
                Write-Log "      Automatic logon was set for '$($current.DefaultUserName)'; it is replaced by '$userName'."
            }
            $credential = Get-Credential -UserName $userName -Message "Password of $userName, for the automatic logon at start-up"
            if ($null -eq $credential) { throw 'No password was given. Automatic logon was not changed.' }
            $password = $credential.GetNetworkCredential().Password
            $valid = $null
            try {
                Add-Type -AssemblyName System.DirectoryServices.AccountManagement
                $context = New-Object System.DirectoryServices.AccountManagement.PrincipalContext([System.DirectoryServices.AccountManagement.ContextType]::Machine)
                $valid = $context.ValidateCredentials($userName, $password)
            }
            catch { $valid = $null }
            if ($valid -eq $false) { throw "That is not the password of $userName. Automatic logon was not changed." }
            if ($null -eq $valid) { Add-Warning 'The password could not be checked on this machine; make sure it is right, or the PC will stop at the logon screen.' }
            $values = Get-AutoLogonValues -UserName $userName -Domain $domain -Password $password
            foreach ($name in $values.Keys) {
                Set-ItemProperty -Path $WinlogonKey -Name $name -Value $values[$name] -Type String
            }
            # A count would switch automatic logon off again after that many starts.
            Remove-ItemProperty -Path $WinlogonKey -Name 'AutoLogonCount' -ErrorAction SilentlyContinue
            $password = $null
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
    Write-Log '[end] The agent''s own check:'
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

    Step-Prerequisites
    Step-MoonlightWeb
    Step-Repository
    Step-AgentConfig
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
}
