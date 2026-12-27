[CmdletBinding()]
param([string]$OutputDirectory,[string]$StagedApplication)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $root ('test-artifacts/update-splash-' + [Guid]::NewGuid().ToString('N')) }
$output = [IO.Path]::GetFullPath($OutputDirectory)
if (Test-Path -LiteralPath $output) { throw 'Use a new isolated output directory' }
$current = New-Item -ItemType Directory -Path (Join-Path $output 'current')
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$exe = Join-Path $current.FullName 'RHFilesSplashFixture.exe'
& $compiler /nologo /utf8output /target:exe /main:SplashTests /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll "/out:$exe" (Join-Path $root 'src-tauri/src/RHFilesUpdateSplash.cs') (Join-Path $root 'scripts/testing/update-splash-tests.cs')
if ($LASTEXITCODE -ne 0) { throw 'Helper regression compilation failed' }
& $exe (Join-Path $root 'src-tauri/icons/rhfiles-icon-v4-256.png')
if ($LASTEXITCODE -ne 0) { throw 'Helper regression failed' }
Write-Output "Visual fixtures: $output"
if ($StagedApplication) {
    # Observe the real host without relying on the PID signal, top-level
    # windows or the legacy process scanner (all three can mask a regression).
    $appDir=Join-Path $output '独立测试 安装/current'
    New-Item -ItemType Directory -Path $appDir -Force | Out-Null
    Copy-Item -Path (Join-Path $StagedApplication '*') -Destination $appDir -Recurse
    $appFile=Join-Path $appDir 'RHFiles.exe'
    $version=(Get-Content -Raw (Join-Path $root 'src-tauri/tauri.conf.json')|ConvertFrom-Json).version
    function New-RestartProbe([string]$target) {
        $bytes=[Text.Encoding]::Unicode.GetBytes($appFile.ToLowerInvariant())+[byte[]]@(0,0)+[Text.Encoding]::UTF8.GetBytes($target)
        $key=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([byte[]]$bytes)).ToLowerInvariant()
        return [Threading.EventWaitHandle]::new($false,[Threading.EventResetMode]::AutoReset,"Local\RHFiles.RestartReady.$key")
    }
    $currentSignal=New-RestartProbe $version
    $otherSignal=New-RestartProbe '0.0.0'
    $previous=$env:RHFILES_TEST_EXECUTABLE
    try {
        $env:RHFILES_TEST_EXECUTABLE=$appFile
        & node (Join-Path $root 'scripts/testing/workspace-tabs-window.mjs')
        if($LASTEXITCODE -ne 0){throw 'Isolated window test failed'}
        if(!$currentSignal.WaitOne(0) -or $otherSignal.WaitOne(0)){throw 'Restart readiness did not match the installed build'}
        Write-Output 'PASS: real startup notified the exact staged installation and version'
    } finally {
        $env:RHFILES_TEST_EXECUTABLE=$previous
        $currentSignal.Dispose()
        $otherSignal.Dispose()
    }
}
