# Platform versions / 平台版本维护

Windows, macOS and Android have independent release numbers. macOS uses the
shared desktop source with an Apple Silicon version override.

Windows/桌面端与 Android 独立编号，不为了数字一致而发布没有改动的平台。
macOS Apple Silicon 通过平台配置维护自己的版本号和更新清单。

| Channel / 平台 | Version authority / 版本来源 | Git tag | Update manifest / 更新清单 |
| --- | --- | --- | --- |
| Windows / desktop | `src-tauri/tauri.conf.json` + matching `Cargo.toml` | `v<version>` | `releases.win.json` |
| macOS arm64 | `src-tauri/tauri.macos.conf.json` | `macos-v<version>` | `updates/macos-cnb.json`, `updates/macos-github.json` |
| Android | `android/src-tauri/tauri.conf.json` + matching `Cargo.toml` | `android-v<version>` | `releases.android.json` |

Keep existing tags. The GitHub **Latest** marker belongs to stable Windows
releases because existing desktop clients use that route. Android publishing
must use `make_latest=false`; Android clients select Android feed entries, not
the repository-wide Latest version. README provides separate platform download
entries. The Android feed mirrored on Windows Latest exists only for older
Android clients; it must not replace or alter `releases.win.json`.

### Cordis 插件发布

Android 优先发布 Cordis 组件。先提交功能和测试，保留底包版本号。选用实际发布的 APK 提交作为基线，用下列命令预检。不要把上次的插件提交用作底包基线。

```powershell
./scripts/publish-cordis.ps1 -Platform android -BaseCommit $apkCommit -Commit $candidate -Sequence $next -Directory $reports -PreviewOnly
```

预检执行正式兼容性检查和打包，只导出未签名的清单供检查。核对底包版本、资源指纹、组件范围和递增序号后，用原签发身份生成正式更新。存在多个底包时逐个验证。缺签名或测试失败时暂停发布。若涉及宿主接口、权限或不可热更的原生实现，记录不兼容路径并通过完整 APK 更新底包。先排除构建环境和缺少插件产物等错误。

安卓设置可单独开启自动安装已验证的兼容插件。仅开启自动检查不会自动安装。用户手动检查时仍由用户决定是否应用。APK 始终由用户确认下载和安装。

`scripts/publish-cordis.ps1` 按平台为已发布底包制作功能更新。传入底包构建时的 Git 提交 `-BaseCommit`、要发布的 `-Commit`、递增的 `-Sequence`，以及本地输出目录 `-Directory`。生成物按平台、底包版本和资源指纹隔离。目录使用现有的本地 Tauri 签名密钥签名，并按客户端内置的公钥重新验证。

先在本地生成、测试更新包。需要发布时，分别使用 `-Provider CNB -Publish` 和 `-Provider GitHub -Publish`。脚本向对应仓库的 `cordis-updates` 分支一次性提交目录和内容寻址的包。重发同一代需使用同一份清单。回退某个功能时，发布序号更高、内容已恢复的插件集。底包接口、原生实现和插件宿主自身变更继续走各平台安装包发布流程。

独立原生插件从同一发布提交按目标 ABI 编译。目录编码器的构建命令为 `cargo build --locked --release -p rhfiles-directory-plugin --target <triple>`。将产物按 `native-<架构>-directory.<扩展名>` 命名，例如 `native-x64-directory.dll`、`native-arm64-directory.dylib`、`native-arm64-directory.so`。将该平台完整的原生插件集放进 `-NativePluginDirectory` 指定的目录。需要 Apple 代码签名的产物先完成平台签名，再打包。客户端按 CPU 架构选择包。同一平台可共用清单，手机只拉取自己的 ABI。

桌面文件服务和版本控制分别使用 `rhfiles-desktop-server` 和 `rhfiles-desktop-vcs` 生成库，对应插件 ID 为 `desktop-file-server` 和 `desktop-vcs`。手机共享服务的插件 ID 为 `phone-file-server`。工具运行库通过 `-RuntimeDirectory` 提供完整的 `<arch>/<engine>/` 目录，发布器按块生成包，客户端校验并重建可执行目录。

