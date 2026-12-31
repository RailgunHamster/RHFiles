# Desktop Cordis providers

Windows 0.1.183 installs a new runtime and seven independently replaceable libraries.
The registry in `crates/cordis-components.json` drives packaging and the component
classifier. A change confined to one of these provider crates produces its native
artifact for the target architecture.

| Provider | Responsibilities |
| --- | --- |
| desktop-files | Copy, move, rename, merge, delete, restore, drive information, journal recovery |
| desktop-devices | Remote stat and paginated directory projection, including shared volume details |
| desktop-media | FFmpeg detection, thumbnails and conversions |
| desktop-preferences | Tags, layouts, pinned items, saved network favorites, recent files and import/export |
| desktop-protocols | Network browsing, share enumeration, FTP, FTPS, SFTP and WebDAV commands |
| desktop-search | Everything integration, recursive search and pinyin aliases |
| desktop-system | Local file previews, templates, shell actions, metadata and compression tools |

## Switching generations

The desktop command handlers validate their original arguments and select a factory
through `Seed`. A synchronous call borrows a `TaskV1` record. Only the host owns
the event sink, cancellation ID and update lease. Plugins must not retain the
record or pass it to background work that outlives the call. Attachments are
serialized values. Dynamic web commands cannot supply these records.

A file job holds its original factory until it returns. A paged remote listing
chooses one generation for every page. Helpers for saved network locations verify
the exact signed generation chosen by their parent. The process keeps each
distinct loaded native image mapped until exit. A generation switch never unloads
code underneath an active call.

Native changes with compatible contracts take effect on the next call. Changes
to document assets may require a window refresh. Lifecycle-bound services can
request a restart. Changes to the launcher, shared ABI or seed inventory require
a compatible base release. Window ownership, credential storage, device leases,
update verification, OS integration and the active video playback session still
have host-side code. The desktop runtime still contains additional business logic.

## Windows acceptance

Run `node scripts/testing/cordis-windows-worker.mjs <path-to-RHFiles.exe>` against
an extracted build. The test creates a temporary profile and a loopback WebDAV
server and invokes the actual private network worker for listing and mkdir.

Build the workspace tests with the host feature enabled. In a disposable directory
place the plugin-updates test executable, the seven candidate DLLs,
`crates/rhfiles-plugin-updates/tests/sign-fixture.cjs` and an initial file
provider at `cordis/rhfiles_desktop_files.dll`. Set `RHFILES_LIVE_FIXTURE` to
the directory and run the executable with
`--ignored signed_desktop_handoff_while_copying --nocapture`.
It creates an ephemeral signing identity for an isolated test store, pauses a
real copy at a progress callback, checks rejection of corrupt bytes, performs a
signed activation, runs a new operation, then verifies the old copy. It also
checks all seven services and rejection of an incorrect helper revision.
