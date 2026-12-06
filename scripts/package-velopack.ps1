param(
    [string]$Version = "",
    [string]$OutputDirectory = "",
    [string]$UpdateSource = "https://github.com/RailgunHamster/RHFiles",
    [string]$PublishDirectory = "",
    [string]$PortableName = "",
    [switch]$SkipBuild,
    [switch]$SkipPreviousRelease
)

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot 'release-policy.ps1')
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))
$stageDirectory = [IO.Path]::GetFullPath((Join-Path $repoRoot "dist\velopack-stage"))
if ([string]::IsNullOrWhiteSpace($OutputDirectory)) {
    $OutputDirectory = Join-Path $repoRoot "dist\velopack-releases"
}
$OutputDirectory = [IO.Path]::GetFullPath($OutputDirectory)

function Assert-WorkspaceChild([string]$Path, [string]$Description) {
    $fullPath = [IO.Path]::GetFullPath($Path)
    $workspacePrefix = $repoRoot.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    if (-not $fullPath.StartsWith($workspacePrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "$Description must stay inside the repository: $fullPath"
    }
    return $fullPath
}

function Reset-WorkspaceDirectory([string]$Path, [string]$Description) {
    $safePath = Assert-WorkspaceChild $Path $Description
    if (Test-Path -LiteralPath $safePath) {
        Remove-Item -LiteralPath $safePath -Recurse -Force
    }
    New-Item -ItemType Directory -Path $safePath -Force | Out-Null
}

function Write-ReleaseHistory([string]$Destination) {
    $notesDirectory = Join-Path $repoRoot "docs\release-notes"
    $dates = Get-Content -LiteralPath (Join-Path $notesDirectory 'published-at.json') -Raw | ConvertFrom-Json -AsHashtable
    $releases = Get-ChildItem -LiteralPath $notesDirectory -Filter "*.md" -File | ForEach-Object {
        $versionText = $_.BaseName
        if ($versionText -notmatch '^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$') { return }
        [pscustomobject]@{
            version = $versionText
            notesMarkdown = Get-Content -LiteralPath $_.FullName -Raw
            sortVersion = [version]($versionText -replace '[-+].*$', '')
        }
    } | Sort-Object sortVersion -Descending
    if (-not $releases -or -not ($releases.version -contains $Version)) {
        throw "Release history does not contain notes for version $Version"
    }
    $document = [ordered]@{
        schemaVersion = 1
        releases = @($releases | ForEach-Object {
            [ordered]@{ version = $_.version; notesMarkdown = $_.notesMarkdown; publishedAt = $dates[$_.version] }
        })
    }
    $json = $document | ConvertTo-Json -Depth 5 -Compress
    [IO.File]::WriteAllText($Destination, $json, [Text.UTF8Encoding]::new($false))
}

if ([string]::IsNullOrWhiteSpace($Version)) {
    $cargoManifest = Get-Content -LiteralPath (Join-Path $repoRoot "src-tauri\Cargo.toml") -Raw
    $versionMatch = [regex]::Match($cargoManifest, '(?m)^version\s*=\s*"([^"]+)"')
    if (-not $versionMatch.Success) {
        throw "Unable to read the RHFiles version from src-tauri/Cargo.toml"
    }
    $Version = $versionMatch.Groups[1].Value
}

if ($Version -notmatch '^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$') {
    throw "Version must be a semantic version, for example 0.2.0: $Version"
}

$vpk = Get-Command vpk -ErrorAction SilentlyContinue
if (-not $vpk) {
    throw "Velopack CLI was not found. Install it with: dotnet tool install --global vpk --version 1.2.0"
}

$cordisSeeds = @(Get-Content -Raw (Join-Path $repoRoot 'crates/cordis-components.json') | ConvertFrom-Json | ForEach-Object { $_ } | Where-Object { $_.platforms -contains 'windows' })
$seedBuildArgs = @($cordisSeeds | ForEach-Object { '--package'; $_.crate })
if (-not $SkipBuild) {
    Push-Location $repoRoot
    try {
        cargo build --release --locked --package rhfiles-tauri @seedBuildArgs
        if ($LASTEXITCODE -ne 0) { throw "cargo build failed with exit code $LASTEXITCODE" }
    } finally {
        Pop-Location
    }
}

$releaseExe = Join-Path $repoRoot "target\release\rhfiles.exe"
if (-not (Test-Path -LiteralPath $releaseExe -PathType Leaf)) {
    throw "Release executable was not found: $releaseExe"
}

& (Join-Path $PSScriptRoot "prepare-ffmpeg.ps1")
if ($LASTEXITCODE -ne 0) { throw "FFmpeg preparation failed with exit code $LASTEXITCODE" }

& (Join-Path $PSScriptRoot "prepare-7zip.ps1")
if ($LASTEXITCODE -ne 0) { throw "7-Zip preparation failed with exit code $LASTEXITCODE" }

$libVlc = & (Join-Path $PSScriptRoot 'prepare-libvlc.ps1')
. (Join-Path $PSScriptRoot 'libvlc-bundle.ps1')
Assert-RHFilesLibVlcBundle $libVlc.Directory

Reset-WorkspaceDirectory $stageDirectory "Velopack staging directory"
Reset-WorkspaceDirectory $OutputDirectory "Velopack output directory"

Copy-Item -LiteralPath $releaseExe -Destination (Join-Path $stageDirectory "RHFiles.exe")
$cordisRuntime=Join-Path $stageDirectory 'cordis'
[void][IO.Directory]::CreateDirectory($cordisRuntime)
$runtimeDll = Join-Path $repoRoot 'target/release/rhfiles_tauri_lib.dll'
if (-not (Test-Path -LiteralPath $runtimeDll -PathType Leaf)) {
    throw "Release runtime library was not found: $runtimeDll"
}
Copy-Item -LiteralPath $runtimeDll -Destination $cordisRuntime
foreach ($seed in $cordisSeeds) {
    $library = $seed.crate.Replace('-','_') + '.dll'
    Copy-Item -LiteralPath (Join-Path $repoRoot "target/release/$library") -Destination $cordisRuntime
}
Copy-Item -LiteralPath $libVlc.Directory -Destination (Join-Path $stageDirectory 'vlc') -Recurse
Assert-RHFilesLibVlcBundle (Join-Path $stageDirectory 'vlc')
Copy-Item -LiteralPath (Join-Path $repoRoot "LICENSE") -Destination (Join-Path $stageDirectory "RHFiles-LICENSE.txt")
Copy-Item -LiteralPath (Join-Path $repoRoot "NOTICE") -Destination (Join-Path $stageDirectory "RHFiles-NOTICE.txt")
Copy-Item -LiteralPath (Join-Path $repoRoot 'docs\thirdparty\openssl\LICENSE.txt') -Destination (Join-Path $stageDirectory 'OpenSSL-LICENSE.txt')
Copy-Item -LiteralPath (Join-Path $repoRoot "src-tauri\thirdparty\everything.exe") -Destination (Join-Path $stageDirectory "Everything.exe")
Copy-Item -LiteralPath (Join-Path $repoRoot "src-tauri\thirdparty\everything\dll\Everything64.dll") -Destination (Join-Path $stageDirectory "Everything64.dll")
Copy-Item -LiteralPath (Join-Path $repoRoot "src-tauri\thirdparty\Everything.lng") -Destination (Join-Path $stageDirectory "Everything.lng")
Copy-Item -LiteralPath (Join-Path $repoRoot "src-tauri\thirdparty\dust.exe") -Destination (Join-Path $stageDirectory "dust.exe")
Copy-Item -LiteralPath (Join-Path $repoRoot "src-tauri\thirdparty\dust-LICENSE.txt") -Destination (Join-Path $stageDirectory "dust-LICENSE.txt")
Copy-Item -LiteralPath (Join-Path $repoRoot "src-tauri\thirdparty\ffmpeg.exe") -Destination (Join-Path $stageDirectory "ffmpeg.exe")
Copy-Item -LiteralPath (Join-Path $repoRoot "src-tauri\thirdparty\ffmpeg-LICENSE.txt") -Destination (Join-Path $stageDirectory "FFmpeg-LICENSE.txt")
Copy-Item -LiteralPath (Join-Path $repoRoot "src-tauri\thirdparty\ffmpeg-README.txt") -Destination (Join-Path $stageDirectory "FFmpeg-README.txt")
Copy-Item -LiteralPath (Join-Path $repoRoot "src-tauri\thirdparty\FFmpeg-NOTICE.txt") -Destination (Join-Path $stageDirectory "FFmpeg-NOTICE.txt")
Copy-Item -LiteralPath (Join-Path $repoRoot "src-tauri\thirdparty\7z.exe") -Destination (Join-Path $stageDirectory "7z.exe")
Copy-Item -LiteralPath (Join-Path $repoRoot "src-tauri\thirdparty\7z.dll") -Destination (Join-Path $stageDirectory "7z.dll")
Copy-Item -LiteralPath (Join-Path $repoRoot "src-tauri\thirdparty\7zip-LICENSE.txt") -Destination (Join-Path $stageDirectory "7zip-LICENSE.txt")
Copy-Item -LiteralPath (Join-Path $repoRoot "src\vendor\three\LICENSE.txt") -Destination (Join-Path $stageDirectory "Three.js-LICENSE.txt")
Copy-Item -LiteralPath (Join-Path $repoRoot 'docs\thirdparty\lan-service') -Destination (Join-Path $stageDirectory 'LAN-Service-Licenses') -Recurse
Copy-Item -LiteralPath (Join-Path $repoRoot "src\vendor\three\licenses\DRACO-LICENSE.txt") -Destination (Join-Path $stageDirectory "Draco-LICENSE.txt")
Copy-Item -LiteralPath (Join-Path $repoRoot "src\vendor\three\licenses\FFLATE-LICENSE.txt") -Destination (Join-Path $stageDirectory "fflate-LICENSE.txt")
Copy-Item -LiteralPath (Join-Path $repoRoot "src\vendor\three\licenses\MESHOPTIMIZER-LICENSE.md") -Destination (Join-Path $stageDirectory "meshoptimizer-LICENSE.md")
Copy-Item -LiteralPath (Join-Path $repoRoot "docs\PORTABLE_README.zh-CN.txt") -Destination (Join-Path $stageDirectory "使用说明.txt")

if (-not $SkipPreviousRelease -and $UpdateSource -match '^https://github\.com/') {
    # Download outside the pack input. A rerun may encounter the exact version
    # being built (or a newer release); neither is a valid delta base.
    $previousDirectory = Join-Path $repoRoot ('dist\previous-release-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $previousDirectory | Out-Null
    $downloadExitCode = 0
    try {
        & $vpk.Source download github --outputDir $previousDirectory --channel win --repoUrl $UpdateSource
        $downloadExitCode = $LASTEXITCODE
    } catch {
        $downloadExitCode = 1
        Write-Warning $_.Exception.Message
    }
    if ($downloadExitCode -ne 0) {
        Write-Warning "No previous GitHub release could be downloaded; a full package will be created."
        $global:LASTEXITCODE = 0
    } else {
        $previousPackage = Select-RHFilesPreviousPackage $previousDirectory $Version
        if ($previousPackage) {
            Copy-Item -LiteralPath $previousPackage.FullName -Destination (Join-Path $OutputDirectory $previousPackage.Name)
            Write-Host "Using strictly older delta base: $($previousPackage.Name)"
        } else {
            Write-Host "No strictly older downloaded package; creating a full package without replacing an existing version."
        }
    }
}

$notesPath = Join-Path $repoRoot "docs\release-notes\$Version.md"
$packArguments = @(
    "pack",
    "--outputDir", $OutputDirectory,
    "--channel", "win",
    "--packId", "RHFiles",
    "--packVersion", $Version,
    "--packDir", $stageDirectory,
    "--packAuthors", "RailgunHamster",
    "--packTitle", "RHFiles",
    "--mainExe", "RHFiles.exe",
    "--icon", (Join-Path $repoRoot "src-tauri\icons\rhfiles-icon-v4.ico")
)
if (Test-Path -LiteralPath $notesPath -PathType Leaf) {
    $dates = Get-Content -LiteralPath (Join-Path $repoRoot 'docs\release-notes\published-at.json') -Raw | ConvertFrom-Json -AsHashtable
    if($dates[$Version]) {
        $stampedNotes = Join-Path $OutputDirectory "release-notes-$Version.md"
        $notes = "Published / 发布日期：$($dates[$Version])`n`n" + (Get-Content -LiteralPath $notesPath -Raw)
        [IO.File]::WriteAllText($stampedNotes, $notes, [Text.UTF8Encoding]::new($false))
        $notesPath = $stampedNotes
    }
    $packArguments += @("--releaseNotes", $notesPath)
}

& $vpk.Source @packArguments
if ($LASTEXITCODE -ne 0) { throw "vpk pack failed with exit code $LASTEXITCODE" }
Write-ReleaseHistory (Join-Path $OutputDirectory "release-history.json")

$portableSource = @(
    (Join-Path $OutputDirectory "RHFiles-win-Portable.zip"),
    (Join-Path $OutputDirectory "RHFiles-Portable.zip")
) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
if (-not $portableSource) {
    $portableSource = Get-ChildItem -LiteralPath $OutputDirectory -Filter "*-Portable.zip" -File | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $portableSource) {
    throw "Velopack did not create a portable archive in: $OutputDirectory"
}
# Verify the actual ZIP and update package, not just the pre-compression stage.
# A changed plugin mtime can invalidate VLC's index after extraction even when
# all DLL bytes survived. Stop before copying/publishing an incomplete package.
Assert-RHFilesLibVlcArchive $portableSource 'current' $repoRoot
$feed = Get-Content -LiteralPath (Join-Path $OutputDirectory 'releases.win.json') -Raw | ConvertFrom-Json
$fullAssets = @($feed.Assets | Where-Object { $_.Version -eq $Version -and $_.Type -ieq 'Full' -and $_.PackageId -eq 'RHFiles' })
if ($fullAssets.Count -ne 1 -or [IO.Path]::GetFileName($fullAssets[0].FileName) -cne $fullAssets[0].FileName) {
    throw 'The release must contain one current full update package'
}
Assert-RHFilesLibVlcArchive (Join-Path $OutputDirectory $fullAssets[0].FileName) 'lib/app' $repoRoot
if ([string]::IsNullOrWhiteSpace($PortableName)) {
    $PortableName = "RHFiles-$Version-portable-x64.zip"
}
if ([IO.Path]::GetFileName($PortableName) -ne $PortableName -or -not $PortableName.EndsWith('.zip', [StringComparison]::OrdinalIgnoreCase)) {
    throw "PortableName must be a .zip file name without a directory: $PortableName"
}
$portableName = $PortableName
$portableOutput = Join-Path $OutputDirectory $portableName
Copy-Item -LiteralPath $portableSource -Destination $portableOutput -Force

if (-not [string]::IsNullOrWhiteSpace($PublishDirectory)) {
    $publishRoot = [IO.Path]::GetFullPath($PublishDirectory)
    New-Item -ItemType Directory -Path $publishRoot -Force | Out-Null
    $feedDirectory = Join-Path $publishRoot "RHFiles-Releases"
    New-Item -ItemType Directory -Path $feedDirectory -Force | Out-Null
    Get-ChildItem -LiteralPath $OutputDirectory -File | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $feedDirectory $_.Name) -Force
    }
}

$hash = Get-FileHash -LiteralPath $portableOutput -Algorithm SHA256
[pscustomobject]@{
    Version = $Version
    Portable = $portableOutput
    UpdateFeed = $OutputDirectory
    Sha256 = $hash.Hash
}
