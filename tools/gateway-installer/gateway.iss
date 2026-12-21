; LogiPulse Gateway installer (Inno Setup 6.3 or later). Built by tools/gateway-installer/build.ts, which passes
;   /DAppVersion=<x.y.z> /DStageDir=<folder with node\, app\, LogiPulseGateway.exe/.xml, licences\>
;
; Installs the gateway as the Windows service "LogiPulseGateway" (WinSW, account NT AUTHORITY\LocalService):
;   Program Files\LogiPulse Gateway\   node\node.exe, app\gateway.mjs, LogiPulseGateway.exe/.xml, port.txt
;   ProgramData\LogiPulse Gateway\     pairing + PLC passwords (gateway.json), buffer, OPC UA certificates, logs
; The data folder is readable by SYSTEM, Administrators and the service only: it holds the PLC passwords.
;
;   ProgramData\LogiPulse Gateway\proxy.json  the proxy to LogiPulse, if the plant network needs one (v0.22)
;
; Silent install: LogiPulseGateway-Setup-<v>.exe /VERYSILENT /SUPPRESSMSGBOXES [/PORT=8088]
;   [/PROXY=http://proxy.plant.local:8080] [/NOPROXY=.plant.local]   (/PROXY=none removes a saved proxy)
; After installing, pair on http://127.0.0.1:<port>/ (or run the launcher downloaded from LogiPulse: Online -> Start
; gateway, which opens that page with the pairing code filled in).

#ifndef AppVersion
  #error Build with tools/gateway-installer/build.ts (AppVersion is missing)
#endif
#ifndef StageDir
  #error Build with tools/gateway-installer/build.ts (StageDir is missing)
#endif

#define AppName "LogiPulse Gateway"
#define ServiceId "LogiPulseGateway"
#define DataDirName "LogiPulse Gateway"
#define DefaultPort "8088"

