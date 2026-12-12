; SellerSetup.exe: a wizard around setup-seller.ps1, for a seller who would
; rather not open PowerShell. It asks for nothing: it runs the script with the
; fixed defaults (the account playmeter-play for buyers, Steam only for it,
; automatic logon, public streams, MoonlightWeb's page on this PC only), shows
; its progress step by step, and ends with the link of the seller page as
; text and as a QR code. Everything that changes the PC is done by the script.
;
; Built with Inno Setup 6.4 or later (https://jrsoftware.org/isinfo.php):
;   iscc /DAppVersion=1.0.0 /DMarketUrl=https://market.example installer\SellerSetup.iss

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef MarketUrl
  #define MarketUrl "https://playmeter.io"
#endif
#define PlayAccount "playmeter-play"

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
WelcomeLabel2=Players rent this PC by the minute and play its Steam games in their browser; you are paid in ADA for every minute.%n%nThe NVIDIA driver must be installed already. Everything else (Node.js, Git, Steam, the ViGEmBus gamepad driver, the MoonlightWeb streaming server and the PlayMeter agent) is downloaded from its publisher, checked and installed.%n%nPlayers never use your account. The setup makes one for them, {#PlayAccount}, without administrator rights: Windows logs it in at start and it shows only Steam. Your own account stays as it is, and you look after the PC from it.%n%nIt takes 10 to 20 minutes and can be run again at any time.
FinishedHeadingLabel=This PC is set up
FinishedLabelNoIcons=One step is left: open the seller page (link below, works once) where your Cardano wallet is, set your price and sign.%n%nAfter the restart Windows logs {#PlayAccount} in and shows Steam. To use the PC yourself: pause it under "My machines", then switch user (Ctrl+Alt+Del) to your own account.
FinishedLabel=One step is left: open the seller page (link below, works once) where your Cardano wallet is, set your price and sign.%n%nAfter the restart Windows logs {#PlayAccount} in and shows Steam. To use the PC yourself: pause it under "My machines", then switch user (Ctrl+Alt+Del) to your own account.

[Run]
Filename: "{sys}\shutdown.exe"; Parameters: "/r /t 5"; Description: "Restart now (needed before the first rental)"; Flags: postinstall nowait skipifsilent runhidden; Check: RestartIsNeeded
Filename: "{sys}\notepad.exe"; Parameters: """{commonappdata}\kodesal\setup.log"""; Description: "Show the setup log"; Flags: postinstall nowait skipifsilent; Check: SetupFailed

[Code]
var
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
  PhaseCount: Integer;

const
  WM_COPY = $0301;

procedure CopyLink(Sender: TObject);
begin
  LinkEdit.SelStart := 0;
  LinkEdit.SelLength := Length(LinkEdit.Text);
  SendMessage(LinkEdit.Handle, WM_COPY, 0, 0);
  CopyButton.Caption := 'Copied';
end;

procedure InitializeWizard;
begin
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
  { Everything else is the script's default: the account {#PlayAccount} for
    players, Steam only, automatic logon, public streams, MoonlightWeb's page
    on this PC only. }
  Result := '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\setup-seller.ps1') + '"'
    + ' -NonInteractive'
    + ' -BackendUrl "{#MarketUrl}"';
end;

procedure RunScript;
begin
  FoundLink := '';
  LastLine := '';
  ScriptResult := -1;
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
    WizardForm.FinishedLabel.Caption := 'This PC already has a seller, or the marketplace could not be reached to make the link of the seller page. The agent runs in the background either way; its log is in C:\ProgramData\kodesal.' + #13#10#13#10
      + 'To use the PC yourself: pause it under "My machines", then switch user (Ctrl+Alt+Del) to your own account.';
end;
