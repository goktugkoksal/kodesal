# Tests of setup-seller.ps1's own rules, the parts that decide something
# without touching the PC. Run on Windows with Pester 5:
#   Invoke-Pester tests\setup-seller.Tests.ps1

BeforeAll {
    # Dot-sourced, the script only defines its functions and settings.
    . (Join-Path $PSScriptRoot '..\setup-seller.ps1')
}

Describe 'the built-in Administrator' {
    It 'is known by the relative id 500, on any machine' {
        Test-BuiltInAdministratorSid -Sid 'S-1-5-21-1004336348-1177238915-682003330-500' | Should -BeTrue
    }
    It 'is not another account, an administrator or not' {
        Test-BuiltInAdministratorSid -Sid 'S-1-5-21-1004336348-1177238915-682003330-1001' | Should -BeFalse
        Test-BuiltInAdministratorSid -Sid 'S-1-5-32-544' | Should -BeFalse
        Test-BuiltInAdministratorSid -Sid 'S-1-5-21-1-2-3-5000' | Should -BeFalse
    }
    It 'gets Admin Approval Mode with a password prompt' {
        $values = Get-UacPolicyValues
        $values.EnableLUA | Should -Be 1
        $values.FilterAdministratorToken | Should -Be 1
        $values.ConsentPromptBehaviorAdmin | Should -Be 1
        $values.Count | Should -Be 3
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
    It 'gets Steam Big Picture as its shell, started again whenever it exits' {
        $text = Get-SteamShellScript -SteamExe 'C:\Program Files (x86)\Steam\steam.exe'
        $text | Should -Match 'Do\r\n'
        $text | Should -Match 'Loop\r\n$'
        $text | Should -BeLike '*shell.Run """C:\Program Files (x86)\Steam\steam.exe"" -bigpicture", 1, True*'
        Get-SteamShellCommand -ScriptPath 'C:\Program Files\Kodesal\steam-shell.vbs' |
            Should -BeExactly 'wscript.exe "C:\Program Files\Kodesal\steam-shell.vbs"'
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

Describe 'the firewall rules for Tailscale only' {
    It 'open the page''s port and the stream''s ports, nothing else' {
        $specs = Get-FirewallRuleSpecs -HttpsPort 8443
        $specs.Count | Should -Be 2
        ($specs | Where-Object { $_.Protocol -eq 'TCP' }).Ports | Should -Be @('8443')
        ($specs | Where-Object { $_.Protocol -eq 'UDP' }).Ports | Should -Be @('48550-48573', '3478-3481')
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
