# Tests of setup-seller.ps1's own rules, the parts that decide something
# without touching the PC. Run on Windows with Pester 5:
#   Invoke-Pester tests\setup-seller.Tests.ps1

BeforeAll {
    # Dot-sourced, the script only defines its functions and settings.
    . (Join-Path $PSScriptRoot '..\setup-seller.ps1')
}

Describe 'the account buyers play in' {
    It 'is playmeter-play, described within the 48 characters Windows takes' {
        $PlayUser | Should -BeExactly 'playmeter-play'
        $PlayDescription.Length | Should -BeLessOrEqual 48
    }
    It 'gets a long random password with every kind of character Windows asks for' {
        $password = New-PlayPasswordText
        $password.Length | Should -Be 32
        $password | Should -MatchExactly '[A-Z]'
        $password | Should -MatchExactly '[a-z]'
        $password | Should -Match '[0-9]'
        $password | Should -Match '[^A-Za-z0-9]'
        # Nothing a command line or the registry could take another way.
        $password | Should -Not -Match '["''`$\s;&|<>]'
    }
    It 'gets a different password every time' {
        $seen = @{}
        foreach ($i in 1..50) { $seen[(New-PlayPasswordText)] = $true }
        $seen.Count | Should -Be 50
    }
    It 'gets it as a SecureString, never as text, where it is used' {
        $secure = New-PlayPassword
        $secure | Should -BeOfType [Security.SecureString]
        $secure.Length | Should -Be 32
        $secure.IsReadOnly() | Should -BeTrue
    }
    It 'draws every character as likely as the others' {
        $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
        $counts = @(0, 0, 0)
        foreach ($i in 1..3000) { $counts[(Get-RandomIndex -Below 3 -Generator $generator)]++ }
        foreach ($count in $counts) { $count | Should -BeGreaterThan 850 }
    }
    It 'is never logged or printed: no line of the script writes its password out' {
        $lines = Get-Content -Path (Join-Path $PSScriptRoot '..\setup-seller.ps1')
        $written = @($lines | Where-Object { $_ -match 'Write-(Log|Host|Warning|Output)|Add-Warning|Add-Content' -and $_ -match 'Secret|secret|PlayPassword|DefaultPassword' })
        $written | Should -BeNullOrEmpty
    }
}

Describe 'the account buyers played in before' {
    BeforeAll {
        $script:Play = 'S-1-5-21-1004336348-1177238915-682003330-1003'
    }
    It 'is the account an earlier version recorded, when that was another one' {
        Get-FormerStreamAccount -RecordedSid "S-1-5-21-1004336348-1177238915-682003330-500`r`n" -PlaySid $Play |
            Should -BeExactly 'S-1-5-21-1004336348-1177238915-682003330-500'
    }
    It 'is none once playmeter-play is recorded, or when nothing is' {
        Get-FormerStreamAccount -RecordedSid $Play -PlaySid $Play | Should -BeNullOrEmpty
        Get-FormerStreamAccount -RecordedSid '' -PlaySid $Play | Should -BeNullOrEmpty
    }
    It 'is never one of the system''s own accounts or a group, whatever the file says' {
        Get-FormerStreamAccount -RecordedSid 'S-1-5-18' -PlaySid $Play | Should -BeNullOrEmpty
        Get-FormerStreamAccount -RecordedSid 'S-1-5-32-544' -PlaySid $Play | Should -BeNullOrEmpty
        Get-FormerStreamAccount -RecordedSid 'Administrator' -PlaySid $Play | Should -BeNullOrEmpty
    }
}