Android 主界面的操作插件取自同一提交的 Kotlin 构建。运行 `node scripts/build-android-managed.mjs <Kotlin类目录> <DEX输出目录> [功能组]`，然后将输出目录交给 `-ManagedPluginDirectory`。首次生成包时应使用与底包一致的 Gradle 变体。发布器检查本次变更涉及的功能组，并检查清单包含已发布的其他原生和 DEX 插件。

保留已有标签。GitHub **Latest** 留给 Windows，避免旧版桌面更新地址失效；
Android 发布不得抢占它。Android 客户端读取自己的清单，不比较桌面版本号。
Windows Latest 中的 Android 清单/附件只是兼容旧手机版，不能混入 Windows 更新清单。

## Release checklist / 发布检查

Keep publication metadata in `docs/release-notes/published-at.json`. Known historical timestamps come from the original stable GitHub release's `published_at`, not filesystem modification times. A new release may declare an ISO calendar date when the precise publication instant is not yet known; clients display date-only precision rather than inventing midnight. Leave genuinely missing historical dates absent. Packaging uses the same metadata in both the history feed and update notes.

在 `docs/release-notes/published-at.json` 维护发布记录。历史时间取正式发布的 `published_at`，不使用文件修改时间。新版本只有确定的发布日时可以使用 `YYYY-MM-DD`，界面仅显示日期，不编造时分；缺失的历史记录保持未知。发布清单、离线历史与更新弹窗共用这份信息。

1. Bump only the affected platform's stable `major.minor.patch` version. Update
   its Cargo package/lock entry and Tauri configuration together; add its own
   release notes. Before 1.0, patches remain sequential; meaningful incompatible
   changes may advance minor, without resetting Android's installation counter.
2. Android explicitly stores `bundle.android.versionCode` (initial explicit baseline: 1022) in
   its Tauri configuration. Increment this integer for every new published APK
   version. Do not derive it from the desktop version, dates or a developer's
   local build count. All ABIs for one release share the same version/code/key.
3. Build from the intended commit. `android-build.ps1` checks APK package ID,
   versionName, versionCode, ABI, build freshness and signing identity.
   `publish-android.ps1` rejects source/APK mismatches and conflicting or
   decreasing history. Production publishing rejects update-probe packages.
4. Publish packages before their feed. Verify anonymous downloads and hashes
   from CNB and GitHub, including the exact feed route used by clients.
   Preserve GitHub's Windows Latest marker when publishing Android. CNB's
   repository-wide latest must retain both platform feeds and Windows history.
5. Never overwrite a published version's APK/package bytes or move its tag.
   A correction gets a new version and Android code. A retry of the same
   immutable bytes is allowed; an incomplete/draft release is not a stable
   update. Never automatically delete drafts containing potentially useful
   assets. Investigate/confirm cleanup separately.

只递增受影响的平台；Android 安装码独立且严格递增。正式版本一旦发布，
安装包内容和标签不可覆盖，修复使用新版本。草稿不是正式更新，不自动发布或删除。
测试包、开发构建及内部安装探针不能上传正式渠道。

Read-only preflight / 只读检查：

```powershell
. ./scripts/platform-version.ps1
Get-RHFilesPlatformVersion Desktop
Get-RHFilesPlatformVersion Android
```

