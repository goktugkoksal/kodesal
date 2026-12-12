; SellerSetup.exe: a wizard around setup-seller.ps1, for a seller who would
; rather not open PowerShell. It asks for the settings, runs the script with
; them, shows what the script logs while it works, and ends with the link of
; the seller page. Everything that changes the PC is done by the script.
;
; Built with Inno Setup 6.4 or later (https://jrsoftware.org/isinfo.php):
;   iscc /DAppVersion=1.0.0 /DMarketUrl=https://market.example installer\SellerSetup.iss

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef MarketUrl
  #define MarketUrl "http://localhost:3000"
#endif

[Setup]
AppId={{6E0B6C0B-6C5E-4C52-9D0C-7A2B1D5C7F11}
AppName=Virtual Internet Cafe: seller setup
AppVersion={#AppVersion}
AppPublisher=kodesal
DefaultDirName={autopf}\Kodesal\Setup
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
Uninstallable=no
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
WizardStyle=modern
OutputDir=output
OutputBaseFilename=SellerSetup
Compression=lzma2
SolidCompression=yes

[Files]
Source: "..\setup-seller.ps1"; DestDir: "{app}"; Flags: ignoreversion

[Messages]
WelcomeLabel1=Rent out this gaming PC
WelcomeLabel2=This sets the PC up as a station of the Virtual Internet Cafe: people rent it by the minute and play its games from their browser, and you are paid in ADA for every minute they play.%n%nIt installs the streaming software (MoonlightWeb), Node.js and Git if they are missing, and a small agent that runs in the background and lets paying players in.%n%nRun it while logged in to the Windows account players will use. It takes a few minutes and can be run again at any time.
FinishedHeadingLabel=This PC is set up
FinishedLabelNoIcons=One step is left: open the seller page in the browser that has your Cardano wallet, set your price and sign. The link is below; it works once.
FinishedLabel=One step is left: open the seller page in the browser that has your Cardano wallet, set your price and sign. The link is below; it works once.

[Run]
Filename: "{code:SellerLink}"; Description: "Open the seller page"; Flags: postinstall shellexec nowait skipifsilent; Check: HasSellerLink
Filename: "{sys}\shutdown.exe"; Parameters: "/r /t 5"; Description: "Restart now (needed before the first rental)"; Flags: postinstall nowait skipifsilent unchecked runhidden; Check: RestartIsNeeded
Filename: "{sys}\notepad.exe"; Parameters: """{commonappdata}\kodesal\setup.log"""; Description: "Show the setup log"; Flags: postinstall nowait skipifsilent; Check: SetupFailed

[Code]
var
  AddressPage: TInputQueryWizardPage;
  OptionsPage: TInputOptionWizardPage;
  AccountsPage: TInputQueryWizardPage;
  LogMemo: TNewMemo;
  LinkEdit: TNewEdit;
  FoundLink: String;
  LastLine: String;
  ScriptResult: Integer;
  ScriptRan: Boolean;

function SetEnvironmentVariable(lpName, lpValue: String): Boolean;
  external 'SetEnvironmentVariableW@kernel32.dll stdcall';

const
  OPTION_STEAM = 0;
  OPTION_LOGON = 1;
  OPTION_TAILSCALE = 2;
  OPTION_PUBLIC = 3;
  FIELD_ADMIN_NAME = 0;
  FIELD_ADMIN_PASSWORD = 1;
  FIELD_LOGON_PASSWORD = 2;

procedure InitializeWizard;
begin
  AddressPage := CreateInputQueryPage(wpWelcome,
    'Where things are', 'The marketplace, and how players reach this PC',
    'The marketplace is the website where your PC is listed. Leave the play address empty: players then come in through MoonlightWeb''s public address, with nothing to forward. Fill it in only to have them use an address of your own, for example a VPN address of this PC.');
  AddressPage.Add('Marketplace address:', False);
  AddressPage.Add('Play address of this PC (optional, https://...):', False);
  AddressPage.Values[0] := '{#MarketUrl}';
  AddressPage.Values[1] := '';

  OptionsPage := CreateInputOptionPage(AddressPage.ID,
    'How this PC is rented out', 'Pick what fits this PC',
    'All of these can be changed later by running this setup again.',
    False, False);
  OptionsPage.Add('Steam only: players get Steam Big Picture and nothing else (no desktop), and are signed out of Steam when their time ends');
  OptionsPage.Add('Log in automatically when Windows starts (for a PC nobody sits at)');
  OptionsPage.Add('Tailscale only: MoonlightWeb''s page and ports can be reached from Tailscale addresses only');
  OptionsPage.Add('Public streams: open the stream''s UDP ports (and nothing else) to the internet, so that players on mobile networks connect');

  AccountsPage := CreateInputQueryPage(OptionsPage.ID,
    'Accounts', 'Passwords are passed to Windows and stored nowhere else',
    'With "Steam only" the players'' account has no desktop, so you look after the PC from a separate administrator account: name it here and it is created. For logging in automatically, Windows needs the password of the account you are logged in to now.');
  AccountsPage.Add('Administrator account for you (for example cafe-admin):', False);
  AccountsPage.Add('Password for that account, if it is new (8 characters or more):', True);
  AccountsPage.Add('Password of the account you are logged in to (for automatic login):', True);

  LogMemo := TNewMemo.Create(WizardForm);
  LogMemo.Parent := WizardForm.InstallingPage;
  LogMemo.Left := 0;
  LogMemo.Top := WizardForm.ProgressGauge.Top + WizardForm.ProgressGauge.Height + ScaleY(12);
  LogMemo.Width := WizardForm.InstallingPage.ClientWidth;
  LogMemo.Height := WizardForm.InstallingPage.ClientHeight - LogMemo.Top;
  LogMemo.ReadOnly := True;
  LogMemo.ScrollBars := ssVertical;
  LogMemo.WordWrap := False;

  LinkEdit := TNewEdit.Create(WizardForm);
  LinkEdit.Parent := WizardForm.FinishedPage;
  LinkEdit.Left := WizardForm.FinishedLabel.Left;
  LinkEdit.Width := WizardForm.FinishedLabel.Width;
  { At the foot of the page, clear of the check boxes under the text. }
  LinkEdit.Top := WizardForm.FinishedPage.ClientHeight - LinkEdit.Height - ScaleY(12);
  LinkEdit.ReadOnly := True;
  LinkEdit.Visible := False;
end;

function IsAddress(const Value: String): Boolean;
begin
  Result := ((Pos('http://', Value) = 1) or (Pos('https://', Value) = 1))
    and (Length(Value) > 10) and (Pos(' ', Value) = 0) and (Pos('"', Value) = 0);
end;

function IsAccountName(const Value: String): Boolean;
begin
  Result := (Value <> '') and (Length(Value) <= 20) and (Pos(' ', Value) = 0)
    and (Pos('"', Value) = 0) and (Pos('\', Value) = 0) and (Pos('/', Value) = 0);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  AdminName: String;
begin
  Result := True;
  if CurPageID = AddressPage.ID then
  begin
    if not IsAddress(Trim(AddressPage.Values[0])) then
    begin
      MsgBox('The marketplace address starts with http:// or https://.', mbError, MB_OK);
      Result := False;
    end
    else if (Trim(AddressPage.Values[1]) <> '') and not IsAddress(Trim(AddressPage.Values[1])) then
    begin
      MsgBox('The play address is this PC''s own address, starting with https://, for example https://100.64.0.9. Leave it empty to use MoonlightWeb''s public address.', mbError, MB_OK);
      Result := False;
    end;
  end
  else if CurPageID = AccountsPage.ID then
  begin
    AdminName := Trim(AccountsPage.Values[FIELD_ADMIN_NAME]);
    if OptionsPage.Values[OPTION_STEAM] and (AdminName = '') then
    begin
      MsgBox('With "Steam only" the players'' account has no desktop. Name an administrator account for yourself.', mbError, MB_OK);
      Result := False;
    end
    else if (AdminName <> '') and not IsAccountName(AdminName) then
    begin
      MsgBox('An account name is at most 20 characters, without spaces, quotes or slashes.', mbError, MB_OK);
      Result := False;
    end
    else if (AccountsPage.Values[FIELD_ADMIN_PASSWORD] <> '') and (Length(AccountsPage.Values[FIELD_ADMIN_PASSWORD]) < 8) then
    begin
      MsgBox('The administrator password needs 8 characters or more.', mbError, MB_OK);
      Result := False;
    end
    else if OptionsPage.Values[OPTION_LOGON] and (AccountsPage.Values[FIELD_LOGON_PASSWORD] = '') then
    begin
      MsgBox('To log in automatically, Windows needs the password of the account you are logged in to.', mbError, MB_OK);
      Result := False;
    end;
  end;
end;

procedure ScriptSays(const S: String; const Error, FirstLine: Boolean);
var
  Start: Integer;
begin
  LogMemo.Lines.Add(S);
  if Trim(S) <> '' then
    LastLine := Trim(S);
  { The link of the seller page: kept for the last page, written to no file. }
  Start := Pos('http', S);
  if (Start > 0) and (Pos('/sell/', S) > Start) and (Pos('#', S) > Start) then
    FoundLink := Trim(Copy(S, Start, Length(S)));
  WizardForm.StatusLabel.Caption := Copy(Trim(S), 1, 120);
  LogMemo.Update;
end;

function ScriptParameters: String;
var
  AdminName: String;
begin
  Result := '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\setup-seller.ps1') + '"'
    + ' -NonInteractive'
    + ' -BackendUrl "' + Trim(AddressPage.Values[0]) + '"';
  if Trim(AddressPage.Values[1]) <> '' then
    Result := Result + ' -PublicPlayUrl "' + Trim(AddressPage.Values[1]) + '"';
  if OptionsPage.Values[OPTION_STEAM] then
    Result := Result + ' -SteamOnly';
  if OptionsPage.Values[OPTION_LOGON] then
    Result := Result + ' -AutoLogon';
  if OptionsPage.Values[OPTION_TAILSCALE] then
    Result := Result + ' -TailscaleOnly';
  if OptionsPage.Values[OPTION_PUBLIC] then
    Result := Result + ' -PublicStreams';
  AdminName := Trim(AccountsPage.Values[FIELD_ADMIN_NAME]);
  if AdminName <> '' then
    Result := Result + ' -AdminUser "' + AdminName + '"';
end;

procedure RunScript;
begin
  FoundLink := '';
  LastLine := '';
  ScriptResult := -1;
  { Passwords go to the script in its environment, never on its command line. }
  SetEnvironmentVariable('KODESAL_ADMIN_PASSWORD', AccountsPage.Values[FIELD_ADMIN_PASSWORD]);
  SetEnvironmentVariable('KODESAL_AUTOLOGON_PASSWORD', AccountsPage.Values[FIELD_LOGON_PASSWORD]);
  try
    WizardForm.StatusLabel.Caption := 'Setting up this PC. This takes a few minutes.';
    try
      ExecAndLogOutput(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), ScriptParameters, '',
        SW_SHOWNORMAL, ewWaitUntilTerminated, ScriptResult, @ScriptSays);
    except
      LastLine := GetExceptionMessage;
      LogMemo.Lines.Add(LastLine);
    end;
  finally
    SetEnvironmentVariable('KODESAL_ADMIN_PASSWORD', '');
    SetEnvironmentVariable('KODESAL_AUTOLOGON_PASSWORD', '');
  end;
  ScriptRan := True;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
    RunScript;
end;

function SetupFailed: Boolean;
begin
  { 3010: done, and Windows must be restarted. }
  Result := ScriptRan and (ScriptResult <> 0) and (ScriptResult <> 3010);
end;

function RestartIsNeeded: Boolean;
begin
  Result := ScriptRan and (ScriptResult = 3010);
end;

function HasSellerLink: Boolean;
begin
  Result := (FoundLink <> '') and not SetupFailed;
end;

function SellerLink(Param: String): String;
begin
  Result := FoundLink;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if CurPageID <> wpFinished then
    exit;
  if SetupFailed then
  begin
    WizardForm.FinishedHeadingLabel.Caption := 'Setup did not finish';
    WizardForm.FinishedLabel.Caption := 'It stopped with: ' + LastLine + #13#10#13#10
      + 'Nothing is lost: fix that and run this setup again. It picks up where it stopped.';
  end
  else if FoundLink <> '' then
  begin
    LinkEdit.Text := FoundLink;
    LinkEdit.Visible := True;
  end
  else
    WizardForm.FinishedLabel.Caption := 'This PC already has a seller, or the marketplace could not be reached to make the link of the seller page. The agent runs in the background either way; its log is in C:\ProgramData\kodesal.';
end;