Describe 'MoonlightWeb in the session of the account buyers play in' {
    BeforeAll {
        $script:Play = @{ Sid = 'S-1-5-21-1-2-3-1003'; Account = 'CAFE-PC\playmeter-play'; User = 'playmeter-play' }
        $script:Xml = [xml](Get-MoonlightWebTaskXml -Account 'CAFE-PC\playmeter-play' -ExePath 'C:\Program Files\MoonlightWeb\MoonlightWeb.exe')
        $script:Ns = New-Object Xml.XmlNamespaceManager($Xml.NameTable)
        $Ns.AddNamespace('t', 'http://schemas.microsoft.com/windows/2004/02/mit/task')
    }
    It 'starts at that account''s logon, as that account, in its session, with its own rights' {
        $Xml.SelectSingleNode('//t:Triggers/t:LogonTrigger/t:UserId', $Ns).InnerText | Should -BeExactly 'CAFE-PC\playmeter-play'
        $Xml.SelectSingleNode('//t:Principal/t:UserId', $Ns).InnerText | Should -BeExactly 'CAFE-PC\playmeter-play'
        $Xml.SelectSingleNode('//t:Principal/t:LogonType', $Ns).InnerText | Should -BeExactly 'InteractiveToken'
        $Xml.SelectSingleNode('//t:Principal/t:RunLevel', $Ns).InnerText | Should -BeExactly 'LeastPrivilege'
    }
    It 'runs MoonlightWeb as its own logon task does, and again when it fails' {
        $Xml.SelectSingleNode('//t:Exec/t:Command', $Ns).InnerText | Should -BeExactly '"C:\Program Files\MoonlightWeb\MoonlightWeb.exe"'
        $Xml.SelectSingleNode('//t:Exec/t:Arguments', $Ns).InnerText | Should -BeExactly '--autostart'
        $Xml.SelectSingleNode('//t:Settings/t:MultipleInstancesPolicy', $Ns).InnerText | Should -BeExactly 'IgnoreNew'
        $Xml.SelectSingleNode('//t:Settings/t:RestartOnFailure/t:Count', $Ns).InnerText | Should -Be 3
        $Xml.SelectSingleNode('//t:Settings/t:ExecutionTimeLimit', $Ns).InnerText | Should -BeExactly 'PT0S'
    }
    It 'stays well-formed whatever the names hold' {
        $odd = [xml](Get-MoonlightWebTaskXml -Account 'R&D-PC\play<er>' -ExePath 'C:\A & B\MoonlightWeb.exe')
        $odd.Task.Principals.Principal.UserId | Should -BeExactly 'R&D-PC\play<er>'
    }
    It 'knows its task''s user however Windows wrote it' {
        foreach ($written in @('playmeter-play', 'CAFE-PC\playmeter-play', 'cafe-pc\PLAYMETER-PLAY', 'S-1-5-21-1-2-3-1003', '.\playmeter-play')) {
            Test-TaskAccount -TaskUser $written -Account $Play | Should -BeTrue -Because $written
        }
        foreach ($written in @('', 'Administrator', 'CAFE-PC\Administrator', 'S-1-5-21-1-2-3-500', 'SYSTEM')) {
            Test-TaskAccount -TaskUser $written -Account $Play | Should -BeFalse -Because $written
        }
    }
    It 'stops the server of another person''s account, and nothing of the system''s or of playmeter-play' {
        Test-ForeignMoonlightWeb -OwnerSid 'S-1-5-21-1-2-3-500' -PlaySid $Play.Sid | Should -BeTrue
        Test-ForeignMoonlightWeb -OwnerSid $Play.Sid -PlaySid $Play.Sid | Should -BeFalse
        Test-ForeignMoonlightWeb -OwnerSid 'S-1-5-18' -PlaySid $Play.Sid | Should -BeFalse
        Test-ForeignMoonlightWeb -OwnerSid '' -PlaySid $Play.Sid | Should -BeFalse
    }
    It 'switches "Internet access" on through the first-run file MoonlightWeb''s own installer writes' {
        $file = Get-MoonlightWebProvisioningJson | ConvertFrom-Json
        $file.internet_access_authorized | Should -BeTrue
        $file.consent_message | Should -Match 'reachable from outside your local network'
        $MoonlightWebProvisioning | Should -BeLike '*\MoonlightWeb\provisioning.json'
        $MoonlightWebOwnerKey | Should -BeExactly 'HKLM:\SOFTWARE\MoonlightWeb\Setup'
    }
    It 'writes that file only while Internet access is still to be switched on' {
        Test-ProvisioningWanted -Pending '' -Settings '' | Should -BeTrue
        Test-ProvisioningWanted -Pending '{"internet_access_authorized": false}' -Settings '' | Should -BeTrue
        Test-ProvisioningWanted -Pending (Get-MoonlightWebProvisioningJson) -Settings '' | Should -BeFalse
        Test-ProvisioningWanted -Pending '' -Settings '{"internet_access_enabled": true, "http_port": 80}' | Should -BeFalse
        Test-ProvisioningWanted -Pending '' -Settings '{"internet_access_enabled": false}' | Should -BeTrue
    }
}

Describe 'automatic logon' {
    It 'is the four values Winlogon reads, all text' {
        $values = Get-AutoLogonValues -Account 'player' -Domain 'CAFE-PC' -Secret 'p@ss word'
        $values.AutoAdminLogon | Should -BeExactly '1'
        $values.AutoAdminLogon | Should -BeOfType [string]
        $values.DefaultUserName | Should -BeExactly 'player'
        $values.DefaultDomainName | Should -BeExactly 'CAFE-PC'
        $values.DefaultPassword | Should -BeExactly 'p@ss word'
        $values.Count | Should -Be 4
    }
}

Describe 'whether the project is built' {
    BeforeAll {
        $script:here = Join-Path $TestDrive 'dist.js'
        Set-Content -Path $script:here -Value 'x'
    }
    It 'is, when the last build was made from the commit that is checked out' {
        Test-BuildCurrent -BuiltCommit "abc123`r`n" -HeadCommit 'abc123' -Present @($script:here) | Should -BeTrue
    }
    It 'is not after new code was pulled, whoever pulled it' {
        Test-BuildCurrent -BuiltCommit 'abc123' -HeadCommit 'def456' -Present @($script:here) | Should -BeFalse
    }
    It 'is not when what the build made is gone' {
        Test-BuildCurrent -BuiltCommit 'abc123' -HeadCommit 'abc123' -Present @($script:here, (Join-Path $TestDrive 'missing')) | Should -BeFalse
    }
    It 'is not when nothing was ever built, or the commit is unknown' {
        Test-BuildCurrent -BuiltCommit '' -HeadCommit 'abc123' | Should -BeFalse
        Test-BuildCurrent -BuiltCommit '' -HeadCommit '' | Should -BeFalse
    }
}

