# RHFiles 原生文件界面

本分支在 Windows、macOS 和 Android 的主文件窗口中使用 egui 和 wgpu。桌面在「设置 → 常规 → 使用原生文件界面」切换，快捷键为 Ctrl+Shift+F12。手机在「设置 → 浏览与显示 → 文件界面」切换。偏好保存在当前设备。切换不需要重新打开文件夹。

## 用户操作经过哪些模块

| 层 | 代码 | 职责 |
|---|---|---|
| 设备端适配 | src/js/workspace-desktop.js、workspace-browser.js、workspace-settings.js、android/web/js/workspace-mobile.js | 从现有标签页、目录、设置和移动端路由读取状态，并调用原有操作实现 |
| 通信 | src/js/workspace-runtime.js、android/web/js/workspace-runtime.js | 合并指针输入、按需申请帧、分页提交文件、限量提交缩略图、切换兼容界面 |
| 宿主 | crates/rhfiles-ui-host | 管理系统窗口、GPU、字体、纹理、滚动和手势状态，保存一帧使用的 Cordis 代次 |
| 共享协议 | crates/rhfiles-ui-kit | 定义视图、绘制命令、点击区域、选择和分页规则 |
| ui-desktop | crates/rhfiles-ui-desktop | 桌面标签、工具栏、地址栏、侧栏、双栏与状态栏 |
| ui-mobile | crates/rhfiles-ui-mobile | 手机顶栏、路径、分屏、粘贴和选择操作 |
| ui-files | crates/rhfiles-ui-files | 列表、网格、缩略图、分组、分栏和回收站操作 |
| ui-panels | crates/rhfiles-ui-panels | 首页、抽屉、菜单、普通预览和已迁移的设置面板 |

宿主通过 rh-cordis 和 crates/cordis-components.json 加载当前平台的布局插件。插件使用 workspace.layout.v1 返回布局、绘制命令和操作标识。文件读写、权限确认、回收站和后台任务仍由原控制器和平台实现处理。文件行绑定到生成它的窗格和目录版本，处理点击前再次检查目标是否有效。

文件列表只请求视口附近的行。一个帧包允许两个窗格，各自保留选择、滚动和输入状态。窗口隐藏时停止绘制。桌面使用原生子窗口或 Metal 图层，Android 用 TextureView 接收 Vulkan 输出。输入由 WebView 送入宿主，原生画面本身不争抢焦点。

## 图片入口与验证

原生模式下，文件列表继续通过 ui-files 请求缩略图。预览和看图窗口通过 workspace-documents.js 把可见控件的几何、文本及图片分块交给 ui-panels。宿主用 wgpu 绘制裁剪区域和旋转后的纹理网格。控制器保留焦点、输入法、手势、文件权限和自动化命令。WebView 仍负责控件布局和平台图片解码。原生图层不读取文件路径，不接收整页截图。

