# RHFiles 功能模块

文件管理界面的插件拆分、各平台渲染路径和热更新边界见[原生文件界面](NATIVE-WORKSPACE.md)。

Windows、macOS 和 Android 均通过 Cargo 引用 [RH Cordis v0.1.1](https://github.com/RailgunHamster/rh-cordis/tree/v0.1.1)。桌面和 Android 的锁文件固定同一提交 `46c747fc7c64960e043c0be09e1186cb2db5ab39`。插件由上游的 `Runtime` 挂载，依赖由 `Manifest` 声明，每次调用通过 `Binding::with` 在回调期间使用当前服务。RHFiles 负责将 Tauri、JNI、原生函数表和窗口资源接入这些服务，并将运行时诊断显示在设置中。

在「设置 → Cordis 插件」或脚本接口 `plugins.list` 查看当前实例。每个条目包含 `scope`、`id`、`state` 和 `detail`。加载成功、未启用、等待注册或依赖、平台不支持、加载失败分别对应 `active`、`disabled`、`pending`、`unsupported`、`failed`。跨进程状态读取失败时返回 `unknown` 和错误原因。

Android 电子书和 RHVideo 专用窗口首次绑定接口后显示为已加载。电子书独立进程持有的文件锁随进程退出自动释放，查看设置时无需唤醒阅读器。共享服务是否正在运行、是否有系统权限，由各功能页报告。

在已启用自动化的文件管理窗口调用 `modules.list` 可以看到当前平台实际注册的原生模块和 UI 操作。Android 的返回值还包含当前 Activity 提供的 Kotlin 模块。阅读器和 RHVideo 窗口各自绑定独立的接口范围。已有命令名、参数、窗口身份、权限检查和异步回执继续适用于原有调用者。

## 调用约定

原生 SDK 位于 `crates/rhfiles-modules/include/rhfiles_module.h`。Rust 绑定在同一 crate 中。宿主会检查调用表的大小和 ABI 版本。操作名使用 UTF-8，缓冲区由提供方持有。接收方只能在当前调用内借用指针，需要异步处理时自行持有数据或平台资源。

平台模块可以保留 Android 的 Activity、SAF 选择器以及 Tauri 的窗口和任务回执。常规调用直接移交原来的请求对象。随应用交付的原生模块也可以用 `rhfiles_module_register_v1` 将工厂函数绑定到同名模块。注册后，宿主把该模块已声明的操作名和参数传给其函数表。注册及调用都是进程内操作。工厂及其上下文必须支持并发调用，并在进程整个生命周期内有效。

字节接口可以分多次向调用方的 `write` 回调写入结果。普通控制请求使用 JSON，二进制操作可以直接传字节。Tauri 将二进制结果交给 WebView 的二进制 IPC。Android 的 WebMessage 控制接口以 `{encoding:"base64",data:"…"}` 表示扩展模块返回的二进制结果。已存在的媒体流和文件传输继续使用各自的流式接口。

| 模块返回值 | 宿主行为 |
| --- | --- |
| `RHFILES_HANDLED` | 返回模块写出的 JSON |
| `RHFILES_BINARY` | 返回模块写出的字节 |
| `RHFILES_ERROR` | 将 UTF-8 错误消息交给原调用者 |
| `RHFILES_UNKNOWN` | 将尚未处理的操作交给内置实现。模块只能在写出结果或产生副作用之前返回此值 |

## 目录数据

本机目录界面使用 `list_dir_batch`。Windows 和 macOS 的本机路径、桌面 UNC 路径以及 Android 普通文件系统路径走这个入口。已有脚本仍可调用 `list_dir` 获取原 JSON。Android 的 SAF 和远程提供方保留自己的访问边界。

`RhDirectoryViewV1` 在进程内借用连续的固定宽度记录和 UTF-8 文本池。编组器写出 `RHDB` 头、少量目录元数据、64 字节记录和文本池。WebView 根据长度读取字符串，并校验整个缓冲区。进程指针始终留在原生侧。

## 插件更新

桌面文件管理器与 Android 主界面通过同一套 Cordis 资源宿主加载界面组件。底包随附离线资源。更新时，宿主检查当前平台、底包版本和内置资源指纹，只下载发生变化且本机尚未缓存的插件包。CNB 和 GitHub 各自维护同格式的签名目录。

「设置 → 更新」可检查功能插件，显示涉及的插件和预计下载量。应用更新后新窗口使用新版，已打开的窗口保留打开时的资源版本。在设置里选择「在此窗口启用新版」可重新载入该窗口。文件任务进行期间会暂缓重新载入。

脚本可调用 `plugins.update.status`、`plugins.update.check`、`plugins.update.apply({revision})`、`plugins.update.activate`。应用更新必须提交上次检查返回的精确 revision。签名无效、内容损坏、平台或底包不匹配、序号回退时会返回错误。所有包校验完成后才记录新的生效版本。离线重启时读取最近的完整版本。

桌面和 Android 的网页界面、脚本、样式、翻译和 PDF 渲染资源按功能分包。Android 的电子书和 RHVideo 窗口各自固定打开时的资源版本。窗口只能读取属于自己来源的文件。

原生插件包括目录记录编码、桌面的压缩和解压、Git/SVN、云盘状态、文件权限和 Windows Tortoise 操作、Android 的本地文件操作和图片缩略图，以及三端的附近互传、HTTPS/WebDAV 服务。正在运行的传输继续由启动它的版本处理。Windows 的 VLC、FFmpeg、7-Zip、dust、Everything SDK 和 macOS 的 7-Zip 可以按工具单独分发。已经映射到进程的 VLC 库在下次启动进程时切换。

Android 主界面的 25 组操作在 `android/managed/` 下按功能编译。APK 自带每组的首个版本。下载更新后，下一次调用该组操作时，Activity 切换到对应的 DEX 实现。执行中的调用保留原来的实现。类加载失败会保留上一个可用版本，并在插件状态中显示错误。

「应用服务」和「Android 系统功能」列出已注册的入口。部分入口调用的 Rust 或 Kotlin 实现仍位于底包中，包括系统窗口集成、原生播放器和 Android 存储适配器。修改这些实现时仍需要发布对应平台的安装包。

## 验证

`cargo test -p rhfiles-modules` 覆盖布局、操作分发、模块替换和目录编码。`crates/rhfiles-modules/tests/c_sdk.c` 是独立 C 调用方，可链接该 crate 的静态库来验证真实的函数表和分块输出。`node scripts/verify-folder-thumbnails.mjs` 使用隔离的 Windows 测试窗口，对比两种目录接口的每个字段，并验证四种布局的图片和文件夹封面。