Describe 'the script the background task runs' {
    It 'starts the agent in its folder and appends what it prints to the log' {
        $text = Get-AgentRunnerContent -NodeExe 'C:\Program Files\nodejs\node.exe' -AgentDirectory 'C:\kodesal\agent' -LogFile 'C:\ProgramData\kodesal\agent.log'
        $lines = $text -split "`r`n"
        $lines[0] | Should -BeExactly '@echo off'
        $lines[1] | Should -BeExactly 'cd /d "C:\kodesal\agent"'
        $lines[-2] | Should -BeExactly '"C:\Program Files\nodejs\node.exe" "node_modules\tsx\dist\cli.mjs" src\main.ts >> "C:\ProgramData\kodesal\agent.log" 2>&1'
        $text | Should -Not -Match 'STEAM_ONLY'
    }
    It 'hands a Steam-only machine''s settings to the agent, before it starts' {
        $text = Get-AgentRunnerContent -NodeExe 'node.exe' -AgentDirectory 'C:\kodesal\agent' -LogFile 'C:\l.log' -Environment @{
            STREAM_USER_SID     = 'S-1-5-21-1-2-3-1001'
            STEAM_ONLY          = '1'
            STREAM_USER_PROFILE = 'C:\Users\cafe player'
        }
        $lines = $text -split "`r`n"
        $lines[1] | Should -BeExactly 'set "STEAM_ONLY=1"'
        $lines[2] | Should -BeExactly 'set "STREAM_USER_PROFILE=C:\Users\cafe player"'
        $lines[3] | Should -BeExactly 'set "STREAM_USER_SID=S-1-5-21-1-2-3-1001"'
        $lines[4] | Should -BeExactly 'cd /d "C:\kodesal\agent"'
    }
}

