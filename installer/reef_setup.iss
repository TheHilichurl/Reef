; Reef IDE 1-Click Windows x64 Standalone Installer (Inno Setup 6)
; Compiles via: scripts\build_installer.ps1

#ifndef MyAppVersion
  #define MyAppVersion "1.5.2"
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
CloseApplications=yes
CloseApplicationsFilter=Reef.exe,reef.exe,ReefOCR.exe
ChangesEnvironment=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
; Full standalone staging bundle (Reef.exe GUI launcher, bin\reef.exe daemon, ide-runtime, OCR, STT, recipes, assets)
Source: "{#StageDir}\*"; DestDir: "{app}"; Excludes: "config\system.toml,config\providers.toml,config\mcp_servers.json"; Flags: ignoreversion recursesubdirs createallsubdirs

; Clean default configs: seed only if missing so upgrades preserve user settings & MCP servers
Source: "{#StageDir}\config\system.toml"; DestDir: "{app}\config"; Flags: onlyifdoesntexist
Source: "{#StageDir}\config\providers.toml"; DestDir: "{app}\config"; Flags: onlyifdoesntexist
Source: "{#StageDir}\config\mcp_servers.json"; DestDir: "{app}\config"; Flags: onlyifdoesntexist

[Icons]
Name: "{autoprograms}\Reef IDE"; Filename: "{app}\Reef.exe"; IconFilename: "{app}\assets\reef-icon.ico"; Comment: "Launch Reef IDE"
Name: "{autodesktop}\Reef IDE"; Filename: "{app}\Reef.exe"; IconFilename: "{app}\assets\reef-icon.ico"; Comment: "Launch Reef IDE"

[Registry]
; Windows Explorer right-click "Open with Reef" on folders and directory backgrounds (HKCU — no admin required)
Root: HKCU; Subkey: "Software\Classes\Directory\shell\OpenWithReef"; ValueType: string; ValueName: ""; ValueData: "Open with Reef"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\Directory\shell\OpenWithReef"; ValueType: string; ValueName: "Icon"; ValueData: """{app}\Reef.exe"",0"
Root: HKCU; Subkey: "Software\Classes\Directory\shell\OpenWithReef\command"; ValueType: string; ValueName: ""; ValueData: """{app}\Reef.exe"" ""%V"""

Root: HKCU; Subkey: "Software\Classes\Directory\Background\shell\OpenWithReef"; ValueType: string; ValueName: ""; ValueData: "Open with Reef"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\Directory\Background\shell\OpenWithReef"; ValueType: string; ValueName: "Icon"; ValueData: """{app}\Reef.exe"",0"
Root: HKCU; Subkey: "Software\Classes\Directory\Background\shell\OpenWithReef\command"; ValueType: string; ValueName: ""; ValueData: """{app}\Reef.exe"" ""%V"""

[Run]
; Launch Reef IDE automatically immediately after 1-click install finishes (skipped on silent /VERYSILENT tests)
Filename: "{app}\Reef.exe"; WorkingDir: "{app}"; Description: "Launch Reef IDE"; Flags: nowait skipifsilent
