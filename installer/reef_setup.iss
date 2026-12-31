; Reef IDE 1-Click Windows x64 Standalone Installer & Seamless In-Place Upgrader (Inno Setup 6)
; Compiles via: scripts\package_release.ps1 -Version 1.5.5 -BuildInstaller

#ifndef MyAppVersion
  #define MyAppVersion "1.5.5"
#endif
#ifndef StageDir
  #define StageDir "..\dist\Reef-stage"
#endif

[Setup]
AppId={{B48C2E6A-8F41-4F27-9D5E-1A6D8E421520}}
AppName=Reef IDE
AppVersion={#MyAppVersion}
AppVerName=Reef IDE {#MyAppVersion}
AppPublisher=Reef
AppPublisherURL=https://github.com/TheHilichurl/Reef
AppSupportURL=https://github.com/TheHilichurl/Reef/issues
AppUpdatesURL=https://github.com/TheHilichurl/Reef/releases
DefaultDirName={localappdata}\Programs\Reef
UsePreviousAppDir=yes
DefaultGroupName=Reef IDE
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
DisableWelcomePage=yes
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=no
DisableFinishedPage=yes
WizardStyle=modern
SetupIconFile=..\assets\reef-icon.ico
UninstallDisplayIcon={app}\Reef.exe
UninstallDisplayName=Reef IDE
OutputDir=..\dist
OutputBaseFilename=Reef-Setup-{#MyAppVersion}-x64
Compression=lzma2/fast
SolidCompression=yes
CloseApplications=force
CloseApplicationsFilter=Reef.exe,VSCodium.exe,reef.exe,ReefOCR.exe
ChangesEnvironment=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[InstallDelete]
; Clean up obsolete legacy host binaries, duplicate legacy Reef.lnk shortcuts & stale built-in extension trees on upgrades
Type: files; Name: "{app}\ide-runtime\VSCodium.exe"
Type: files; Name: "{app}\ide-runtime\VSCodium.VisualElementsManifest.xml"
Type: files; Name: "{autodesktop}\Reef.lnk"
Type: files; Name: "{autoprograms}\Reef.lnk"
Type: filesandordirs; Name: "{app}\ide-runtime\resources\app\extensions\reef-workbench"
Type: filesandordirs; Name: "{app}\ide-runtime\resources\app\extensions\reef-theme-pack"

[Files]
; Full standalone staging bundle (Reef.exe GUI launcher, bin\reef.exe daemon, ide-runtime\Reef.exe, OCR, STT, recipes, assets)
Source: "{#StageDir}\*"; DestDir: "{app}"; Excludes: "config\system.toml,config\providers.toml,config\mcp_servers.json,ide-runtime\data\user-data\User\settings.json,ide-runtime\data\reef-app.ico,ide-runtime\data\reef-app.png"; Flags: ignoreversion recursesubdirs createallsubdirs

; Clean default configs & initial runtime icons: seed ONLY if missing so in-place upgrades preserve 100% of user settings, themes, MCP servers & API keys
Source: "{#StageDir}\config\system.toml"; DestDir: "{app}\config"; Flags: onlyifdoesntexist
Source: "{#StageDir}\config\providers.toml"; DestDir: "{app}\config"; Flags: onlyifdoesntexist
Source: "{#StageDir}\config\mcp_servers.json"; DestDir: "{app}\config"; Flags: onlyifdoesntexist
Source: "{#StageDir}\ide-runtime\data\user-data\User\settings.json"; DestDir: "{app}\ide-runtime\data\user-data\User"; Flags: onlyifdoesntexist
Source: "{#StageDir}\ide-runtime\data\reef-app.ico"; DestDir: "{app}\ide-runtime\data"; Flags: onlyifdoesntexist
Source: "{#StageDir}\ide-runtime\data\reef-app.png"; DestDir: "{app}\ide-runtime\data"; Flags: onlyifdoesntexist

[Icons]
Name: "{autoprograms}\Reef IDE"; Filename: "{app}\Reef.exe"; IconFilename: "{app}\assets\reef-icon.ico"; AppUserModelID: "Reef.IDE"; Comment: "Launch Reef IDE"
Name: "{autodesktop}\Reef IDE"; Filename: "{app}\Reef.exe"; IconFilename: "{app}\assets\reef-icon.ico"; Comment: "Launch Reef IDE"

[Registry]
; Native Windows 10/11 Desktop Toast Notification identity (HKCU — no admin required)
Root: HKCU; Subkey: "Software\Classes\AppUserModelId\Reef.IDE"; ValueType: string; ValueName: "DisplayName"; ValueData: "Reef"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\AppUserModelId\Reef.IDE"; ValueType: string; ValueName: "IconUri"; ValueData: "{app}\assets\reef-icon.png"; Flags: uninsdeletekey

; Windows Explorer right-click "Open with Reef" on folders and directory backgrounds (HKCU — no admin required)
Root: HKCU; Subkey: "Software\Classes\Directory\shell\OpenWithReef"; ValueType: string; ValueName: ""; ValueData: "Open with Reef"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\Directory\shell\OpenWithReef"; ValueType: string; ValueName: "Icon"; ValueData: """{app}\Reef.exe"",0"
Root: HKCU; Subkey: "Software\Classes\Directory\shell\OpenWithReef\command"; ValueType: string; ValueName: ""; ValueData: """{app}\Reef.exe"" ""%V"""

Root: HKCU; Subkey: "Software\Classes\Directory\Background\shell\OpenWithReef"; ValueType: string; ValueName: ""; ValueData: "Open with Reef"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\Directory\Background\shell\OpenWithReef"; ValueType: string; ValueName: "Icon"; ValueData: """{app}\Reef.exe"",0"
Root: HKCU; Subkey: "Software\Classes\Directory\Background\shell\OpenWithReef\command"; ValueType: string; ValueName: ""; ValueData: """{app}\Reef.exe"" ""%V"""

[Run]
; Launch Reef IDE automatically immediately after 1-click install or in-place upgrade finishes
Filename: "{app}\Reef.exe"; WorkingDir: "{app}"; Description: "Launch Reef IDE"; Flags: nowait skipifsilent

[Code]
procedure SHChangeNotify(wEventId: LongInt; uFlags: Cardinal; dwItem1, dwItem2: LongInt);
  external 'SHChangeNotify@shell32.dll stdcall';

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  AppDir: String;
  PsCmd: String;
  ResultCode: Integer;
begin
  Result := '';
  AppDir := ExpandConstant('{app}');
  if DirExists(AppDir) then
  begin
    { Cleanly terminate any running Reef IDE, legacy VSCodium, background reef daemon, or ReefOCR
      processes strictly inside the target install directory so 1-click upgrades never hit file locks. }
    StringChangeEx(AppDir, '''', '''''', True);
    PsCmd :=
      '-NoProfile -WindowStyle Hidden -Command "' +
      '$dir = (''' + AppDir + '''.TrimEnd(''\'') + ''\''); ' +
      'for ($i = 0; $i -lt 12; $i++) { ' +
      '  $procs = @(Get-CimInstance Win32_Process | Where-Object { ' +
      '    $_.ExecutablePath -and $_.ExecutablePath.StartsWith($dir, [System.StringComparison]::OrdinalIgnoreCase) ' +
      '  }); ' +
      '  if ($procs.Count -eq 0) { break }; ' +
      '  foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }; ' +
      '  Start-Sleep -Milliseconds 300; ' +
      '}"';
    Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), PsCmd, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    { Flush Windows Explorer / Taskbar icon cache immediately so upgraded Reef icons appear at once }
    SHChangeNotify($08000000, 0, 0, 0);
  end;
end;