Describe 'a Steam-only account' {
    BeforeAll {
        $script:ShellText = Get-SteamShellScript -SteamExe 'C:\Program Files (x86)\Steam\steam.exe' `
            -PauseFile 'C:\ProgramData\kodesal-steam\pause'
    }
    It 'gets Steam Big Picture as its shell, started again whenever it exits' {
        $ShellText | Should -Match 'Do\r\n'
        $ShellText | Should -Match 'Loop\r\n$'
        $ShellText | Should -BeLike '*steam = """C:\Program Files (x86)\Steam\steam.exe"""*'
        $ShellText | Should -BeLike '*shell.Exec(steam & " -bigpicture")*'
        Get-SteamShellCommand -ScriptPath 'C:\Program Files\PlayMeter\steam-shell.vbs' |
            Should -BeExactly 'wscript.exe "C:\Program Files\PlayMeter\steam-shell.vbs"'
    }
    It 'has Steam close itself, and stay closed, while the pause file is there' {
        $ShellText | Should -BeLike '*pause = "C:\ProgramData\kodesal-steam\pause"*'
        $ShellText | Should -BeLike '*files.FileExists(pause)*'
        $ShellText | Should -BeLike '*shell.Run steam & " -shutdown", 0, False*'
        # Steam is started in one place only, and that place is not reached while paused.
        ([regex]::Matches($ShellText, '-bigpicture')).Count | Should -Be 1
        $ShellText.IndexOf('If paused Then') | Should -BeLessThan $ShellText.IndexOf('-bigpicture')
    }
    It 'does not stay paused by a file an agent left behind' {
        $ShellText | Should -BeLike '*DateLastModified, Now) < 120*'
    }
    It 'counts a Steam of this account that started anew after an update as running, and so does not start another' {
        $ShellText | Should -BeLike '*Win32_Process WHERE Name = ''steam.exe''*'
        $ShellText | Should -BeLike '*If LCase(owner) = player Then SteamAlive = True*'
        $ShellText.IndexOf('If SteamAlive() Then') | Should -BeLessThan $ShellText.IndexOf('-bigpicture')
        # A WMI that cannot be reached must not stop the shell.
        $ShellText.IndexOf('On Error Resume Next') | Should -BeLessThan $ShellText.IndexOf('GetObject("winmgmts:')
        $ShellText | Should -BeLike '*If wmi Is Nothing Or player = "" Then Exit Function*'
    }
    It 'never kills a process itself' {
        $ShellText | Should -Not -Match 'taskkill|Terminate'
    }
    It 'is VBScript that Windows can read' -Skip:($null -eq (Get-Command 'cscript.exe' -ErrorAction SilentlyContinue)) {
        # Compiled with its statements as the body of a procedure that is never
        # called, and its functions beside it (VBScript has no function inside
        # a procedure): a mistake in the script fails here, and nothing runs.
        $functions = New-Object System.Collections.Generic.List[string]
        $statements = New-Object System.Collections.Generic.List[string]
        $inFunction = $false
        foreach ($line in ($ShellText -split "`r`n")) {
            if ($line -match '^Function ') { $inFunction = $true }
            if ($inFunction) { $functions.Add($line) } else { $statements.Add($line) }
            if ($line -match '^End Function') { $inFunction = $false }
        }
        $functions.Count | Should -BeGreaterThan 0
        $probed = ($functions -join "`r`n") + "`r`nSub Probe()`r`n" + ($statements -join "`r`n") + "`r`nEnd Sub`r`n"
        $shellFile = Join-Path $TestDrive 'steam-shell.vbs'
        $probeFile = Join-Path $TestDrive 'probe.vbs'
        [IO.File]::WriteAllText($shellFile, $probed, (New-Object Text.ASCIIEncoding))
        $probe = @(
            'Set files = CreateObject("Scripting.FileSystemObject")',
            'text = files.OpenTextFile(WScript.Arguments(0)).ReadAll',
            'On Error Resume Next',
            'ExecuteGlobal text',
            'If Err.Number <> 0 Then',
            '    WScript.Echo Err.Description',
            '    WScript.Quit 1',
            'End If'
        )
        [IO.File]::WriteAllText($probeFile, ($probe -join "`r`n"), (New-Object Text.ASCIIEncoding))
        $said = & cscript.exe //nologo $probeFile $shellFile
        $LASTEXITCODE | Should -Be 0 -Because "$said"
    }
    It 'loses Task Manager, the Run dialog, the command prompt and the registry editor' {
        $values = Get-KioskPolicyValues
        $byName = @{}
        foreach ($value in $values) { $byName["$($value.Path)\$($value.Name)"] = $value.Value }
        $byName['Software\Microsoft\Windows\CurrentVersion\Policies\System\DisableTaskMgr'] | Should -Be 1
        $byName['Software\Microsoft\Windows\CurrentVersion\Policies\System\DisableRegistryTools'] | Should -Be 1
        $byName['Software\Policies\Microsoft\Windows\System\DisableCMD'] | Should -Be 2
        $byName['Software\Microsoft\Windows\CurrentVersion\Policies\Explorer\NoRun'] | Should -Be 1
        $byName['Software\Microsoft\Windows\CurrentVersion\Policies\Explorer\DisallowRun'] | Should -Be 1
    }
    It 'is denied PowerShell, cmd and regedit by name' {
        $denied = @(Get-KioskPolicyValues | Where-Object { $_.Path -like '*\DisallowRun' } | ForEach-Object { $_.Value })
        foreach ($program in @('powershell.exe', 'pwsh.exe', 'cmd.exe', 'regedit.exe', 'taskmgr.exe')) {
            $denied | Should -Contain $program
        }
        # Numbered 1, 2, 3... as the policy wants them.
        @(Get-KioskPolicyValues | Where-Object { $_.Path -like '*\DisallowRun' } | ForEach-Object { $_.Name }) |
            Should -Be @(1..$denied.Count | ForEach-Object { "$_" })
    }
}

Describe 'Steam''s first start' {
    BeforeAll {
        function Lines([string[]]$Text) {
            return (($Text | ForEach-Object { "[2026-12-01 10:00:00] $_" }) -join "`r`n") + "`r`n"
        }
        # The first install that got stuck in an account that is not an administrator.
        $script:Stuck = Lines @(
            'Startup - updater built Nov 20 2026 18:01:02',
            'Checking for update on startup',
            'Checking for available updates...',
            'Downloading manifest: client-download.steampowered.com/client/steam_client_win32',
            'Download complete.',
            'Package file tenfoot_misc_all.zip.vz.0123 missing or incorrect size')
        $script:Updated = Lines @(
            'Startup - updater built Nov 20 2026 18:01:02',
            'Downloading update (120,456 of 120,456 KB)...',
            'Extracting package...',
            'Installing update...',
            'Cleaning up...',
            'Update complete, launching...',
            'Startup - updater built Nov 20 2026 18:01:02',
            'Checking for available updates...',
            'Download complete.',
            'Nothing to do',
            'Verifying installation...',
            'Verification complete')
    }
    It 'is not finished while the bootstrap log ends in an update under way' {
        Test-SteamBootstrapBusy -Log $Stuck | Should -BeTrue
        Test-SteamBootstrapBusy -Log ($Updated + (Lines @('Downloading update (1,024 of 9,999 KB)...'))) | Should -BeTrue
        Test-SteamBootstrapBusy -Log ($Updated + (Lines @('Installing update...'))) | Should -BeTrue
    }
    It 'is finished once the update is complete and verified' {
        Test-SteamBootstrapBusy -Log $Updated | Should -BeFalse
        Test-SteamBootstrapBusy -Log (Lines @('Update complete, launching...')) | Should -BeFalse
    }
    It 'goes by the last line that tells where Steam is' {
        Test-SteamBootstrapBusy -Log ($Updated + (Lines @('Opted-in Controller State: 0'))) | Should -BeFalse
        Test-SteamBootstrapBusy -Log ($Stuck + (Lines @('Opted-in Controller State: 0'))) | Should -BeTrue
    }
    It 'is not held up by a log that is not there or is empty' {
        Test-SteamBootstrapBusy -Log $null | Should -BeFalse
        Test-SteamBootstrapBusy -Log '' | Should -BeFalse
    }
    It 'is not finished without the client''s files' {
        $dir = Join-Path $TestDrive 'Steam'
        [void](New-Item -ItemType Directory -Path (Join-Path $dir 'package') -Force)
        Test-SteamClientReady -SteamDir $dir | Should -BeFalse
        Set-Content -Path (Join-Path $dir 'package\steam_client_win32.installed') -Value ''
        Test-SteamClientReady -SteamDir $dir | Should -BeFalse
        Set-Content -Path (Join-Path $dir 'steamui.dll') -Value ''
        Test-SteamClientReady -SteamDir $dir | Should -BeTrue
        [void](New-Item -ItemType Directory -Path (Join-Path $dir 'logs') -Force)
        Set-Content -Path (Join-Path $dir 'logs\bootstrap_log.txt') -Value $Stuck -NoNewline
        Test-SteamClientReady -SteamDir $dir | Should -BeFalse
        Set-Content -Path (Join-Path $dir 'logs\bootstrap_log.txt') -Value $Updated -NoNewline
        Test-SteamClientReady -SteamDir $dir | Should -BeTrue
    }
    It 'waits ten minutes at most a try' {
        $SteamWarmUpMinutes | Should -Be 10
        $SteamServiceName | Should -BeExactly 'Steam Client Service'
    }
}

Describe 'the task that sets the display''s mode' {
    It 'runs the agent''s script hidden, with the folder requests pass through' {
        $arguments = Get-DisplayTaskArguments -ScriptPath 'C:\kodesal\agent\display-mode.ps1' -ExchangeDir 'C:\ProgramData\kodesal-display'
        $arguments | Should -BeLike '*-File "C:\kodesal\agent\display-mode.ps1" -Exchange "C:\ProgramData\kodesal-display"'
        $arguments | Should -Match '-NoProfile'
        $arguments | Should -Match '-NonInteractive'
        $arguments | Should -Match '-WindowStyle Hidden'
    }
    It 'is named to the agent on every machine, with its folder' {
        $values = Get-AgentEnvironment -Stream @{ Sid = 'S-1-5-21-1-2-3-1001'; Profile = 'C:\Users\player' } -Kiosk $false `
            -DisplayTaskName 'PlayMeter Display Mode' -DisplayExchange 'C:\ProgramData\kodesal-display'
        $values['DISPLAY_TASK'] | Should -BeExactly 'PlayMeter Display Mode'
        $values['DISPLAY_DIR'] | Should -BeExactly 'C:\ProgramData\kodesal-display'
        $values.ContainsKey('STEAM_ONLY') | Should -BeFalse
        $values.Count | Should -Be 2
    }
    It 'comes with the account to sign out of Steam on a Steam-only machine' {
        $values = Get-AgentEnvironment -Stream @{ Sid = 'S-1-5-21-1-2-3-1001'; Profile = 'C:\Users\player' } -Kiosk $true `
            -DisplayTaskName 'PlayMeter Display Mode' -DisplayExchange 'C:\ProgramData\kodesal-display'
        $values['STEAM_ONLY'] | Should -BeExactly '1'
        $values['STREAM_USER_SID'] | Should -BeExactly 'S-1-5-21-1-2-3-1001'
        $values['STREAM_USER_PROFILE'] | Should -BeExactly 'C:\Users\player'
        $values['DISPLAY_TASK'] | Should -BeExactly 'PlayMeter Display Mode'
    }
    It 'comes with the place of the Steam pause file on a Steam-only machine, and not elsewhere' {
        $values = Get-AgentEnvironment -Stream @{ Sid = 'S-1-5-21-1-2-3-1001'; Profile = 'C:\Users\player' } -Kiosk $true `
            -DisplayTaskName 'PlayMeter Display Mode' -DisplayExchange 'C:\ProgramData\kodesal-display' `
            -SteamPauseFile 'C:\ProgramData\kodesal-steam\pause'
        $values['STEAM_PAUSE'] | Should -BeExactly 'C:\ProgramData\kodesal-steam\pause'
        $plain = Get-AgentEnvironment -Stream @{ Sid = 'S-1-5-21-1-2-3-1001'; Profile = 'C:\Users\player' } -Kiosk $false `
            -DisplayTaskName 'PlayMeter Display Mode' -DisplayExchange 'C:\ProgramData\kodesal-display' `
            -SteamPauseFile 'C:\ProgramData\kodesal-steam\pause'
        $plain.ContainsKey('STEAM_PAUSE') | Should -BeFalse
    }
    It 'keeps the Steam pause file where the account that plays can read, which the log folder is not' {
        $SteamPauseDir | Should -Not -BeLike "$DataDir\*"
    }
    It 'does not keep its folder where only administrators read' {
        $DisplayDir | Should -Not -BeLike "$DataDir\*"
    }
}

Describe 'the display script''s own rules' {
    BeforeAll {
        . (Join-Path $PSScriptRoot '..\agent\display-mode.ps1') -Exchange $env:TEMP
    }
    It 'starts only a game named by an app id of digits' {
        Get-GameUrl -AppId '730' | Should -BeExactly 'steam://rungameid/730'
        Get-GameUrl -AppId '0' | Should -BeNullOrEmpty
        Get-GameUrl -AppId '' | Should -BeNullOrEmpty
        Get-GameUrl -AppId '730 -shutdown' | Should -BeNullOrEmpty
        Get-GameUrl -AppId '730/../x' | Should -BeNullOrEmpty
        Get-GameUrl -AppId '12345678901' | Should -BeNullOrEmpty
    }
    It 'reads a line of the list into a display and its modes' {
        $record = ConvertTo-DisplayRecord -Line "\\.\DISPLAY1`tNVIDIA Tesla T4 `t1`t1920,1080,60`t1920,1080,60;2560,1440,60"
        $record.device | Should -BeExactly '\\.\DISPLAY1'
        $record.card | Should -BeExactly 'NVIDIA Tesla T4'
        $record.primary | Should -BeTrue
        $record.current | Should -Be @(1920, 1080, 60)
        $record.modes.Count | Should -Be 2
        $record.modes[1] | Should -Be @(2560, 1440, 60)
    }
    It 'keeps one mode as a list of one, and none as an empty list' {
        $one = ConvertTo-DisplayRecord -Line "\\.\DISPLAY2`tCard`t0`t800,600,60`t800,600,60"
        $one.primary | Should -BeFalse
        $one.modes.Count | Should -Be 1
        $one.modes[0] | Should -Be @(800, 600, 60)
        (ConvertTo-DisplayRecord -Line "\\.\DISPLAY2`tCard`t0`t800,600,60`t").modes.Count | Should -Be 0
        (@{ modes = $one.modes } | ConvertTo-Json -Depth 4 -Compress) | Should -BeExactly '{"modes":[[800,600,60]]}'
    }
    It 'names Windows'' refusals' {
        Get-ChangeAnswerName -Code -2 | Should -BeExactly 'DISP_CHANGE_BADMODE'
        Get-ChangeAnswerName -Code 77 | Should -BeExactly 'code 77'
    }
}

Describe 'the firewall rules' {
    It 'open the page''s port and the stream''s ports, nothing else' {
        $specs = Get-FirewallRuleSpecs -HttpsPort 8443
        $specs.Count | Should -Be 2
        ($specs | Where-Object { $_.Protocol -eq 'TCP' }).Ports | Should -Be @('8443')
        ($specs | Where-Object { $_.Protocol -eq 'UDP' }).Ports | Should -Be @('48550-48573', '3478-3481')
    }
    It 'open only the stream''s UDP ports to every address, never the page''s port' {
        $spec = Get-PublicStreamRuleSpec
        $spec.Protocol | Should -Be 'UDP'
        $spec.Ports | Should -Be @('3478-3481', '5349-5352', '48550-48573')
        $spec.Ports | Should -Not -Contain '443'
    }
    It 'install MoonlightWeb with its public address on only when no other address is given' {
        Get-MoonlightWebInstallArguments -PublicPlayUrl '' | Should -Contain '/INTERNET=yes'
        Get-MoonlightWebInstallArguments -PublicPlayUrl 'https://100.64.0.9' | Should -Not -Contain '/INTERNET=yes'
        Get-MoonlightWebInstallArguments -PublicPlayUrl 'https://100.64.0.9' | Should -Contain '/VERYSILENT'
    }
    It 'take the port from the play address, 443 when it names none' {
        Get-HttpsPort -Url 'https://100.64.0.9' | Should -Be 443
        Get-HttpsPort -Url 'https://100.64.0.9:8443' | Should -Be 8443
        Get-HttpsPort -Url '' | Should -Be 443
    }
}

Describe 'the pinned MoonlightWeb release' {
    It 'names an installer and a SHA-256 for each processor it supports' {
        $MoonlightWebInstallers.Keys | Sort-Object | Should -Be @('AMD64', 'ARM64')
        foreach ($installer in $MoonlightWebInstallers.Values) {
            $installer.File | Should -Match '^MoonlightWeb-installer-0\.5\.0-win-(x64|arm64)\.exe$'
            $installer.Sha256 | Should -Match '^[0-9a-f]{64}$'
        }
    }
}

Describe 'a setting in the agent''s file' {
    BeforeAll {
        $file = "AGENT_MNEMONIC=one two`r`n# BACKEND_URL=http://old.example`r`nBACKEND_URL = http://100.64.0.2:3000/`r`nPUBLIC_PLAY_URL=`n"
    }

    It 'is found on its line, whatever the slashes at its end' {
        Test-EnvFileSetting -Content $file -Name 'BACKEND_URL' -Value 'http://100.64.0.2:3000' | Should -BeTrue
        Test-EnvFileSetting -Content $file -Name 'BACKEND_URL' -Value 'http://100.64.0.2:3000/' | Should -BeTrue
        Test-EnvFileSetting -Content $file -Name 'PUBLIC_PLAY_URL' -Value '' | Should -BeTrue
    }

    It 'is not another value, a commented line, a longer name or a missing line' {
        Test-EnvFileSetting -Content $file -Name 'BACKEND_URL' -Value 'https://playmeter.io' | Should -BeFalse
        Test-EnvFileSetting -Content $file -Name 'BACKEND_URL' -Value 'http://old.example' | Should -BeFalse
        Test-EnvFileSetting -Content $file -Name 'URL' -Value 'http://100.64.0.2:3000' | Should -BeFalse
        Test-EnvFileSetting -Content $file -Name 'MARKET_URL' -Value '' | Should -BeFalse
        Test-EnvFileSetting -Content '' -Name 'BACKEND_URL' -Value 'https://playmeter.io' | Should -BeFalse
    }
}

