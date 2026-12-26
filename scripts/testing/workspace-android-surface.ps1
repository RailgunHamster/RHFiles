# Run after opening a native workspace and after rotating or unfolding the device.
# Read only our Activity's view hierarchy. Avoid persisting other foreground app data.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Serial,
    [string]$Adb = $(if ($env:ANDROID_HOME) { Join-Path $env:ANDROID_HOME 'platform-tools/adb.exe' } else { 'adb' })
)
$ErrorActionPreference = 'Stop'
$views = & $Adb -s $Serial shell dumpsys activity top |
    Where-Object { $_ -match 'com\.railgunhamster\.rhfiles\.(RustWebView\{|WorkspaceTexture\$)' }
if ($LASTEXITCODE) { throw 'Cannot inspect the selected Android device' }
function Get-WorkspaceBounds([string]$name) {
    $visible = @($views | Where-Object { $_ -match ("\." + $name + '[^{]*\{\S+ V\S* ') })
    if ($visible.Count -ne 1 -or $visible[0] -notmatch ' (-?\d+,-?\d+)-(\d+,\d+)[ }]' ) {
        throw "Expected one visible $name in RHFiles. Open the native workspace first."
    }
    return "$($Matches[1])-$($Matches[2])"
}
$inputBounds = Get-WorkspaceBounds 'RustWebView'
$surfaceBounds = Get-WorkspaceBounds 'WorkspaceTexture'
if ($inputBounds -ne $surfaceBounds) {
    throw "Workspace does not cover the input area. WebView $inputBounds, texture $surfaceBounds"
}
[pscustomobject]@{input=$inputBounds; texture=$surfaceBounds; aligned=$true}
