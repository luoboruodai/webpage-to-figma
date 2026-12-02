# Local renderer · 本机渲染服务

The release installation ZIP includes a native runner. Extract it, then double-click `Install-macOS.command` or `Install-Windows.cmd`. Python and administrator access are unnecessary for a release installation. Google Chrome and Figma Desktop are required. The installer opens a bilingual local guide showing the two first-time plugin registration paths.

Release 安装包已包含独立运行程序。解压后双击 `Install-macOS.command` 或 `Install-Windows.cmd`，安装无需配置 Python 或管理员权限。电脑需要安装 Google Chrome 和 Figma 桌面端。安装完成会打开中英文配置页，显示首次注册两个插件所需的路径。

| Platform / 系统 | Install location / 安装位置 | Starts on login / 登录后启动 |
| --- | --- | --- |
| macOS | `~/Library/Application Support/WebpageToFigma/` | User LaunchAgent / 用户级 LaunchAgent |
| Windows | `%LOCALAPPDATA%\WebpageToFigma\` | Current-user Startup folder / 当前用户启动文件夹 |

The installed Figma manifest is `plugin/manifest.json` and the unpacked Chrome extension is `browser-extension/` inside that location. Register these once using `START-HERE.html`. Updates reuse the same paths and preserve the pairing token and dedicated login profile. Reload the extension in Chrome and reopen the Figma plugin after updating.

安装后的 Figma 清单位于该目录下的 `plugin/manifest.json`，Chrome 扩展位于 `browser-extension/`。按 `START-HERE.html` 的说明首次注册即可。升级沿用固定路径，保留本机配对和专用登录配置。升级后请在 Chrome 中重新加载扩展，并重新打开 Figma 插件。

## Source development / 源码开发

Python 3.10 or newer can run setup directly. These commands validate or install a local checkout.

Python 3.10 及以上可直接运行源码安装器。

```sh
python3 renderer/setup.py install --dry-run --no-open
python3 renderer/setup.py install --no-open
python3 -m unittest discover -s renderer -p 'test_*.py'
```

Use `py -3` in place of `python3` on Windows. `--source PATH` selects an extracted package. `--support PATH --no-service --no-open` performs an isolated file installation without registering or starting a desktop service. `--port` selects a test service port. The product plugin uses port 47831.

Windows 可将 `python3` 替换为 `py -3`。`--source PATH` 指定解压后的包。`--support PATH --no-service --no-open` 用于隔离验证文件安装，省略桌面服务注册与启动。`--port` 可指定测试端口。产品插件使用 47831 端口。

Build the native runner from `renderer/setup.py` with PyInstaller `--onefile --name webfig-setup --paths renderer`. Place the resulting executable at `runtime/webfig-setup` on macOS or `runtime/webfig-setup.exe` on Windows. The runner supports `install`, `serve`, and `login` subcommands.

独立运行程序以 `renderer/setup.py` 为入口，使用 PyInstaller `--onefile --name webfig-setup --paths renderer` 构建。macOS 将产物放入 `runtime/webfig-setup`，Windows 放入 `runtime/webfig-setup.exe`。运行程序提供 `install`、`serve`、`login` 子命令。

## Login and service / 登录与服务

Run the installed `runtime/webfig-setup login https://example.com` (Windows uses `.exe`) to open a dedicated Chrome profile. Close that dedicated Chrome window before importing a URL from Figma. To capture a state in your everyday browser profile, use the toolbar extension.

运行安装目录中的 `runtime/webfig-setup login https://example.com`（Windows 文件名带 `.exe`）可打开专用 Chrome 登录窗口。用 Figma 网址入口采集前，请关闭该专用窗口。要采集日常浏览器里的登录状态，请使用工具栏扩展。

The service binds to `127.0.0.1:47831`. It pairs each installed Figma UI with a locally generated 64-character token. Capture and browser-launch requests require that token and a permitted Host and Origin. Configuration and browser profiles live under the install directory and are excluded from distribution. Installer shutdown requires the token and accepts local requests without an Origin header. `GET /health` supports an optional pairing header for installer verification.

服务仅绑定 `127.0.0.1:47831`。本机安装时生成 64 位令牌并写入配对后的 Figma 界面。采集和浏览器启动接口需要令牌、允许的 Host 和 Origin。本机配置和浏览器资料保存在安装目录中。安装器停止服务时也需要令牌，并仅接受没有 Origin 的本地请求。`GET /health` 可携带配对请求头供安装器验证。

To remove automatic startup, unload and remove `~/Library/LaunchAgents/com.webpagetofigma.renderer.plist` on macOS. On Windows, remove `WebpageToFigma.vbs` from your current-user Startup folder. Retain the install directory to keep your profile, or delete it after saving any needed data. Remove the development plugins from Chrome and Figma separately.

要取消自动启动，macOS 请卸载并移除 `~/Library/LaunchAgents/com.webpagetofigma.renderer.plist`。Windows 请移除当前用户启动文件夹中的 `WebpageToFigma.vbs`。保留安装目录可保留登录资料，需要删除时先保存所需数据。Chrome 和 Figma 中的开发插件可分别移除。


## Legacy HTML API / 旧版 HTML 接口

`POST /capture-html` remains available to older clients. A temporary Chrome profile lays out the submitted static document and relative assets; page scripts and external network assets are disabled. The 1.4.0 Figma panel has no HTML mode. Use the Chrome capture popup when the design depends on live application state.

本机接口 `POST /capture-html` 仍供旧客户端使用。渲染器在临时 Chrome 配置中布局提交的静态文档及相对路径资源，并禁用页面脚本和外部网络资源。1.4.0 Figma 面板没有 HTML 模式。页面依赖运行后的状态时，请在浏览器中打开页面，再用扩展采集。