Describe 'what a PC gets without options' {
    It 'is what the installer sets up' {
        $BackendUrl | Should -BeExactly 'https://playmeter.io'
        [bool]$SteamOnly | Should -BeTrue
        [bool]$AutoLogon | Should -BeTrue
        [bool]$PublicStreams | Should -BeTrue
        [bool]$TailscaleOnly | Should -BeFalse
        # No maintenance account any more: the PC is looked after from the seller's own.
        $AdminUser | Should -BeExactly ''
        $PlayUser | Should -BeExactly 'playmeter-play'
    }
    It 'goes by the new name' {
        $AgentTask | Should -BeExactly 'PlayMeter Agent'
        $DisplayTask | Should -BeExactly 'PlayMeter Display Mode'
        $OldTasks | Should -Not -Contain $AgentTask
        (Get-PublicStreamRuleSpec).Name | Should -Not -BeLike $OldFirewallRules
        foreach ($spec in (Get-FirewallRuleSpecs)) { $spec.Name | Should -Not -BeLike $OldFirewallRules }
        (Get-SteamShellScript -SteamExe 'C:\s.exe' -PauseFile 'C:\p') | Should -Not -Match 'Internet Cafe'
    }
}

Describe 'the downloads' {
    It 'come from their publishers over https, each with a SHA-256 and silent arguments' {
        $Downloads.Keys | Sort-Object | Should -Be @('Git', 'Steam', 'ViGEmBus')
        foreach ($download in $Downloads.Values) {
            $download.Url | Should -Match '^https://(github\.com/(git-for-windows|nefarius)/|cdn\.cloudflare\.steamstatic\.com/)'
            $download.Sha256 | Should -Match '^[0-9a-f]{64}$'
            @($download.Args).Count | Should -BeGreaterThan 0
        }
        $NodeDist | Should -BeExactly 'https://nodejs.org/dist/latest-v22.x'
    }
    It 'take a file''s hash from a SHASUMS256.txt, only when it is named once' {
        $sums = "aa$('0' * 62)  node-v22.11.0-x64.msi`nbb$('1' * 62)  node-v22.11.0-arm64.msi`ncc$('2' * 62)  node-v22.11.0-x64.msi.sig`n"
        Get-ChecksumFromList -Sums $sums -FileName 'node-v22.11.0-x64.msi' | Should -BeExactly "aa$('0' * 62)"
        Get-ChecksumFromList -Sums $sums -FileName 'node-v22.11.0-x86.msi' | Should -BeNullOrEmpty
        Get-ChecksumFromList -Sums ($sums + $sums) -FileName 'node-v22.11.0-x64.msi' | Should -BeNullOrEmpty
        Get-ChecksumFromList -Sums '' -FileName 'x' | Should -BeNullOrEmpty
    }
    It 'pick the Node.js installer of this processor and of the major version wanted' {
        $sums = "aa$('0' * 62)  node-v22.11.0-x64.msi`r`nbb$('1' * 62)  node-v22.11.0-arm64.msi`r`ncc$('2' * 62)  node-v22.11.0-x86.msi`r`n"
        Get-NodeMsiName -Sums $sums -Architecture 'AMD64' -Major 22 | Should -BeExactly 'node-v22.11.0-x64.msi'
        Get-NodeMsiName -Sums $sums -Architecture 'ARM64' -Major 22 | Should -BeExactly 'node-v22.11.0-arm64.msi'
        Get-NodeMsiName -Sums $sums -Architecture 'x86' -Major 22 | Should -BeNullOrEmpty
        Get-NodeMsiName -Sums $sums -Architecture 'AMD64' -Major 24 | Should -BeNullOrEmpty
    }
    It 'count a Node.js as installed only from the major version wanted' {
        Test-NodeVersion -Version 'v22.11.0' -Major 22 | Should -BeTrue
        Test-NodeVersion -Version "v24.1.0`r`n" -Major 22 | Should -BeTrue
        Test-NodeVersion -Version 'v18.20.4' -Major 22 | Should -BeFalse
        Test-NodeVersion -Version '' -Major 22 | Should -BeFalse
    }
    It 'take an installer''s request for a restart as done' {
        Get-InstallerOutcome -ExitCode 0 | Should -Be 'done'
        Get-InstallerOutcome -ExitCode 3010 | Should -Be 'restart'
        Get-InstallerOutcome -ExitCode 1641 | Should -Be 'restart'
        Get-InstallerOutcome -ExitCode 1603 | Should -Be 'failed'
    }
}