| 入口 | 原生图层 | 回归检查 |
|---|---|---|
| 桌面空间占用侧栏 | disk-usage | workspace-browser-check.mjs 从图片切入占用分析、用方向键换行、确认未改变文件选择，再切回图片 |
| 安卓表单、短任务 | mobile-form、mobile-operation | native-workspace-check.mjs 检查重命名、取消、密码遮罩及完成后的文件列表 |
| 桌面空格预览、侧栏、全屏 | image-preview、image-preview-fullscreen | workspace-browser-check.mjs 检查四种显示模式和 Esc 后选择不变 |
| 桌面音视频侧栏和放大预览 | media-preview、media-preview-fullscreen | workspace-browser-check.mjs 检查帧更新和控件焦点，workspace-media-preview.mjs --device 验证本地和设备媒体、打开和收起、切换到磁盘分析 |
| Windows 独立视频窗口 | video-viewer | file-video-controls-check.mjs --native 验证操作栏，workspace-video-window.mjs 验证实际播放、全屏、控制栏显隐和同一窗口切到图片再切回 |
| 独立窗口、连续浏览、双击看图 | image-viewer | file-viewer-browser-check.mjs --native 检查图片像素、描边图标、缩放、平移与右键操作 |
| 安卓画廊、连续模式、分屏和删除确认 | image-gallery | native-workspace-check.mjs 检查纹理上传、旋转、弹窗与另一窗格的操作目标 |
| 桌面和安卓瀑布流 | image-waterfall | 两端原生工作区测试检查合成目录、查看和退出 |
| 桌面 RHFiles 设备瀑布流 | image-waterfall、video-waterfall | workspace-waterfall-preview.mjs --device 通过延时响应验证竞态，加 --real --device 验证两个隔离进程之间的缩略图和原始媒体 |
| 桌面瀑布流悬停和视频播放 | video-waterfall | workspace-waterfall-preview.mjs 以合成素材检查静音悬停、切换照片和媒体释放。加 --real 在隔离的 Windows 窗口操作，检查系统全屏和还原 |
| 桌面标签 | ui-desktop | workspace-tabs-check.mjs 用同一批路径对照原标签宽度、换行和固定状态，读取 GPU 画面末尾像素，检查跨行拖动和 50 个标签时的溢出菜单 |
| 桌面搜索和图片结果 | search-editor、search-help、type-search、search-failure、navigation-failure | workspace-search-check.mjs 检查异步响应、左右窗格、错误面板、重试和同名图片的目录标注。workspace-search-window.mjs 在隔离的 Windows 程序创建两个同名 PNG，通过系统输入法组合、递归搜索和实际预览尺寸核对选中的图片 |
| 桌面标签悬停、路径箭头 | tab-preview、breadcrumb-menu | workspace-navigation-check.mjs 覆盖延迟目录摘要、迟到的响应、长列表滚动、Esc 关闭与脚本调用。workspace-tabs-window.mjs 检查换行后左右两栏独立选择 |
| 桌面地址栏 | address-editor | workspace-address-check.mjs 验证鼠标和键盘选择、输入框位置、乱序和退出后的建议。navigation.address.edit 和 navigation.address.close 控制输入，navigation.open 可直接跳转 |
| 桌面回收站 | recycle-filter、file-dialog | workspace-recycle-check.mjs 配合桌面浏览器检查列表滚动、结果分页和错误提示。workspace-recycle-window.mjs 在隔离窗口用生成的本机和只读远程列表测试左右窗格、中文输入法和焦点恢复，不读写系统回收站 |
| 桌面 PDF 侧栏和放大预览 | pdf-preview、pdf-preview-fullscreen | workspace-pdf-preview.mjs 验证页面色块、目录、搜索、焦点、密码、缩放和切换。加 --real --device 使用两份隔离配置，通过回环设备组读取生成的文档 |
| 安卓设置、应用管理 | mobile-settings、mobile-apps | 检查 8 组设置的字体和横向滑动、应用图标和搜索结果 |
| 桌面文本侧栏和全屏、安卓文本预览 | text-preview、text-preview-fullscreen | 覆盖 JSON 树、源码、切换到第二段、滚到末行、退出全屏和返回目录。HTML 的隔离框架继续沿用安全沙箱 |
| 安卓工具 | mobile-trash、mobile-remote、mobile-providers、mobile-usage、mobile-server、mobile-nearby | 验证回收站选中与返回、网络位置菜单、缺少凭据、外置存储入口、分析进度、文件服务密码遮罩和附近互传入口。测试使用模拟数据，无对外监听 |
| 桌面任务和设置 | operation-center、settings-* | workspace-browser-check.mjs 验证预览上方的任务、刷新期间点击、进度条、设置分类切换和密码遮罩 |
| 安卓文件任务 | mobile-tasks | 检查排队、复制和删除进度、刷新时按钮的连续性和取消确认 |
| 桌面保存和选择窗口 | save-dialog、integration-picker | save-dialog-browser-check.mjs --native 和 workspace-integration-picker.mjs 覆盖明暗主题、重名提示、异步选择和退出 |
| 桌面和安卓 PDF 阅读器 | pdf-reader | 用 pdf-reader-fixtures.py 生成样本后运行 pdf-reader-browser-check.mjs --native。安卓工作区另测从文件列表进入到关闭并释放读取句柄 |
| 支持 ImageDecoder 的看图窗口 | image-viewer、image-gallery | file-viewer-browser-check.mjs --native 检查动图连续换帧、移除后停止上传和静态缩略图的请求次数 |

