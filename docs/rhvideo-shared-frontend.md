# RHVideo 共享前端

RHVideo 仓库的 `static/` 维护网站与 RHFiles 的界面、业务操作、浏览和播放逻辑。Windows、macOS 和 Android 的侧栏入口默认打开随包分发的同一份前端。页面从应用本地加载，登录和数据请求连接用户选择的 RHVideo 服务器。数据库与媒体仍在原服务器。

## 播放与偏好

在媒体库设置中选择播放引擎，下次打开视频生效。

- **自动** macOS 的交互式播放优先使用 AVPlayer，其他平台根据当前环境对 MP4/H.264 的支持选择引擎。
- **浏览器优先** 先使用网页播放器。预加载使用浏览器，避免提前占用多个原生播放器。
- **原生优先** 在支持的平台先使用 Windows libVLC、macOS AVPlayer 或 Android Media3。

浏览器解码错误、原生打开失败或检测到原生播放时钟停滞时，可用的另一个引擎自动接手一次。进度、播放意图、倍速和音量随之保留。解码和媒体传输留在对应引擎，脚本只传控制与状态。各播放位单独管理，滚动和尺寸变化触发布局更新。

登录使用原有凭据存储。共享界面有独立的账号偏好，首次使用时读取可迁移的旧设置，包括音量和混排。旧界面暂留作回退，先关闭媒体库，再从主窗口调用 `RHFilesAPI.invoke("rhvideo.open", {shared:false})`。这只影响本次打开。

macOS 后台唤醒时，音频输出时钟可能暂时停住。交互式播放已有画面、音轨启用、缓冲充足且时钟停滞时，应用会通过 IOKit 报告一次播放活动。这可能短暂唤醒显示器。暂停、关闭或两秒后释放请求，不修改电源设置。播放诊断中的 `audioTrackEnabled`、`clockRecoveryAttempted` 和 `clockRecoveryAccepted` 分别表示音轨已启用、已尝试恢复和系统已接受请求。恢复是否成功要看播放位置是否继续前进。

## 脚本调用

在主窗口调用 `rhvideo.open`。在媒体库窗口调用以下接口。

```js
const api = window.RHFilesAPI
const { actions, controls } = await api.invoke('rhvideo.shared.operations')
await api.invoke('rhvideo.shared.call', { name: 'navigation.tab', args: ['grid'] })
await api.invoke('rhvideo.ui.media.setDecoder', { args: ['auto'] })
const slots = await api.invoke('rhvideo.shared.media')
```

`rhvideo.ui.<名称>` 与 `rhvideo.shared.call` 都调用网页的命名操作。细粒度控件可通过 `rhvideo.shared.control` 操作。`rhvideo.shared.api` 只能调用宿主支持的业务接口。`shared.media` 返回播放引擎、首帧耗时、位置、回退原因与错误等诊断信息。

## 更新与核验

1. 在 RHVideo 运行 `uv run python scripts/operation_contract.py` 更新操作契约，再执行 `npm run test:browser` 和 `npm run test:frontend` 分别验证源码与打包形式。
2. 在 RHFiles 执行 `npm run rhvideo:build` 从相邻的 RHVideo 仓库构建并导入，再执行 `npm run rhvideo:compare` 核对一致性。也可使用 `node scripts/rhvideo-frontend.mjs --import <产物目录>` 导入 RHVideo 流水线的前端产物。不要直接修改 `src/vendor/rhvideo/frontend/` 或生成的 `src/rhvideo-shared.html`。
3. 网页生产环境可把 `RHVIDEO_FRONTEND_DIST` 指向同一份 `dist/frontend/`。默认开发环境仍读源码。RHFiles 的 `npm test` 独立校验随包资源与入口，不需要私有仓库。
4. 原生适配和桥接协议变更需要完整客户端升级。已有对应宿主的界面修订可按 Cordis 签名插件流程发布，新文档加载新资源，正在播放的窗口保留当前文档。发布脚本会核对两次归档，阻止仅靠界面热更增加原生接口权限。也可执行 `node scripts/rhvideo-frontend.mjs --check-plugin <旧版目录> <新版目录>` 检查。

## 使用示例媒体预览

Windows 安装 Node.js 与 FFmpeg 后，先构建调试版，再执行 `npm run rhvideo:preview`。可用 `RHFILES_TEST_EXECUTABLE` 选择构建。预览使用独立目录和临时回环服务，自动进入截图浏览，关闭媒体库或按 Ctrl+C 即结束。`npm run rhvideo:preview -- --smoke` 检查预览能否正常启动并自动退出。

## 集成测试

仅使用生成的媒体和隔离的测试配置。

- Windows 使用调试构建和测试播放环境，执行 `node --test scripts/e2e/rhvideo-shared-frontend.test.mjs`，覆盖两个引擎、跳转、切换、同屏和退出。
- Android 默认使用名为 `RHFilesSharedQA` 的专用可调试模拟器，执行 `node scripts/testing/rhvideo-shared-android.mjs <模拟器序列号> <调试 APK>`。在已授权的真机上，给调试构建单独设置 Gradle 属性 `rhfilesIsolatedMediaQa=true`，然后加 `--isolated` 运行同一脚本。它只安装、操作和卸载独立的 `.mediaqa` 测试包，无需 root 和文件管理权限。已经安装同名测试包时会中止。
- macOS 在安装了 Xcode 命令行工具的机器执行 `node scripts/testing/rhvideo-macos.mjs <合成的 MP4>`。样片需长于 8 秒，建议分别验证带 AAC 音轨和无音轨的 H.264 文件。脚本在本机回环地址提供范围请求，分别验证 AVPlayer 与 WKWebView 适配。