Describe 'the graphics driver' {
    It 'is there when an NVIDIA card works as a display' {
        Get-GpuProblem -Devices @(
            @{ Class = 'Display'; FriendlyName = 'NVIDIA Tesla T4'; InstanceId = 'PCI\VEN_10DE&DEV_1EB8&SUBSYS_12A210DE'; Status = 'OK' }
        ) | Should -BeNullOrEmpty
    }
    It 'is missing when the card runs as a Basic Display Adapter, and says where to get it' {
        $problem = Get-GpuProblem -Devices @(
            @{ Class = 'Display'; FriendlyName = 'Microsoft Basic Display Adapter'; InstanceId = 'PCI\VEN_10DE&DEV_1EB8&SUBSYS_12A210DE'; Status = 'OK' }
        )
        $problem | Should -BeLike '*NVIDIA graphics card without its driver*'
        $problem | Should -BeLike "*$GpuGuide*"
    }
    It 'is missing when the card has no driver, or there is no NVIDIA card' {
        Get-GpuProblem -Devices @(
            @{ Class = 'Display'; FriendlyName = 'NVIDIA Tesla T4'; InstanceId = 'PCI\VEN_10DE&DEV_1EB8'; Status = 'Error' }
        ) | Should -Not -BeNullOrEmpty
        Get-GpuProblem -Devices @(
            @{ Class = 'Display'; FriendlyName = 'Microsoft Hyper-V Video'; InstanceId = 'VMBUS\{1}'; Status = 'OK' }
        ) | Should -BeLike 'No NVIDIA graphics card*'
        Get-GpuProblem -Devices @() | Should -Not -BeNullOrEmpty
    }
}

