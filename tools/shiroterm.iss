[Setup]
AppId=ShiroTerm.Next.Desktop
AppName=ShiroTerm
AppVersion={#AppVersion}
DefaultDirName={localappdata}\Programs\ShiroTerm
DefaultGroupName=ShiroTerm
PrivilegesRequired=lowest
ArchitecturesAllowed={#AppArch}
CloseApplications=no
RestartApplications=no
Compression=lzma2
SolidCompression=yes
UninstallDisplayIcon={app}\ShiroTerm.exe
#ifdef UseAuthenticode
SignTool=shiroterm
SignedUninstaller=yes
#endif

[Files]
Source: "{#PackageDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autoprograms}\ShiroTerm"; Filename: "{app}\ShiroTerm.exe"
