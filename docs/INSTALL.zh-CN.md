[English](INSTALL.md) · [简体中文](INSTALL.zh-CN.md)

# 安装 Webpage to Figma 1.4.0

从 [v1.4.0 发布页](https://github.com/luoboruodai/webpage-to-figma/releases/tag/v1.4.0)下载适合电脑的安装包。

1. 先安装 Google Chrome 116 或以上版本、Figma 桌面端。准备与你电脑芯片对应的 1.4.0 ZIP。Mac 可通过「关于本机」查看 Apple 芯片（arm64）或 Intel 芯片（x64）。Intel、AMD 芯片的 Windows 电脑选择 Windows x64。
2. 完整解压后，双击 **Install-macOS.command** 或 **Install-Windows.cmd**。脚本将本机渲染器安装到当前用户目录，配置登录时启动，并完成 Figma 插件配对。运行环境已包含在安装包里。
3. 按自动打开的本地 **START-HERE.html** 完成首次登记。Chrome 地址栏输入 `chrome://extensions`，开启**开发者模式**，点**加载已解压的扩展程序**，选中安装后的 **browser-extension** 文件夹。Figma 桌面端打开设计文件，选择 **Plugins → Development → Import plugin from manifest…**，选中安装后的 **plugin/manifest.json**。引导页可分别复制这两个路径。
4. 在 Chrome 打开一个网页，点扩展图标 → **截图并采集当前状态**。回到 Figma 点**打开采集包**，选择下载的 ZIP。也可以在 Figma 粘贴网址，直接点**导入设计稿**。

浏览器弹窗首次默认选中「自适应」，按当前视口排版，导入 Figma 时画板适应网页内容。选择预设或「自定义」后，当前标签页会按所选宽高临时排版，采集后恢复原视口。Chrome 采集期间可能显示调试提示。新版 ZIP 记录所选尺寸，打开采集包即可沿用。

## 用随包样例开始

在 Figma 点**打开采集包**，选择解压目录里的 `examples/field-notes.webfig.zip`。用文字工具选中“The high pass”即可改字，选中山景画框即可调整渐变色标。样例按包内保存的尺寸导入。**软件界面**标签目前显示敬请期待的空状态。

## 安装位置

| 系统 | 当前用户的安装目录 |
| --- | --- |
| macOS | `~/Library/Application Support/WebpageToFigma/` |
| Windows | `%LOCALAPPDATA%\WebpageToFigma\` |

以后可以从这个目录重新打开 **START-HERE.html**。Mac 的文件选择器按 **⌘⇧G** 可粘贴路径，Windows 的文件选择器可直接在位置栏粘贴路径。

## 升级与排查

完整解压新版 ZIP，再次双击安装脚本即可原位升级。原有配对和专用 Chrome 配置会保留。重新打开 Figma 插件，在 Chrome 的扩展卡片点**重新加载**。如果曾从下载目录登记 Figma 插件，请改用引导页给出的安装后清单。

网址导入连接失败时，重新运行安装器并确认已安装 Google Chrome。本机服务使用回环端口 **47831**。要保存已登录网站，可在日常使用的 Chrome 中打开目标页，通过扩展图标采集。

安装包未做商业代码签名或 Apple 公证。系统请求确认时，可通过 Release 中的 **SHA256SUMS.txt** 核对下载文件，再通过系统设置批准该文件。单位管理的设备需遵循管理员的安装策略。

## 比较还原结果

用固定视口导入带参考 PNG 的采集包或网址后，点「与原网页截图对比」。插件按参考截图的像素尺寸导出当前画板，逐坐标比较白底合成后的 RGB 值。亮色标出不一致的位置。自适应长画板与参考视口范围不同时会提示尺寸不符。页面中的文字仍为可编辑图层。

导入结果是普通可编辑画板。桌面、平板、手机、笔记本、演示、A4、Letter、自适应、自定义九张尺寸卡片以 3 × 3 方式直接显示。打开新版浏览器采集包时沿用包内尺寸。旧包仍按 Figma 面板的选择决定是否展开为完整内容范围。