Describe 'sound for the stream' {
    BeforeAll {
        function Endpoint([string]$Id, [string]$Status = 'OK', [string]$Name = 'Speakers') {
            return [pscustomobject]@{ InstanceId = $Id; Status = $Status; FriendlyName = $Name }
        }
        $script:Speakers = Endpoint 'SWD\MMDEVAPI\{0.0.0.00000000}.{6a1c0c3e-0000-4000-8000-000000000001}' 'OK' 'Speakers (Steam Streaming Speakers)'
        $script:Microphone = Endpoint 'SWD\MMDEVAPI\{0.0.1.00000000}.{6a1c0c3e-0000-4000-8000-000000000002}' 'OK' 'Microphone (Steam Streaming Microphone)'
        $script:Unplugged = Endpoint 'SWD\MMDEVAPI\{0.0.0.00000000}.{6a1c0c3e-0000-4000-8000-000000000003}' 'Unknown' 'Speakers (Remote Audio)'
    }
    It 'counts only outputs as something the stream can capture' {
        Test-ActiveRenderEndpoint -Endpoints @($Speakers) | Should -BeTrue
        Test-ActiveRenderEndpoint -Endpoints @($Microphone) | Should -BeFalse
        Test-ActiveRenderEndpoint -Endpoints @($Microphone, $Speakers) | Should -BeTrue
    }
    It 'counts an output only when it works' {
        Test-ActiveRenderEndpoint -Endpoints @($Unplugged) | Should -BeFalse
        Test-ActiveRenderEndpoint -Endpoints @() | Should -BeFalse
        Test-ActiveRenderEndpoint -Endpoints @($null) | Should -BeFalse
    }
    It 'lists the outputs for the log, not the inputs' {
        $lines = Get-RenderEndpointLine -Endpoints @($Speakers, $Microphone, $Unplugged)
        $lines | Should -Be @('Speakers (Steam Streaming Speakers): OK', 'Speakers (Remote Audio): Unknown')
    }
    It 'logs a PC with no sound output at all, as a dry run on Windows Server finds it' {
        Set-StrictMode -Version 2.0
        Mock Get-AudioEndpoint { }
        Mock Get-SteamSpeakersDevice { }
        Mock Write-Log { }
        { Write-RenderEndpoint } | Should -Not -Throw
        Should -Invoke Write-Log -Times 1 -Exactly -ParameterFilter { $Message -like '*Sound outputs: none.*' }
        Test-ActiveRenderEndpoint -Endpoints (Get-AudioEndpoint) | Should -BeFalse
        @(Get-SteamSpeakersDevice).Count | Should -Be 0
    }
    It 'has the audio services start with Windows and run' {
        $ready = @(
            [pscustomobject]@{ Name = 'AudioEndpointBuilder'; StartType = 'Automatic'; Status = 'Running' },
            [pscustomobject]@{ Name = 'Audiosrv'; StartType = 'Automatic'; Status = 'Running' })
        Test-AudioServiceReady -Services $ready | Should -BeTrue
        # Windows Server's own state: manual and stopped.
        $server = @(
            [pscustomobject]@{ Name = 'AudioEndpointBuilder'; StartType = 'Manual'; Status = 'Stopped' },
            [pscustomobject]@{ Name = 'Audiosrv'; StartType = 'Manual'; Status = 'Stopped' })
        Test-AudioServiceReady -Services $server | Should -BeFalse
        Test-AudioServiceReady -Services @($ready[0]) | Should -BeFalse
        Test-AudioServiceReady -Services @($ready[0], [pscustomobject]@{ Name = 'Audiosrv'; StartType = 'Automatic'; Status = 'Stopped' }) | Should -BeFalse
    }
    It 'takes only the speakers out of Steam''s drivers, never its microphone' {
        $members = Get-SteamSpeakersMember -Driver $SteamSpeakers
        $members | Should -Be @(
            'drivers/Windows10/x64/SteamStreamingSpeakers.inf',
            'drivers/Windows10/x64/SteamStreamingSpeakers.sys',
            'drivers/Windows10/x64/steamstreamingspeakers.cat')
        ($members -join ' ') | Should -Not -Match 'Microphone'
        $SteamSpeakers.HardwareId | Should -BeExactly 'ROOT\SteamStreamingSpeakers'
    }
    It 'pins a SHA-256 for each of the driver''s files' {
        foreach ($hash in $SteamSpeakers.Files.Values) { $hash | Should -Match '^[0-9a-f]{64}$' }
        $SteamSpeakers.Files.Count | Should -Be 3
    }
    It 'installs files only with their pinned hashes' {
        $folder = Join-Path $TestDrive 'driver'
        New-Item -ItemType Directory -Path $folder -Force | Out-Null
        [IO.File]::WriteAllText((Join-Path $folder 'a.inf'), 'driver')
        $good = (Get-FileHash -LiteralPath (Join-Path $folder 'a.inf') -Algorithm SHA256).Hash.ToLowerInvariant()
        Test-PinnedFile -Folder $folder -Expected @{ 'a.inf' = $good } | Should -BeTrue
        Test-PinnedFile -Folder $folder -Expected @{ 'a.inf' = ('0' * 64) } | Should -BeFalse
        Test-PinnedFile -Folder $folder -Expected @{ 'a.inf' = $good; 'a.sys' = $good } | Should -BeFalse
    }
    It 'is a step of its own on the installer''s progress bar' {
        $PhaseCount | Should -Be 15
    }
}

