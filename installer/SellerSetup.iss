; SellerSetup.exe: a wizard around setup-seller.ps1, for a seller who would
; rather not open PowerShell. It asks for the passwords the script needs on
; one page, runs the script with the fixed defaults (Steam only, automatic
; logon, public streams, MoonlightWeb's page on this PC only), shows its
; progress step by step, and ends by opening the link of the seller page.
; Everything that changes the PC is done by the script.
;
; Built with Inno Setup 6.4 or later (https://jrsoftware.org/isinfo.php):
;   iscc /DAppVersion=1.0.0 /DMarketUrl=https://market.example installer\SellerSetup.iss

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef MarketUrl
  #define MarketUrl "https://playmeter.io"
#endif
#define OpsAccount "playmeter-ops"

[Setup]
AppId={{6E0B6C0B-6C5E-4C52-9D0C-7A2B1D5C7F11}
AppName=PlayMeter
AppVerName=PlayMeter seller setup {#AppVersion}
AppVersion={#AppVersion}
AppPublisher=PlayMeter
AppPublisherURL={#MarketUrl}
DefaultDirName={autopf}\PlayMeter\Setup
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
Uninstallable=no
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
WizardStyle=modern
WizardSizePercent=130
OutputDir=output
OutputBaseFilename=SellerSetup
Compression=lzma2
SolidCompression=yes
VersionInfoDescription=PlayMeter seller setup
VersionInfoProductName=PlayMeter

[Files]
Source: "..\setup-seller.ps1"; DestDir: "{app}"; Flags: ignoreversion

[Messages]
SetupAppTitle=PlayMeter seller setup
SetupWindowTitle=PlayMeter seller setup
WelcomeLabel1=Rent out this gaming PC on PlayMeter
WelcomeLabel2=Players rent this PC by the minute and play its Steam games in their browser; you are paid in ADA for every minute.%n%nThe NVIDIA driver must be installed already. Everything else (Node.js, Git, Steam, the ViGEmBus gamepad driver, the MoonlightWeb streaming server and the PlayMeter agent) is downloaded from its publisher, checked and installed.%n%nThe account you are logged in to becomes the players' account: it logs in when Windows starts and shows only Steam. You look after the PC from a separate maintenance account.%n%nIt takes 10 to 20 minutes and can be run again at any time.
FinishedHeadingLabel=This PC is set up
FinishedLabelNoIcons=One step is left: the seller page has opened in your browser. Connect your Cardano wallet there, set your price and sign. If it did not open, copy the link below into the browser that has your wallet. It works once.
FinishedLabel=One step is left: the seller page has opened in your browser. Connect your Cardano wallet there, set your price and sign. If it did not open, copy the link below into the browser that has your wallet. It works once.

[Run]
Filename: "{sys}\shutdown.exe"; Parameters: "/r /t 5"; Description: "Restart now (needed before the first rental)"; Flags: postinstall nowait skipifsilent runhidden; Check: RestartIsNeeded
Filename: "{sys}\notepad.exe"; Parameters: """{commonappdata}\kodesal\setup.log"""; Description: "Show the setup log"; Flags: postinstall nowait skipifsilent; Check: SetupFailed

[Code]
var
  PasswordPage: TInputQueryWizardPage;
  LogMemo: TNewMemo;
  LinkEdit: TNewEdit;
  CopyButton: TNewButton;
  QrImage: TBitmapImage;
  QrLabel: TNewStaticText;
  FoundLink: String;
  LastLine: String;
  ScriptResult: Integer;
  ScriptRan: Boolean;
  LinkOpened: Boolean;
  NeedOpsPassword: Boolean;
  NeedLogonPassword: Boolean;
  PhaseCount: Integer;

function SetEnvironmentVariable(lpName, lpValue: String): Boolean;
  external 'SetEnvironmentVariableW@kernel32.dll stdcall';
function LogonUser(lpszUsername, lpszDomain, lpszPassword: String; dwLogonType, dwLogonProvider: Integer; var phToken: THandle): Boolean;
  external 'LogonUserW@advapi32.dll stdcall setuponly';
function CloseHandle(hObject: THandle): Boolean;
  external 'CloseHandle@kernel32.dll stdcall setuponly';

const
  FIELD_OPS_PASSWORD = 0;
  FIELD_OPS_AGAIN = 1;
  FIELD_LOGON_PASSWORD = 2;
  LOGON32_LOGON_NETWORK = 3;
  ERROR_LOGON_FAILURE = 1326;
  WM_COPY = $0301;

{ The maintenance account exists already: no password is needed for it. }
function OpsAccountExists: Boolean;
var
  Code: Integer;
begin
  Result := Exec(ExpandConstant('{sys}\net.exe'), 'user {#OpsAccount}', '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
end;

{ Windows logs an account in by itself already, with its password stored:
  set by an earlier run for the players' account, which need not be the
  account this setup runs in now (a later run from the maintenance account). }
function AutoLogonIsSet: Boolean;
var
  Value: String;
begin
  Result := False;
  if not (RegQueryStringValue(HKLM64, 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon', 'AutoAdminLogon', Value) and (Value = '1')) then
    exit;
  Result := RegQueryStringValue(HKLM64, 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon', 'DefaultPassword', Value) and (Value <> '');
end;

procedure CopyLink(Sender: TObject);
begin
  LinkEdit.SelStart := 0;
  LinkEdit.SelLength := Length(LinkEdit.Text);
  SendMessage(LinkEdit.Handle, WM_COPY, 0, 0);
  CopyButton.Caption := 'Copied';
end;

procedure InitializeWizard;
var
  User: String;
begin
  User := GetUserNameString;
  NeedOpsPassword := not OpsAccountExists;
  NeedLogonPassword := not AutoLogonIsSet;

  PasswordPage := CreateInputQueryPage(wpWelcome,
    'Passwords', 'Two passwords, handed straight to Windows',
    'Maintenance account: the players'' account shows only Steam, so you look after this PC from a separate administrator account, {#OpsAccount} (sign in to it, e.g. over Remote Desktop). Choose its password: 8+ characters with upper- and lower-case letters and a digit.' + #13#10
    + 'Automatic logon: Windows logs ' + User + ' in by itself at start, so there is always a screen to stream. It needs the password of ' + User + ', the account you are in now, and keeps it in its own settings; this setup keeps no copy.');
  PasswordPage.Add('New password for {#OpsAccount}:', True);
  PasswordPage.Add('The same password again:', True);
  PasswordPage.Add('Password of ' + User + ':', True);
  if not NeedOpsPassword then
  begin
    PasswordPage.PromptLabels[FIELD_OPS_PASSWORD].Caption := '{#OpsAccount} exists already: no password needed.';
    PasswordPage.Edits[FIELD_OPS_PASSWORD].Enabled := False;
    PasswordPage.PromptLabels[FIELD_OPS_AGAIN].Visible := False;
    PasswordPage.Edits[FIELD_OPS_AGAIN].Visible := False;
  end;
  if not NeedLogonPassword then
  begin
    PasswordPage.PromptLabels[FIELD_LOGON_PASSWORD].Caption := 'Automatic logon is set already: no password needed.';
    PasswordPage.Edits[FIELD_LOGON_PASSWORD].Enabled := False;
  end;

  LogMemo := TNewMemo.Create(WizardForm);
  LogMemo.Parent := WizardForm.InstallingPage;
  LogMemo.Left := 0;
  LogMemo.Top := WizardForm.ProgressGauge.Top + WizardForm.ProgressGauge.Height + ScaleY(12);
  LogMemo.Width := WizardForm.InstallingPage.ClientWidth;
  LogMemo.Height := WizardForm.InstallingPage.ClientHeight - LogMemo.Top;
  LogMemo.ReadOnly := True;
  LogMemo.ScrollBars := ssVertical;
  LogMemo.WordWrap := False;

  { The link as a QR code, on the right of the last page, for a wallet on
    another device. The text beside it is narrowed to make room. }
  QrImage := TBitmapImage.Create(WizardForm);
  QrImage.Parent := WizardForm.FinishedPage;
  QrImage.Width := ScaleX(150);
  QrImage.Height := ScaleX(150);
  QrImage.Stretch := True;
  QrImage.Left := WizardForm.FinishedLabel.Left + WizardForm.FinishedLabel.Width - QrImage.Width;
  QrImage.Top := WizardForm.FinishedLabel.Top;
  QrImage.Visible := False;

  QrLabel := TNewStaticText.Create(WizardForm);
  QrLabel.Parent := WizardForm.FinishedPage;
  QrLabel.AutoSize := False;
  QrLabel.WordWrap := True;
  QrLabel.Left := QrImage.Left;
  QrLabel.Width := QrImage.Width;
  QrLabel.Top := QrImage.Top + QrImage.Height + ScaleY(4);
  QrLabel.Height := ScaleY(32);
  QrLabel.Caption := 'Open it on the device where your wallet is.';
  QrLabel.Visible := False;

  { The link of the seller page, at the foot of the last page, with a button that copies it. }
  CopyButton := TNewButton.Create(WizardForm);
  CopyButton.Parent := WizardForm.FinishedPage;
  CopyButton.Caption := 'Copy';
  CopyButton.Width := ScaleX(80);
  CopyButton.Height := ScaleY(24);
  CopyButton.Left := WizardForm.FinishedLabel.Left + WizardForm.FinishedLabel.Width - CopyButton.Width;
  CopyButton.Top := WizardForm.FinishedPage.ClientHeight - CopyButton.Height - ScaleY(12);
  CopyButton.OnClick := @CopyLink;
  CopyButton.Visible := False;

  LinkEdit := TNewEdit.Create(WizardForm);
  LinkEdit.Parent := WizardForm.FinishedPage;
  LinkEdit.Left := WizardForm.FinishedLabel.Left;
  LinkEdit.Width := WizardForm.FinishedLabel.Width - CopyButton.Width - ScaleX(8);
  LinkEdit.Top := CopyButton.Top + (CopyButton.Height - LinkEdit.Height) div 2;
  LinkEdit.ReadOnly := True;
  LinkEdit.Visible := False;
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := (PageID = PasswordPage.ID) and not NeedOpsPassword and not NeedLogonPassword;
end;

function HasDigit(const Value: String): Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to Length(Value) do
    if (Value[I] >= '0') and (Value[I] <= '9') then
      Result := True;
end;

{ False only when Windows says outright that the password is wrong: a logon
  refused for any other reason is left to the script to find out. }
function LogonPasswordIsWrong(const Password: String): Boolean;
var
  Token: THandle;
begin
  Result := False;
  Token := 0;
  if LogonUser(GetUserNameString, '.', Password, LOGON32_LOGON_NETWORK, 0, Token) then
    CloseHandle(Token)
  else
    Result := (DLLGetLastError = ERROR_LOGON_FAILURE);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Password: String;
begin
  Result := True;
  if CurPageID <> PasswordPage.ID then
    exit;
  if NeedOpsPassword then
  begin
    Password := PasswordPage.Values[FIELD_OPS_PASSWORD];
    if (Length(Password) < 8) or (Uppercase(Password) = Password) or (Lowercase(Password) = Password) or not HasDigit(Password) then
    begin
      MsgBox('The password for {#OpsAccount} needs 8 characters or more, with upper- and lower-case letters and a digit.', mbError, MB_OK);
      Result := False;
      exit;
    end;
    if Password <> PasswordPage.Values[FIELD_OPS_AGAIN] then
    begin
      MsgBox('The two passwords for {#OpsAccount} are not the same.', mbError, MB_OK);
      Result := False;
      exit;
    end;
  end;
  if NeedLogonPassword then
  begin
    Password := PasswordPage.Values[FIELD_LOGON_PASSWORD];
    if Password = '' then
    begin
      MsgBox('For the automatic logon, Windows needs the password of ' + GetUserNameString + ', the account you are logged in to.', mbError, MB_OK);
      Result := False;
    end
    else if LogonPasswordIsWrong(Password) then
    begin
      MsgBox('That is not the password of ' + GetUserNameString + '.', mbError, MB_OK);
      Result := False;
    end;
  end;
end;

{ Lines of the script that start a step read "<time>  ==> [3/14] Git for Windows". }
procedure ShowPhase(const S: String);
var
  Start, Slash, Close, Number, Total: Integer;
  Rest: String;
begin
  Start := Pos('==> [', S);
  if Start = 0 then
    exit;
  Rest := Copy(S, Start + 5, Length(S));
  Slash := Pos('/', Rest);
  Close := Pos(']', Rest);
  if (Slash = 0) or (Close < Slash) then
    exit;
  Number := StrToIntDef(Copy(Rest, 1, Slash - 1), 0);
  Total := StrToIntDef(Copy(Rest, Slash + 1, Close - Slash - 1), 0);
  if (Number <= 0) or (Total <= 0) then
    exit;
  PhaseCount := Total;
  WizardForm.ProgressGauge.Max := Total;
  WizardForm.ProgressGauge.Position := Number - 1;
  WizardForm.StatusLabel.Caption := Format('Step %d of %d: %s', [Number, Total, Trim(Copy(Rest, Close + 1, Length(Rest)))]);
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
  ShowPhase(S);
  LogMemo.SelStart := Length(LogMemo.Text);
  LogMemo.Update;
end;

function ScriptParameters: String;
begin
  { Everything else is the script's default: Steam only, automatic logon,
    public streams, MoonlightWeb's page on this PC only, maintenance account
    {#OpsAccount}. }
  Result := '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\setup-seller.ps1') + '"'
    + ' -NonInteractive'
    + ' -BackendUrl "{#MarketUrl}"'
    + ' -AdminUser "{#OpsAccount}"';
end;

procedure RunScript;
begin
  FoundLink := '';
  LastLine := '';
  ScriptResult := -1;
  { Passwords go to the script in its environment, never on its command line. }
  if NeedOpsPassword then
    SetEnvironmentVariable('KODESAL_ADMIN_PASSWORD', PasswordPage.Values[FIELD_OPS_PASSWORD]);
  if NeedLogonPassword then
    SetEnvironmentVariable('KODESAL_AUTOLOGON_PASSWORD', PasswordPage.Values[FIELD_LOGON_PASSWORD]);
  try
    WizardForm.StatusLabel.Caption := 'Setting up this PC. This takes 10 to 20 minutes.';
    WizardForm.ProgressGauge.Min := 0;
    WizardForm.ProgressGauge.Position := 0;
    try
      { No window of its own: everything it says is shown here. }
      ExecAndLogOutput(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), ScriptParameters, '',
        SW_HIDE, ewWaitUntilTerminated, ScriptResult, @ScriptSays);
    except
      LastLine := GetExceptionMessage;
      LogMemo.Lines.Add(LastLine);
    end;
  finally
    SetEnvironmentVariable('KODESAL_ADMIN_PASSWORD', '');
    SetEnvironmentVariable('KODESAL_AUTOLOGON_PASSWORD', '');
  end;
  if PhaseCount > 0 then
    WizardForm.ProgressGauge.Position := WizardForm.ProgressGauge.Max;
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

procedure OpenLink;
var
  Code: Integer;
begin
  if LinkOpened then
    exit;
  LinkOpened := True;
  { In the browser of the person logged in, not as the elevated setup. }
  ShellExecAsOriginalUser('open', FoundLink, '', '', SW_SHOWNORMAL, ewNoWait, Code);
end;

{ The agent drew the link as a QR code into the setup's own folder, which
  only administrators can read. Shown once, then deleted: it is as secret as
  the link. The text and the boxes under it move aside to make room. }
procedure ShowQrCode;
var
  Path: String;
begin
  Path := ExpandConstant('{commonappdata}\kodesal\onboard-qr.bmp');
  if not FileExists(Path) then
    exit;
  try
    QrImage.Bitmap.LoadFromFile(Path);
    QrImage.Visible := True;
    QrLabel.Visible := True;
    WizardForm.FinishedLabel.Width := QrImage.Left - WizardForm.FinishedLabel.Left - ScaleX(12);
    WizardForm.AdjustLabelHeight(WizardForm.FinishedLabel);
    WizardForm.RunList.Top := WizardForm.FinishedLabel.Top + WizardForm.FinishedLabel.Height + ScaleY(12);
    WizardForm.RunList.Width := WizardForm.FinishedLabel.Width;
  except
    Log('The QR code of the link could not be shown: ' + GetExceptionMessage);
  end;
  DeleteFile(Path);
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
    CopyButton.Visible := True;
    ShowQrCode;
    OpenLink;
  end
  else
    WizardForm.FinishedLabel.Caption := 'This PC already has a seller, or the marketplace could not be reached to make the link of the seller page. The agent runs in the background either way; its log is in C:\ProgramData\kodesal.';
end;