[Setup]
AppId={{6E1F4C2A-9B7D-4C1E-8A53-2F0D7B9E4A61}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher=LogiPulse AB
VersionInfoVersion={#AppVersion}
DefaultDirName={autopf}\{#AppName}
DisableDirPage=yes
DisableProgramGroupPage=yes
DefaultGroupName={#AppName}
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
OutputBaseFilename=LogiPulseGateway-Setup-{#AppVersion}
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName={#AppName}
UninstallDisplayIcon={app}\node\node.exe
CloseApplications=no
SetupLogging=yes

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "{#StageDir}\node\*"; DestDir: "{app}\node"; Flags: ignoreversion recursesubdirs
Source: "{#StageDir}\app\*"; DestDir: "{app}\app"; Flags: ignoreversion recursesubdirs
Source: "{#StageDir}\licences\*"; DestDir: "{app}\licences"; Flags: ignoreversion recursesubdirs
Source: "{#StageDir}\LogiPulseGateway.exe"; DestDir: "{app}"; Flags: ignoreversion
; the port placeholder is filled in after copying (see CurStepChanged)
Source: "{#StageDir}\LogiPulseGateway.xml"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\LogiPulse Gateway status page"; Filename: "{app}\status-page.url"
Name: "{group}\LogiPulse Gateway logs"; Filename: "{commonappdata}\{#DataDirName}\logs"

[UninstallDelete]
Type: files; Name: "{app}\port.txt"
Type: files; Name: "{app}\status-page.url"
Type: files; Name: "{app}\LogiPulseGateway.wrapper.log"

[Code]
var
  PortPage: TInputQueryWizardPage;
  ProxyPage: TInputQueryWizardPage;

function DataDir(): String;
begin
  Result := ExpandConstant('{commonappdata}\{#DataDirName}');
end;

function ServiceExe(): String;
begin
  Result := ExpandConstant('{app}\{#ServiceId}.exe');
end;

function ServiceInstalled(): Boolean;
var
  Code: Integer;
begin
  Result := Exec(ExpandConstant('{sys}\sc.exe'), 'query {#ServiceId}', '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
end;

{ Runs a program and logs the result; returns True on exit code 0. }
function RunLogged(const Exe, Params: String): Boolean;
var
  Code: Integer;
begin
  Result := Exec(Exe, Params, '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
  Log(Format('%s %s -> %d', [Exe, Params, Code]));
end;

function SavedPort(): String;
var
  S: AnsiString;
begin
  Result := '{#DefaultPort}';
  if LoadStringFromFile(ExpandConstant('{autopf}\{#AppName}\port.txt'), S) then
    if StrToIntDef(Trim(String(S)), 0) > 0 then
      Result := Trim(String(S));
end;

function ChosenPort(): String;
begin
  Result := Trim(PortPage.Values[0]);
end;

function ProxyFile(): String;
begin
  Result := DataDir() + '\proxy.json';
end;

{ JSON string escaping for the two values we write (and back). }
function JsonEscape(const V: String): String;
begin
  Result := V;
  StringChangeEx(Result, '\', '\\', True);
  StringChangeEx(Result, '"', '\"', True);
end;

function JsonUnescape(const V: String): String;
begin
  Result := V;
  StringChangeEx(Result, '\\', #1, True);
  StringChangeEx(Result, '\"', '"', True);
  StringChangeEx(Result, #1, '\', True);
end;

{ The value of "Key": "..." in proxy.json as this installer writes it (one key per line), or ''. }
function SavedProxyValue(const Key: String): String;
var
  Lines: TArrayOfString;
  I, P: Integer;
  L, Tag: String;
begin
  Result := '';
  if not LoadStringsFromFile(ProxyFile(), Lines) then exit;
  Tag := '"' + Key + '": "';
  for I := 0 to GetArrayLength(Lines) - 1 do
  begin
    L := Trim(Lines[I]);
    P := Pos(Tag, L);
    if P > 0 then
    begin
      L := Copy(L, P + Length(Tag), Length(L));
      if (Length(L) > 0) and (L[Length(L)] = ',') then L := Copy(L, 1, Length(L) - 1);
      if (Length(L) > 0) and (L[Length(L)] = '"') then L := Copy(L, 1, Length(L) - 1);
      Result := JsonUnescape(L);
      exit;
    end;
  end;
end;

{ /NAME=value from the command line, else Default. }
function CmdParam(const Name, Default: String): String;
var
  I: Integer;
  Tag: String;
begin
  Result := Default;
  Tag := '/' + Uppercase(Name) + '=';
  for I := 1 to ParamCount do
    if Pos(Tag, Uppercase(ParamStr(I))) = 1 then
      Result := Copy(ParamStr(I), Length(Tag) + 1, Length(ParamStr(I)));
end;

function ChosenProxy(): String;
begin
  Result := Trim(ProxyPage.Values[0]);
  if CompareText(Result, 'none') = 0 then Result := '';
end;

function ChosenNoProxy(): String;
begin
  Result := Trim(ProxyPage.Values[1]);
end;

procedure InitializeWizard();
begin
  PortPage := CreateInputQueryPage(wpWelcome,
    'Status page', 'The gateway''s local page (this PC only)',
    'The gateway shows its status, the pairing and the PLC passwords on a page that only this PC can open ' +
    '(http://127.0.0.1:<port>/). Keep 8088 unless another program uses it.');
  PortPage.Add('Port:', False);
  PortPage.Values[0] := ExpandConstant('{param:PORT|' + SavedPort() + '}');

  ProxyPage := CreateInputQueryPage(PortPage.ID,
    'Proxy (optional)', 'Only if this network reaches the internet through a proxy',
    'Leave empty if the PC reaches the internet directly. Otherwise enter the proxy IT gave you, for example ' +
    'http://proxy.plant.local:8080, or http://user:password@proxy.plant.local:8080 if it needs a login. ' +
    'It is used only for the HTTPS connection to LogiPulse, never for the PLC. Stored in the gateway''s data folder, ' +
    'which only administrators and the service can read.');
  ProxyPage.Add('Proxy:', False);
  ProxyPage.Add('Not through the proxy (optional, comma-separated hosts or .domains):', False);
  // not the param: constant, because a proxy password may contain characters that constant expansion would read
  ProxyPage.Values[0] := CmdParam('PROXY', SavedProxyValue('proxy'));
  ProxyPage.Values[1] := CmdParam('NOPROXY', SavedProxyValue('noProxy'));
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  P: Integer;
begin
  Result := True;
  if CurPageID = PortPage.ID then
  begin
    P := StrToIntDef(ChosenPort(), 0);
    if (P < 1024) or (P > 65535) then
    begin
      MsgBox('Enter a port between 1024 and 65535.', mbError, MB_OK);
      Result := False;
    end;
  end;
  if (CurPageID = ProxyPage.ID) and ((Pos(' ', ChosenProxy()) > 0) or
     ((ChosenProxy() <> '') and (Pos('://', ChosenProxy()) > 0) and (Pos('http://', Lowercase(ChosenProxy())) <> 1) and (Pos('https://', Lowercase(ChosenProxy())) <> 1))) then
  begin
    MsgBox('Enter the proxy as http://host:port (or leave the field empty).', mbError, MB_OK);
    Result := False;
  end;
end;

{ The proxy for the service: proxy.json in the protected data folder (UTF-8), or no file = direct. }
procedure SaveProxySetting();
var
  Lines: TArrayOfString;
begin
  if ChosenProxy() = '' then
  begin
    if FileExists(ProxyFile()) then DeleteFile(ProxyFile());
    exit;
  end;
  SetArrayLength(Lines, 4);
  Lines[0] := '{';
  Lines[1] := '  "proxy": "' + JsonEscape(ChosenProxy()) + '",';
  Lines[2] := '  "noProxy": "' + JsonEscape(ChosenNoProxy()) + '"';
  Lines[3] := '}';
  if not SaveStringsToUTF8File(ProxyFile(), Lines, False) then
    RaiseException('Cannot write ' + ProxyFile());
end;

{ Upgrade: stop the running service before its files are replaced. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if ServiceInstalled() and FileExists(ServiceExe()) then
    RunLogged(ServiceExe(), 'stop');
end;

procedure FillServiceConfig();
var
  Xml: AnsiString;
  S: String;
begin
  if not LoadStringFromFile(ExpandConstant('{app}\{#ServiceId}.xml'), Xml) then
    RaiseException('Cannot read the service configuration');
  S := String(Xml);
  StringChangeEx(S, '@PORT@', ChosenPort(), True);
  if not SaveStringToFile(ExpandConstant('{app}\{#ServiceId}.xml'), AnsiString(S), False) then
    RaiseException('Cannot write the service configuration');
  SaveStringToFile(ExpandConstant('{app}\port.txt'), AnsiString(ChosenPort()), False);
  SaveStringToFile(ExpandConstant('{app}\status-page.url'),
    AnsiString('[InternetShortcut]' + #13#10 + 'URL=http://127.0.0.1:' + ChosenPort() + '/' + #13#10), False);
end;

{ The data folder holds the PLC passwords: only SYSTEM, Administrators and the service (LocalService) get in.
  SIDs, not names, so it works on every Windows language. }
procedure ProtectDataDir();
begin
  ForceDirectories(DataDir() + '\logs');
  if not RunLogged(ExpandConstant('{sys}\icacls.exe'),
    '"' + DataDir() + '" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-19:(OI)(CI)M') then
    RaiseException('Cannot set the permissions of ' + DataDir());
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    FillServiceConfig();
    ProtectDataDir();
    { after ProtectDataDir: the file inherits the folder's permissions }
    SaveProxySetting();
    if ServiceInstalled() then
    begin
      { upgrade: WinSW re-reads the configuration (account, port, start mode) }
      if not RunLogged(ServiceExe(), 'refresh') then
        RaiseException('Cannot update the service {#ServiceId}');
    end
    else if not RunLogged(ServiceExe(), 'install') then
      RaiseException('Cannot install the service {#ServiceId}');
    if not RunLogged(ServiceExe(), 'start') then
      MsgBox('The service was installed but did not start. See the logs in ' + DataDir() + '\logs.', mbError, MB_OK);
  end;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if CurPageID = wpFinished then
    WizardForm.FinishedLabel.Caption :=
      'The LogiPulse Gateway service is running.' + #13#10#13#10 +
      'Next: in LogiPulse, open Online -> Settings -> Pair a gateway, then paste the code on this PC''s gateway page ' +
      '(http://127.0.0.1:' + ChosenPort() + '/), or run the "Start gateway" launcher downloaded from LogiPulse.';
end;

// for the code: constant in [Run]
function PortParam(Param: String): String;
begin
  Result := ChosenPort();
end;

function ShouldOpenPage(): Boolean;
begin
  Result := not WizardSilent();
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
  begin
    if FileExists(ServiceExe()) then
    begin
      RunLogged(ServiceExe(), 'stop');
      RunLogged(ServiceExe(), 'uninstall');
    end;
  end;
  if CurUninstallStep = usPostUninstall then
  begin
    { The data folder holds the pairing, the PLC passwords and buffered values. Kept on a silent uninstall
      (an upgrade script may reinstall), otherwise the admin decides. }
    if DirExists(DataDir()) and not UninstallSilent() then
      if MsgBox('Also delete the gateway''s data (pairing, PLC passwords, buffered values, certificates, logs) in ' +
                DataDir() + '?', mbConfirmation, MB_YESNO or MB_DEFBUTTON1) = IDYES then
        DelTree(DataDir(), True, True, True);
  end;
end;

[Run]
Filename: "http://127.0.0.1:{code:PortParam}/"; Description: "Open the gateway page to pair it"; Flags: shellexec postinstall nowait skipifsilent; Check: ShouldOpenPage
