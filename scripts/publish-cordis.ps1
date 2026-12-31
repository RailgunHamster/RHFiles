# Publish portable plugin updates independently of the OS installers.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('windows','macos','android')][string]$Platform,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$BaseCommit,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$Commit,
    [Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$Sequence,
    [Parameter(Mandatory)][string]$Directory,
    # Release-build libraries from the selected commit. One file per supported
    # ABI, named native-{x64|arm64|x86|arm}-{service}.{dll|dylib|so}.
    [string]$NativePluginDirectory,
    [string]$ManagedPluginDirectory,
    # Root containing <arch>/<engine> trees, for example x64/vlc or arm64/sevenzip.
    [string]$RuntimeDirectory,
    # Optional Windows CMS backup directory. The normal Tauri environment wins
    # unless a directory was explicitly selected.
    [string]$SigningBackupDirectory,
    [ValidateSet('CNB','GitHub')][string]$Provider='CNB',
    [switch]$PreviewOnly,
    [switch]$Publish
)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
if ($PSVersionTable.PSVersion -lt [version]'7.3') { throw 'Use PowerShell 7.3 or later' }
if ($PreviewOnly -and $Publish) { throw 'PreviewOnly cannot publish a catalog.' }
$repo=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$out=[IO.Path]::GetFullPath($Directory)
$config=switch ($Platform) {
    'windows' {'src-tauri/tauri.conf.json'}
    'macos' {'src-tauri/tauri.macos.conf.json'}
    'android' {'android/src-tauri/tauri.conf.json'}
}
$assetRoot=if ($Platform -eq 'android') {'android/web'} else {'src'}
$shellVersion=(git -C $repo show "${BaseCommit}:$config" | ConvertFrom-Json).version
if ($shellVersion -notmatch '^\d+\.\d+\.\d+$'){throw 'Missing shell version in baseline commit'}
git -C $repo merge-base --is-ancestor $BaseCommit $Commit
$scratch=Join-Path ([IO.Path]::GetTempPath()) ('rhfiles-cordis-'+[guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($scratch)
try {
    $manifestPath=Join-Path $repo 'Cargo.toml'
    $changes=Join-Path $scratch 'changed-paths.txt'
    $paths=@(git -C $repo -c core.quotepath=false diff --name-only --no-renames $BaseCommit $Commit)
    [IO.File]::WriteAllLines($changes,[string[]]$paths)
    $requiredArtifacts = @(cargo run --quiet --locked --manifest-path $manifestPath -p rhfiles-plugin-updates --bin cordis-pack -- check-inputs $Platform $changes)
    foreach ($tree in @(@('base',$BaseCommit),@('updated',$Commit))) {
        $dest=Join-Path $scratch $tree[0]
        [void][IO.Directory]::CreateDirectory($dest)
        $archive=Join-Path $scratch ($tree[0]+'.tar')
        $inputs=@($assetRoot)
        if ($Platform -eq 'android') { $inputs+=@('android/reader','android/surface-assets.json','src') }
        # Reconstruct the same baseline on every publisher, including releases
        # predating the LF attributes for the Android reader and media licenses.
        git -C $repo -c core.autocrlf=false -c core.eol=lf archive --format=tar "--output=$archive" $tree[1] -- @inputs
        tar -xf $archive -C $dest
        if ($Platform -eq 'android') {
            cargo run --quiet --locked --manifest-path $manifestPath -p rhfiles-plugin-updates --bin cordis-pack -- stage-android-surfaces $dest (Join-Path $dest $assetRoot)
        }
    }
    if ($paths -match '^src/(vendor/rhvideo/frontend/|rhvideo-shared\.html|js/rhvideo-shared-host\.js)') {
        node (Join-Path $PSScriptRoot 'rhvideo-frontend.mjs') --check-plugin (Join-Path $scratch 'base') (Join-Path $scratch 'updated')
    }
    $pkg=Join-Path $scratch 'packages'
    $toolNames=@()
    if ($RuntimeDirectory) {
        foreach ($arch in Get-ChildItem -Directory -LiteralPath $RuntimeDirectory) {
            foreach ($engine in Get-ChildItem -Directory -LiteralPath $arch.FullName) {
                cargo run --quiet --locked --manifest-path $manifestPath -p rhfiles-plugin-updates --bin cordis-pack -- stage-tool $Platform $arch.Name $engine.Name $engine.FullName (Join-Path $scratch "updated/$assetRoot")
                $toolNames+="$($arch.Name)/$($engine.Name)"
            }
        }
    }
    if($NativePluginDirectory) {
        $libraryRoot=(Resolve-Path -LiteralPath $NativePluginDirectory).Path
        $native=Join-Path $scratch "updated/$assetRoot/native"
        [void][IO.Directory]::CreateDirectory($native)
        $extension=@{windows='.dll';macos='.dylib';android='.so'}[$Platform]
        foreach($library in Get-ChildItem -File -LiteralPath $libraryRoot) {
            if($library.Extension -ne $extension -or $library.BaseName -notmatch '^native-(arm64|x64|arm|x86)-[a-z-]+$'){throw "Invalid library: $($library.Name)"}
            Copy-Item -LiteralPath $library.FullName -Destination $native
        }
    }
    if ($ManagedPluginDirectory) {
        if ($Platform -ne 'android') { throw 'Managed Activity plugins require Android' }
        $managed=Join-Path $scratch "updated/$assetRoot/managed"
        [void][IO.Directory]::CreateDirectory($managed)
        foreach ($file in Get-ChildItem -File -LiteralPath $ManagedPluginDirectory) {
            if ($file.Name -cnotmatch '^jvm-[a-z-]+\.dex$') { throw "Invalid managed plugin: $($file.Name)" }
            Copy-Item -LiteralPath $file.FullName -Destination $managed
        }
    }
    foreach ($artifact in $requiredArtifacts) {
        if ($artifact.StartsWith('tools/')) {
            if ($artifact.Substring(6) -notin $toolNames) { throw "Missing required runtime for $Platform : $artifact" }
        } elseif (!(Test-Path -LiteralPath (Join-Path $scratch "updated/$assetRoot/$artifact") -PathType Leaf)) {
            throw "Missing required plugin for $Platform : $artifact"
        }
    }
    cargo run --quiet --locked --manifest-path $manifestPath -p rhfiles-plugin-updates --bin cordis-pack -- pack $Platform $shellVersion $Sequence (Join-Path $scratch "base/$assetRoot") (Join-Path $scratch "updated/$assetRoot") $pkg
    if ($PreviewOnly) {
        # Exercise the same host compatibility checks, surface staging and packer.
        # Export only a report, never an installable catalog or an unsigned feed.
        [void][IO.Directory]::CreateDirectory($out)
        $report=Join-Path $out "$Platform-$shellVersion-$Sequence.preview.json"
        Copy-Item -LiteralPath (Join-Path $pkg 'manifest.json') -Destination $report
        Write-Output "Compatible with $Platform $shellVersion. Unsigned preview: $report"
        return
    }
    # A preview never opens a signing credential. Both signers must pass the
    # same embedded public-key and payload checks before publishing.
    if (!$SigningBackupDirectory -and $IsWindows -and !$env:CI -and
        !$env:TAURI_SIGNING_PRIVATE_KEY -and !$env:TAURI_SIGNING_PRIVATE_KEY_PATH -and
        !$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) {
        $localSigner=Join-Path $HOME '.local/share/rhfiles-publishing'
        if (Test-Path -LiteralPath (Join-Path $localSigner 'rhfiles-update-signing.backup.p7m') -PathType Leaf) {
            $SigningBackupDirectory=$localSigner
        }
    }
    if ($SigningBackupDirectory) {
        & (Join-Path $PSScriptRoot 'sign-cordis-backup.ps1') -Directory $SigningBackupDirectory -Package $pkg
    } else {
        cargo tauri signer sign (Join-Path $pkg 'manifest.json')
    }
    cargo run --quiet --locked --manifest-path $manifestPath -p rhfiles-plugin-updates --bin cordis-pack -- seal $pkg
    $manifest=Get-Content (Join-Path $pkg 'manifest.json') -Raw | ConvertFrom-Json
    $relative="$Platform/$shellVersion/$($manifest.baseline)"
    $destination=Join-Path $out $relative
    [void][IO.Directory]::CreateDirectory($destination)
    $payloads=@(Get-ChildItem -LiteralPath $pkg -File -Filter '*.rhp')+@(Get-Item (Join-Path $pkg 'catalog.json'))
    foreach ($file in $payloads) { Copy-Item -LiteralPath $file.FullName -Destination $destination -Force }
    if ($Publish) {
        $remote=if ($Provider -eq 'CNB') {'https://cnb.cool/railgunhamster/RHFiles.git'} else {'https://github.com/RailgunHamster/RHFiles.git'}
        $work=Join-Path $scratch 'publish'
        $head=git ls-remote --heads $remote refs/heads/cordis-updates
        if ($head) {git clone --quiet --depth 1 --single-branch --branch cordis-updates $remote $work}
        else {git init --quiet -b cordis-updates $work; git -C $work remote add origin $remote}
        $target=Join-Path $work $relative
        $current=Join-Path $target 'catalog.json'
        if(Test-Path -LiteralPath $current){
            $old=(Get-Content $current -Raw | ConvertFrom-Json).manifest
            $prior=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($old)) | ConvertFrom-Json
            $missing=@($prior.plugins.PSObject.Properties.Name | Where-Object {($_ -like 'native-*' -or $_ -like 'jvm-*') -and $_ -notin $manifest.plugins.PSObject.Properties.Name})
            if($missing){throw "Missing previously published native libraries: $($missing -join ', '). Supply the complete native set or package the prior implementation to roll it back."}
            foreach ($key in $prior.plugins.PSObject.Properties.Name) {
                if ($key -match '^tool-([a-z0-9]+)-([a-z]+)-[a-p]$' -and "$($Matches[1])/$($Matches[2])" -notin $toolNames) {
                    throw "Supply the previously published runtime for $key"
                }
            }
            if($prior.sequence -gt $Sequence -or ($prior.sequence -eq $Sequence -and $old -cne (Get-Content (Join-Path $pkg 'catalog.json') -Raw|ConvertFrom-Json).manifest)){throw 'Conflicting or older plugin generation'}
            if($prior.sequence -eq $Sequence){Write-Host 'This generation is already published';return}
        }
        [void][IO.Directory]::CreateDirectory($target)
        foreach($file in $payloads){Copy-Item -LiteralPath $file.FullName -Destination $target -Force}
        git -C $work add -- $relative
        git -C $work commit --quiet -m "Cordis $Platform $shellVersion generation $Sequence"
        git -C $work push origin HEAD:refs/heads/cordis-updates
    }
    Write-Output $destination
} finally {
    $path=(Resolve-Path -LiteralPath $scratch).Path
    if([IO.Path]::GetDirectoryName($path) -eq [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath([IO.Path]::GetTempPath())) -and [IO.Path]::GetFileName($path) -match '^rhfiles-cordis-[a-f0-9]{32}$'){
        Remove-Item -LiteralPath $path -Recurse -Force
    }
}