桌面搜索框使用与地址栏相同的输入法和原生绘制方式。普通搜索与回收站筛选分别管理状态。在当前目录查找普通名称时，Windows 等待索引的时间上限为 450 毫秒，索引不可用或返回空列表时可切换到有界的本地遍历。显式索引语法仍交给 Everything。每个进程最多有一个索引调用在执行，迟到的结果不能覆盖已切换的窗格。结果行展示的父目录只用于显示，预览、复制和打开所在位置都使用完整路径。

回收站的操作摘要和查看详情入口由 ui-files 在列表上方绘制。详情每页展示 40 个跳过和失败项，自动化接口使用 recycle.results、recycle.results.open、recycle.results.page 和 recycle.results.close，页码从 0 起算。搜索使用对齐当前窗格的原生输入层，输入法提交后才筛选，Esc 退出输入并保留当前筛选。

桌面瀑布流可从 RHFiles 设备的共享目录开始浏览。设备根不会自动扫描全部共享。只接受符合当前目录的直接子路径，跳过回收站和目录链接。并发上限为 3 个目录，最多 256 个目录和 20000 个媒体条目。20 秒后停止发起下一批目录请求，已发出的请求仍受传输超时约束。退出后忽略迟到结果。可见缩略图使用单独的内存缓存，最多保留 128 条和 8 MiB 的 Base64 字符。只在悬停播放或打开原图、视频时申请对应的媒体地址。

桌面 PDF 侧栏使用 `preview.pdf.*` 操作，独立窗口继续使用 `pdf.reader.*`。侧栏的工具栏可以打开独立阅读窗口。瀑布流支持 `media.waterfall.viewer`、`media.waterfall.video.state` 和 `media.waterfall.video.control`。只绘制已展开的查看器，关闭后恢复缩略图。视频仍由系统媒体组件解码，不支持的编码可选独立播放器或系统应用。

PDF 加载时页面和模块工作线程分别运行 pdf-compat.mjs，为缺少 Promise.withResolvers、Promise.try、AbortSignal.any 或 ArrayBuffer.transferToFixedLength 的旧内核添加兼容实现。用 `node scripts/testing/pdf-reader-browser-check.mjs --legacy --native` 在两个环境中移除这些接口。除了检查页数、中文和搜索，还会读取测试 PDF 标题色块的像素。工作线程可能忽略字体错误并交出空白图像，单凭渲染完成事件不能判定成功。

PDF.js 继续解析文件、栅格化页面并提供可选择的文本层。页面绘制完成后用新的代次更新 wgpu 纹理。动图只尝试从应用可读的本地来源解码。每个窗口播放可见面积最大的一张动图，源文件上限 16 MiB、像素上限 4194304，播放长边最多 720 像素、每秒最多 20 帧。超限或不支持解码时保留静态画面。

移动端表单沿用系统输入法、焦点与无障碍树。控件通过现有自动化接口发出业务操作，原生层按可见范围绘制文本、选择状态、图标、进度和弹窗。任务轮询仅在任务顺序、状态、结果或可用操作改变时重建卡片。文件进度变化时原地更新数值。

