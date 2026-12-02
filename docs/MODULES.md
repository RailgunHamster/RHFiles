# RHFiles 功能模块

Windows、macOS 和 Android 使用同一个原生模块注册表。桌面端的入口声明在 `src-tauri/src/feature_modules.rs`，安卓的 Rust 入口声明在 `android/src-tauri/src/feature_modules.rs`。同一份声明用于建立操作索引、绑定处理函数和生成运行时目录。平台条件和调试条件同时作用于这三者。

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

## 验证

`cargo test -p rhfiles-modules` 覆盖布局、操作分发、模块替换和目录编码。`crates/rhfiles-modules/tests/c_sdk.c` 是独立 C 调用方，可链接该 crate 的静态库来验证真实的函数表和分块输出。`node scripts/verify-folder-thumbnails.mjs` 使用隔离的 Windows 测试窗口，对比两种目录接口的每个字段，并验证四种布局的图片和文件夹封面。
