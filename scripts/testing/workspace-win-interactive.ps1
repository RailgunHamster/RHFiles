# Launch the actual release binaries with isolated per-process data directories.
# Exercise with OS mouse input. CDP bypasses the WebView2 child window hit test.
[CmdletBinding()]
param([string]$Directory = "$PSScriptRoot\..\..\dist\velopack-stage")
$ErrorActionPreference = 'Stop'
$directoryPath = (Resolve-Path -LiteralPath $Directory).Path
$exe = Join-Path $directoryPath 'RHFiles.exe'
foreach ($file in 'RHFiles.exe','cordis\rhfiles_tauri_lib.dll','cordis\rhfiles_ui_desktop.dll','cordis\rhfiles_ui_files.dll') {
    if (!(Test-Path -LiteralPath (Join-Path $directoryPath $file) -PathType Leaf)) {throw "Missing release component $file"}
}
$root = Join-Path ([IO.Path]::GetTempPath()) ('RHFiles-Input-' + [guid]::NewGuid().ToString('N'))
$fixture = Join-Path $root 'Workspace'
foreach ($sub in 'Roaming','Local','Workspace\A-Sample','Workspace\B-Folder'){
    [void][IO.Directory]::CreateDirectory((Join-Path $root $sub))
}
[IO.File]::WriteAllText((Join-Path $fixture 'A-Sample\Opened.txt'), 'Opened A-Sample')
1..300 | ForEach-Object {
    [IO.File]::WriteAllText((Join-Path $fixture ('Row-{0:000}.txt' -f $_)), "RHFiles input test row $_")
}
$start = [Diagnostics.ProcessStartInfo]::new()
$start.FileName = $exe
$start.UseShellExecute = $false
$start.WorkingDirectory = $directoryPath
$start.Environment['APPDATA'] = Join-Path $root 'Roaming'
$start.Environment['LOCALAPPDATA'] = Join-Path $root 'Local'
$start.Environment['WEBVIEW2_USER_DATA_FOLDER'] = Join-Path $root 'WebView'
[void]$start.Environment.Remove('RHFILES_CDP_PORT')
$start.ArgumentList.Add($fixture)
$proc = [Diagnostics.Process]::Start($start)
[pscustomobject]@{ProcessId=$proc.Id;Version=(Get-Item $exe).VersionInfo.FileVersion;Fixture=$fixture;Executable=$exe}