本地与设备端资源继续走各自的授权读取接口。桌面使用应用资源协议或设备资源地址，手机远程预览使用 media.image 的结果。逐张和连续浏览优先读取当前照片，丢弃已离开的排队请求。每个视图只启动一个远程读取，已交给原生层的读取在关闭后允许结束，结果丢弃。列表中的缓存缩略图可作临时预览。对已由安卓校正方向和缩放的 PNG、JPEG，最长边不超过 1920 像素且数据地址不超过 120 万字符时，原生层可以直接接收压缩图。首帧预送总计不超过 140 万字符、三张图。其余图片继续分块。解码后进入同一绘制路径。测试中使用合成目录的成功记录不能证明真实网络服务可用。

运行 node scripts/testing/workspace-suite.mjs 生成 test-artifacts/workspace/fixture-*.png。在 Windows 指定 RHFILES_TEST_EXECUTABLE 后运行 node scripts/testing/workspace-picture-window.mjs，用隔离的配置目录启动完整程序，验证独立窗口中的资源协议、插件和 GPU 后端。切换渲染器可调用 workspace.mode.set。workspace.state 返回当前后端、图层、帧数与停止原因。

## 渲染后端与故障定位

Android 仅请求 Vulkan。模拟器的 ranchu 驱动在调试版本设置对象名时曾崩溃，因此 Android 关闭 wgpu 的 DEBUG 实例标记，保留其他实例标记。Windows 使用 Vulkan 或 Direct3D 12，macOS 使用 Metal。应用不尝试 OpenGL 或 GLES 后端。

Android 在请求首帧前记录一次启动标记，正常返回后清除。如果首帧之前进程异常结束，下次启动先显示兼容界面，可在设置中手动重试。普通初始化错误直接显示兼容界面。系统 WebView 和其他系统控件的渲染方式由操作系统决定。

自动化接口沿用应用原有权限和窗口范围。

| 接口 | 用途 |
|---|---|
| workspace.state | 检查 active、backend、reason、frames、frameMs 和各窗格状态 |
| workspace.controls | 取得当前可见控件的标识和逻辑坐标 |
| workspace.mode.set | 参数 mode 可为 native 或 web |

验证 GPU 绘制时，应同时检查 active 为真、frames 大于零且 backend 与平台一致。只看到文件列表无法证明原生层已经工作。

## 更新与边界

宿主在每帧开始时取得同一个原生插件代次，绘制结束前保持引用。插件代次变更后丢弃未完成的点击和拖动，重新布局。纯 UI 原生插件通过既有签名更新流程验证并激活，窗口在下一帧使用新实现。混合更新中若包含网页脚本则沿用窗口刷新流程。宿主、GPU 平台代码、Kotlin 和不兼容的协议变更需要新底包。首次从旧版本切换到本架构也需要新底包。

音视频侧栏使用平台媒体元素解码。预览只读取当前可见视频的最新一帧，图像长边限制为 832 像素，面积约 34.6 万像素。帧到达只请求重绘，等宿主可提交时才转换像素。每段视频使用一张可替换纹理，照片继续使用不可变缓存。离开预览时取消回调、暂停并释放媒体源。若源允许播放但不允许读取帧，当前媒体保留兼容预览。可用 preview.media.state 查看播放位置、音量、上传次数和兼容状态，用 preview.media.control 控制当前预览。独立播放器仍使用 media.viewer 系列命令。

Windows 播放器沿用 libVLC 解码输出，wgpu 绘制独立视频窗口的操作栏和诊断面板。播放器和工作区使用同一父窗口下的子窗口。全屏时按操作栏高度裁剪画面，切换到图片后恢复工作区层级。运行 scripts/testing/build-owned-native-frame.ps1 后，在 Windows 暂存包上运行 node scripts/testing/workspace-video-window.mjs。测试只为自己启动的进程生成视频和图片，分别验证视频像素、子窗口层级和原生面板，关闭时由主窗口确认操作完成。

