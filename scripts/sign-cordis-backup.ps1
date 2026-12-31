# Windows release host only. The caller still runs cordis-pack seal against
# the same pinned public key as the app before copying anything into a feed.
#requires -Version 7.3
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Directory,
    [Parameter(Mandatory)][string]$Package
)
$ErrorActionPreference='Stop'
if (!$IsWindows) { throw 'Use the Windows release host for CMS signing.' }
$manifest=(Get-Item -LiteralPath (Join-Path $Package 'manifest.json')).FullName
if (Test-Path -LiteralPath "$manifest.sig") { throw 'Use a fresh unsigned package.' }
$cert=Get-PfxCertificate -FilePath (Join-Path $Directory 'recipient.cer')
$recipient=Get-Item -LiteralPath "Cert:/CurrentUser/My/$($cert.Thumbprint)"
if (!$recipient.HasPrivateKey) { throw 'Missing release recipient certificate private key.' }
$signer=[Diagnostics.ProcessStartInfo]::new()
$signer.FileName=(Get-Command cargo -CommandType Application | Select-Object -First 1).Source
$signer.UseShellExecute=$false
$signer.CreateNoWindow=$true
$signer.RedirectStandardOutput=$true
$signer.RedirectStandardError=$true
foreach ($arg in @('tauri','signer','sign',$manifest)) { $signer.ArgumentList.Add($arg) }
$cms=[Security.Cryptography.Pkcs.EnvelopedCms]::new()
$cms.Decode([IO.File]::ReadAllBytes((Join-Path $Directory 'rhfiles-update-signing.backup.p7m')))
$cms.Decrypt([Security.Cryptography.X509Certificates.X509Certificate2Collection]::new($recipient))
$bytes=$cms.ContentInfo.Content
$utf8=[Text.UTF8Encoding]::new($false,$true)
$process=$null
try {
    try {
        # The backup stores the complete bytes of *both* files as Base64.
        # Decode the outer layer once. Tauri reads its own encoded key format.
        $files=$utf8.GetString($bytes) | ConvertFrom-Json
        $null=$signer.Environment.Remove('TAURI_SIGNING_PRIVATE_KEY_PATH')
        foreach ($name in @('key','password')) {
            $field=if ($name -eq 'key') {'TAURI_SIGNING_PRIVATE_KEY'} else {'TAURI_SIGNING_PRIVATE_KEY_PASSWORD'}
            $raw=[Convert]::FromBase64String($files.$name)
            try {
                $signer.Environment[$field]=$utf8.GetString($raw).TrimEnd("`r","`n")
                if (!$signer.Environment[$field]) { throw 'Empty signing field' }
            } finally { [array]::Clear($raw) }
        }
    } catch { throw 'Invalid CMS signing backup. Expected two Base64-encoded UTF-8 files.' }
    # Never put the key or password on the command line, in a file or in
    # the environment of the calling PowerShell process.
    $process=[Diagnostics.Process]::Start($signer)
    $output=$process.StandardOutput.ReadToEndAsync()
    $errors=$process.StandardError.ReadToEndAsync()
    $process.WaitForExit()
    [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($output,$errors))
    if ($process.ExitCode -ne 0 -or !(Test-Path -LiteralPath "$manifest.sig" -PathType Leaf)) {
        throw 'Tauri could not sign with this backup. Publication stopped.'
    }
} finally {
    $signer.Environment.Clear()
    $files=$null
    [array]::Clear($bytes)
    $cms=$null
    if ($process) { $process.Dispose() }
}
