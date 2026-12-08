#define MyAppName "SIGLOW ERP"
#define MyAppVersion "2026.11.30.1"
#define MyAppPublisher "SIGLOW"
#define MyAppExeName "SIGLOW ERP.exe"

[Setup]
AppId={{A35F7E2A-6486-4BB7-B172-480B49916E38}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={localappdata}\Programs\SIGLOW ERP
DefaultGroupName=SIGLOW ERP
DisableProgramGroupPage=yes
OutputDir=..\build-output\installer
OutputBaseFilename=SIGLOW-ERP-Offline-Setup-2026.11.30.1
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayIcon={app}\{#MyAppExeName}
AppMutex=Local\SIGLOW-ERP-Offline-SinglePC
CloseApplications=yes
RestartApplications=no
SetupLogging=yes
VersionInfoVersion=2026.11.30.1
VersionInfoCompany={#MyAppPublisher}
VersionInfoDescription=SIGLOW ERP 单机离线版安装程序
VersionInfoProductName={#MyAppName}
VersionInfoProductVersion={#MyAppVersion}

[Files]
Source: "..\build-output\dist\SIGLOW ERP\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\SIGLOW ERP"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"
Name: "{autoprograms}\SIGLOW ERP - 数据备份"; Filename: "{app}\{#MyAppExeName}"; Parameters: "--backup-dialog"; WorkingDir: "{app}"
Name: "{autoprograms}\SIGLOW ERP - 数据恢复"; Filename: "{app}\{#MyAppExeName}"; Parameters: "--restore-dialog"; WorkingDir: "{app}"
Name: "{autodesktop}\SIGLOW ERP"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; Tasks: desktopicon

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "快捷方式："; Flags: checkedonce

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "启动 SIGLOW ERP"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}"

[Code]
function InitializeUninstall(): Boolean;
begin
  Result := True;
  if DirExists(ExpandConstant('{localappdata}\SIGLOW-ERP\data')) and (not UninstallSilent) then
    MsgBox('卸载只删除程序文件。业务数据和备份将保留在：' + #13#10 +
      ExpandConstant('{localappdata}\SIGLOW-ERP\data'), mbInformation, MB_OK);
end;