原有控制器和部分 DOM 仍提供状态、输入和布局。复杂菜单、部分设置和非图片的复杂预览仍会切换到兼容界面。移动端的电子书、HTML 沙箱和部分敏感表单需要单独迁移。视频解码输出、RHVideo 的独立页面以及操作系统管理的窗口也不在上述覆盖范围。外部应用拖放、各平台辅助技术和全部网络提供方的端到端操作需要另行验证。

## 本地验证

1. 安装项目锁定的 Rust 工具链与 Node 依赖，准备 Chromium，必要时设置 CHROMIUM_PATH。
2. 运行 npm test 检查控制器、插件更新、平台资源与集成测试。RHVideo 源码对照使用本地源码和生成的数据。
3. 运行 npm run test:workspace 构建六个 Rust 包、运行单元和代次切换测试，并以真实插件在合成数据上测试桌面和移动端。图片输出到 test-artifacts/workspace。
4. 在已构建的 Windows 调试宿主上运行 node scripts/testing/workspace-check.mjs。该脚本使用隔离配置和生成的文件。
5. macOS 的 scripts/testing/macos-workspace-check.sh 只在名称匹配 RHFiles-workspace.* 的一次性项目副本中运行，临时注入隐藏窗口测试入口，结束后还原。
6. Android 调试 APK 须在模拟器或授权设备上另测首帧、滑动、选中和重新进入。桌面离屏测试无法覆盖移动驱动或 Activity 的生命周期。

### 界面对照

设置环境变量 `RHFILES_WORKSPACE_COMPARE=1` 后运行 `npm run test:workspace`。同一批合成数据会生成原版 WebView 的 `fixture-*-reference.png` 和原生绘制的 `fixture-*.png`，抽屉分别打开后截图。要保留改动前的画面，可以提前把对应的原生截图放入 `test-artifacts/workspace/before-parity/`。运行 `node scripts/testing/workspace-compare.mjs` 生成本地对照页 `test-artifacts/workspace/compare.html`。截图只取本地测试数据。

移动端测试会检查首页、目录、设置、多选、分屏、旋转和模拟系统留白，比较导航按钮中心和实际点击区域。横滑设置分类也要能到达末尾并滑回。桌面检查导航模式和工具栏按钮。离屏测试不覆盖 Android 系统合成。下方模拟器回归在同一环境变量下会额外在测试应用中切换两种界面并采集带状态栏的系统截图，结束时切回原生界面。

### Android 模拟器回归
使用单独的 WorkspaceQA 模拟器，下载目录只放一个 WorkspaceTest 文件夹，内含 130 个生成的文本文件。启动已授权读取这些文件的 RHFiles 调试包后运行 `node scripts/testing/workspace-android-check.mjs emulator-5586`，按实际情况替换模拟器序列号。脚本只接受这个名称的模拟器，自动创建并移除本次测试的端口转发。

脚本通过调试 WebView 发送触摸事件。它检查 Vulkan 首帧、目录列表、长按多选、取消选择、连续滑动、惯性滚动结束、回到首页和前后台切换。进程重启、切到兼容界面、渲染线程异常都会令测试失败。结果保存在 `test-artifacts/workspace/android-vulkan.json`。

### Windows 安装包鼠标回归

在交互式 Windows 桌面运行 `pwsh -File scripts/testing/workspace-win-interactive.ps1`，默认使用 Velopack 暂存目录。脚本在临时目录生成 300 个文件和两个子目录，使用进程独立的配置和 WebView 数据目录启动发布程序，输出进程号和测试路径。

用系统鼠标主键点选 A-Sample，再点 B-Folder，确认高亮、预览和状态栏一起改变。双击 A-Sample 后应显示 Opened.txt。使用上一级按钮返回，用次键打开文件菜单。点击新建标签和旧标签，滚动多行并检查预览和选择。分别在原生和兼容界面操作，确保原生绘制开启时可以点击。记录可执行文件版本、实际渲染模式和交互结果。通过调试接口向 WebView 注入的事件会绕过 Windows 子窗口的命中测试，无法验证这一步。
