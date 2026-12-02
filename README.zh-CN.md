[English](README.md) · [简体中文](README.zh-CN.md)

# Webpage to Figma · 网页转设计稿

把 Chrome 里打开的页面或网页链接导入 Figma，生成可编辑画板。导入后可以直接改标题、移动画框，也可以在填充面板里调整 CSS 渐变的色标。

**[下载 Mac 或 Windows 安装包](https://github.com/luoboruodai/webpage-to-figma/releases/tag/v1.4.0)** · [下载示例采集包](https://raw.githubusercontent.com/luoboruodai/webpage-to-figma/v1.4.0/examples/field-notes.webfig.zip) · [安装指南](docs/INSTALL.zh-CN.md)

![同一个 720 × 480 的 Field Notes 页面，左侧是 Chrome 原网页，右侧是导入后从 Figma 导出的画框](docs/media/webpage-to-figma.png)

两张图使用同一份 [Field Notes 源文件](examples/field-notes)。右图里有 12 个可编辑文字层、一组可调整色标的三色渐变，页脚只保留顶部描边。本次 Figma 环境把 Arial 匹配为 Inter、Georgia 匹配为 Noto Serif，标题字形的差别也保留在图中。

## 快速开始

准备 Figma 桌面版和 Google Chrome 116 或更高版本。完整解压对应的 ZIP，双击安装脚本。脚本会安装本机渲染器和运行环境，并与 Figma 插件配对。

| 电脑 | 安装包 | 双击运行 |
| --- | --- | --- |
| Apple 芯片 Mac | [下载 arm64 版](https://github.com/luoboruodai/webpage-to-figma/releases/download/v1.4.0/Webpage-to-Figma-1.4.0-macOS-arm64.zip) | `Install-macOS.command` |
| Intel 芯片 Mac | [下载 x64 版](https://github.com/luoboruodai/webpage-to-figma/releases/download/v1.4.0/Webpage-to-Figma-1.4.0-macOS-x64.zip) | `Install-macOS.command` |
| Intel 或 AMD 芯片 Windows | [下载 x64 版](https://github.com/luoboruodai/webpage-to-figma/releases/download/v1.4.0/Webpage-to-Figma-1.4.0-Windows-x64.zip) | `Install-Windows.cmd` |

首次安装会打开引导页，显示两个登记路径。在 Figma 设计文件里选择 **Plugins → Development → Import plugin from manifest…**，选中已安装的 `plugin/manifest.json`。在 Chrome 打开 `chrome://extensions`，开启**开发者模式**，点**加载已解压的扩展程序**，选择已安装的 `browser-extension` 文件夹。

浏览器弹窗首次默认选中「自适应」，按当前视口排版，导入 Figma 时画板适应网页内容。选择预设或「自定义」后，当前标签页会按所选宽高临时排版，采集后恢复原视口。Chrome 采集期间可能显示调试提示。新版 ZIP 记录所选尺寸，打开采集包即可沿用。

**动手改一次标题。** 安装包包含 `examples/field-notes.webfig.zip`。在 Figma 插件首页点**打开采集包**，选中这个 ZIP，双击 “The high pass” 即可改字。也可单独下载[示例采集包](https://raw.githubusercontent.com/luoboruodai/webpage-to-figma/v1.4.0/examples/field-notes.webfig.zip)。

## 根据手头的内容选择入口

| 你已有的内容 | 操作 |
| --- | --- |
| 一个网址，想看某个尺寸下的布局 | 选择**网页链接**，粘贴网址，选择九张可见尺寸卡片中的一种，再点**导入设计稿**。渲染器使用独立的 Chrome 配置。 |
| 已登录、已滚动或已展开菜单的标签页 | 在 Chrome 工具栏弹窗点**截图并采集当前状态**，回到 Figma 点**打开采集包**并选择下载的 ZIP。选择**自适应**可沿用当前视口。 |

尺寸以 3 × 3 卡片显示：桌面 1440 × 900、平板 768 × 1024、手机 390 × 844、笔记本 1280 × 832、演示 1920 × 1080、A4 794 × 1123、Letter 816 × 1056、自适应、自定义。**软件界面**标签目前显示「功能暂未开发，敬请期待」。

**可编辑的内容。** 文字会生成原生文字层，优先匹配 Chrome 实际绘制时使用的字体。图片可转为可替换填充，SVG 可转为矢量图层。支持的 CSS 线性和径向渐变可直接编辑色标，同色实线边框会保留各边宽度。已挂载的画框、裁切和支持的滚动区域保留原布局。

**采集范围。** 依赖 JavaScript、远程资源或登录状态时，请在 Chrome 打开页面后采集。采集包会包含页面内容及视口截图，分享私人页面前请先检查。尚未挂载的虚拟列表项、跨域内嵌页、视频、锥形或重复渐变等复杂样式可能与浏览器有差异。

### 检查还原效果

打开采集包，或用固定视口导入网址，然后点击 **与原网页截图对比**。插件按采集截图的分辨率导出可编辑画板，只要一个 RGB 通道不同，就在差异图上标亮该像素。九种尺寸都在面板中直接选择；导入结果为普通可编辑画板。

## 本地开发

使用 Python 3 构建插件，使用 Node.js 20 或更高版本运行 JavaScript 测试。渲染器测试会调用本机 Chrome。

```sh
python3 build.py --plugins-only
node --test tests/*.test.js
python3 -m unittest discover -s renderer -p 'test_*.py'
```

导入器位于 `src/`，工具栏弹窗位于 `browser-extension/`，本机渲染器位于 `renderer/`。渲染器仍保留 `/capture-html` 供旧客户端使用，当前 Figma 面板没有 HTML 模式。本地 HTML 与渐变转换参考了 [Open HTML to Figma](https://github.com/kevicebryan/open-htmltofigma)。[第三方声明](THIRD-PARTY.md) · [渲染服务](renderer/README.md) · [更新记录](CHANGELOG.md) · [反馈问题](https://github.com/luoboruodai/webpage-to-figma/issues)