References: [Tauri Android versionCode](https://v2.tauri.app/reference/config/#androidconfig),
[Android versioning](https://developer.android.com/studio/publish/versioning).

## Packaging and publishing / 打包与发布

The platform policy above supplements these existing operational instructions.
Velopack is Windows-only; Android uses its separate APK feed. Family-server
update sources have been retired; ordinary SMB/WebDAV file shares are unrelated.

### macOS arm64

Increment the macOS configuration version and add its Markdown and publication date
in `docs/release-notes/macos`. On an Apple Silicon Mac, run
`bash scripts/build-macos.sh` with the existing `TAURI_SIGNING_PRIVATE_KEY` and
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` provided locally. Back up the private key
outside the repository. Clients already shipped only trust the configured public key.
The build outputs an installable .app ZIP and a signed .app.tar.gz under
`target/release/bundle`. A build without the signing key produces preview artifacts
for CI and cannot replace distributed clients through the update channel.

Run `scripts/publish-macos.ps1` in Windows PowerShell 7 for each provider with
the built artifact directory and its source commit. It leaves the repository-wide
Latest release in place and writes a provider-specific feed after verifying its
public downloads. Commit the generated feeds to `updates/` on `main` after the
corresponding packages are public. The install ZIP enables updates for existing
preview users after a one-time replacement.

## Local portable package

From the repository root:

```powershell
.\scripts\package-velopack.ps1
```

Stage the package locally, then publish with the CNB/GitHub scripts below. Do
not publish an update directory to a family-server UNC path. Old local archive
copies are not update sources and do not need to be deleted.

The script reads the version from `src-tauri/Cargo.toml`, builds `target\release\rhfiles.exe`, stages the bundled Everything, dust, FFmpeg, and 7-Zip (`prepare-ffmpeg.ps1` / `prepare-7zip.ps1` download and verify pinned copies into `src-tauri\thirdparty`), downloads the previous GitHub release when available, and runs `vpk pack`. The resulting `releases.win.json`, `release-history.json`, and NuGet packages must stay beside each other in the update feed. `release-history.json` is generated from every semantic-versioned file in `docs/release-notes`; packaging fails if the current version has no notes.

The packaging machine needs .NET 8 and Velopack CLI 1.2.0:

```powershell
dotnet tool install --global vpk --version 1.2.0
```

## GitHub release

Keep the version in `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json` aligned, add `docs/release-notes/<version>.md`, then push an annotated `v<version>` tag. `.github/workflows/release.yml` packages and publishes the release, including the cumulative history asset used by the Settings client. It downloads the previous package first so Velopack can generate a delta when possible.

Local publishing and the CI fallback both use `scripts/publish-windows-github.ps1`. Before a new Windows draft becomes repository-wide Latest, the publisher stages the newest stable Android feed **and its verified APKs** so older Android clients can still update. It rejects corrupt/mismatched payloads, uses semantic version ordering and rechecks the Android snapshot before promotion; a concurrent Android release leaves the Windows release as a draft. Windows payloads remain immutable. Only an older Android index in an unpublished draft can be replaced, with a recovery rename/rollback. CNB publishing remains local and separate.

本地和 CI 的 GitHub 发布统一走上述脚本：先带上已核验的安卓清单和 APK，再切换 Windows Latest，避免安卓检查更新 404。若安卓在上传期间又发布了新版本，Windows 保持草稿，刷新清单后再提交；不覆盖已发布的安装包。该流程不使用 Gitee 账号或令牌。

The first Velopack portable build is a bootstrap release: users of the old hand-made ZIP must replace it once. Every Velopack release after that can update itself.

## CNB updates / CNB 更新（默认）

New clients use `https://cnb.cool/railgunhamster/RHFiles` by default, with GitHub
as the other selectable source. Retired Gitee/family-server update settings and
addresses are migrated away, including old imported backups. Disabled automatic
checks, proxy settings and explicit GitHub choices are preserved. No ordinary
SMB/WebDAV connection or device group is removed by this migration.

按用户选择，CNB 与 GitHub 分开处理；CNB 的发布令牌只留在本机，不添加到
GitHub Actions，也不打入客户端。首次在 Windows 本机交互式保存令牌：

```powershell
pwsh -NoProfile -File ./scripts/set-cnb-token.ps1
```

输入不回显；默认文件为 `%LOCALAPPDATA%\RHFiles-Publishing\cnb-token.xml`，
由当前 Windows 用户的 DPAPI 加密。不能拷贝给另一个账号直接解密。
`cnb-git-credential.ps1` 仅响应 `https://cnb.cool` 的 Git 凭据管道；不要手动
执行它来打印凭据。Git remote 只存普通仓库 URL，不放令牌。

Verified, signed/ordinary packages are published separately from building. Pass
the **full original build commit**, including when mirroring an existing stable
release; never silently rebuild under an already published version number:

```powershell
pwsh -NoProfile -File ./scripts/publish-cnb.ps1 -Platform Windows -Directory ./dist/production-<version> -Commit <full-build-sha>
pwsh -NoProfile -File ./scripts/publish-cnb.ps1 -Platform Android -Directory <verified-apk-staging> -Commit <full-build-sha>
```

CNB 的 repository-wide latest 由两端共用。每次新发行都保留另一端清单及
Windows 累计日志，安装包始终走各自的不可变版本标签，不复制到另一端的
发行版。脚本先暂存 prerelease，再匿名下载核验字节数及 SHA-256，确认上传
期间最新清单没有变化后才晋升；最后核验客户端实际使用的 latest 地址。
同一台机器使用本地发布锁，不同机器也应避免并发发布。

- Indexes: `/-/releases/latest/download/releases.win.json`,
  `releases.android.json`, `release-history.json`.
- Payloads: `/-/releases/download/v<desktop-version>/<file>` and
  `/-/releases/download/android-v<android-version>/<file>`.
- Redirected/signed object-storage URLs are never persisted in a feed. Each
  request starts at the stable CNB URL. Downloads carry **no API credential**.
- Uploads use `overwrite=false`, `ttl=0` (permanent); confirmation is POST per
  the [official OpenAPI](https://docs.cnb.cool/zh/develops/openapi.html). Requests
  with uncertain write outcomes stop instead of automatically replaying them.
- A rerun re-reads and verifies existing immutable attachments. Conflicts,
  channel races or incomplete stable releases stop without overwriting or
  deleting anything. Verification files are retained for diagnosis.

Older released clients still show their old sources until a new client is
installed; mirroring a package does not change the code inside it. Legacy Gitee
publishing scripts are retained only for recovering old releases, not as the
normal/default publication path. This does not enable CNB CI or a paid budget.

### CI reruns and packaging validation

`Velopack release` can be run manually against `main` to test the complete
Windows build/package path. Manual runs **never publish or change a tag**;
artifacts are marked `validation-only` and must not be used to replace an
already-published version with different bytes. Tag pushes still publish new
versions normally. Before rebuilding an existing tag, a read-only gate verifies
the stable release, required assets and full-package hash/size against its feed;
a complete release is a successful no-op. An incomplete/conflicting release
stops for explicit recovery rather than overwriting existing user downloads.

Previous packages download to a separate cache. Only a strictly older full
package can seed a delta; an equal/newer download is never placed into `vpk pack`
input, so rerunning packaging does not collide with the version being built.
Windows/macOS business workflows use per-ref concurrency to cancel superseded
runs, record public trigger identifiers, and ignore mobile-only/docs-only
changes that do not affect the desktop applications.

## Android: CNB and GitHub

Android uses a separate version and `releases.android.json`, not the Windows
Velopack feed. Build with `scripts/android-build.ps1`, then stage the signed APK
with `scripts/publish-android.ps1 -OutputDirectory <local-staging>` and
`-NotesFile android/release-notes.txt`. Seed staging with the existing cumulative
Android feed to preserve history. The publisher verifies package/ABI/version and
the existing signing certificate, publishes the APK first and the feed last.

Push the release source commit to the intended remotes, then publish the same bytes:

```powershell
./scripts/publish-cnb.ps1 -Platform Android -Directory <local-staging> -Commit <full-sha>
./scripts/publish-android-github.ps1 -Directory <local-staging> -Commit <full-sha>
```

CNB defaults to the public `railgunhamster/RHFiles` repository; credentials and
publication checks are described above. GitHub retains its older-client
compatibility sidecar on Windows Latest without modifying Windows packages.

New Android installations default to CNB. Explicit GitHub choices are preserved;
retired Gitee/family-server choices migrate to CNB. Both selectable sources
require no publishing token on the phone. All released distributions must
retain project LICENSE/NOTICE and the separate third-party notices.

For slow simultaneous platform uploads, `publish-android-github.ps1 -StageOnly`
may prepare verified Android draft assets without publishing or changing Latest.
After Windows publishing completes, invoke it normally to verify/reuse those
same bytes, publish Android, and update the compatibility sidecar on the current
Windows Latest. Do not run the two final promotion steps concurrently.

