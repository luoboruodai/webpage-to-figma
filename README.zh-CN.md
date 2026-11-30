[English](README.md) · [简体中文](README.zh-CN.md)

![Webpage to Figma，将网页转换为可编辑的文字、图片和画框](docs/media/webpage-to-figma.png)

# Webpage to Figma · 网页转设计稿

把网页带进 Figma，直接改文字、换图片、调整画框。粘贴链接可以按指定尺寸重新渲染；想保留登录后的界面、展开的菜单或滚动位置，可以直接采集当前 Chrome 标签页。

**[下载 v1.2.0](https://github.com/luoboruodai/webpage-to-figma/releases/tag/v1.2.0)** · [安装指南](docs/INSTALL.zh-CN.md) · [版本说明](docs/releases/v1.2.0.md)

## 安装

准备好 Figma 桌面端和 Google Chrome 116 或以上版本。从下表选择对应安装包，完整解压到一个文件夹。包内已带本机渲染器和运行环境。

| 电脑 | 下载 | 双击运行 |
| --- | --- | --- |
| Apple 芯片 Mac | [macOS arm64 安装包](https://github.com/luoboruodai/webpage-to-figma/releases/download/v1.2.0/Webpage-to-Figma-1.2.0-macOS-arm64.zip) | `Install-macOS.command` |
| Intel 芯片 Mac | [macOS Intel 安装包](https://github.com/luoboruodai/webpage-to-figma/releases/download/v1.2.0/Webpage-to-Figma-1.2.0-macOS-x64.zip) | `Install-macOS.command` |
| Intel 或 AMD 芯片 Windows | [Windows x64 安装包](https://github.com/luoboruodai/webpage-to-figma/releases/download/v1.2.0/Webpage-to-Figma-1.2.0-Windows-x64.zip) | `Install-Windows.cmd` |

脚本会把组件安装到当前用户目录，配对 Figma 插件和本机服务，并显示两个登记位置。首次使用时各确认一次：

1. 在 Figma 桌面端打开设计文件，选择 **Plugins → Development → Import plugin from manifest…**，选中安装目录里的 `plugin/manifest.json`。
2. 在 Chrome 打开 `chrome://extensions`，开启**开发者模式**，点**加载已解压的扩展程序**，选择安装目录里的 `browser-extension` 文件夹。可以将图标固定到工具栏。

日常使用和原位升级都沿用这两个位置。GitHub 页面底部的 **Source code** 提供开发源码，双击安装请选择上表的 ZIP。

## 两种导入方式

| 要保存的内容 | 操作 |
| --- | --- |
| 指定尺寸的网页 | 在 Figma 打开 **Webpage to Figma**，粘贴链接，选择桌面、平板、手机或按内容自适应，然后点**导入设计稿**。本机渲染器使用专用 Chrome 配置。 |
| 已打开网页的当前状态 | 在 Chrome 调好页面，点扩展图标 → **截图并采集当前状态**。回到 Figma 点**打开采集包**，选择下载的 ZIP。 |

采集弹窗保留网页原有宽度；开始采集后可以收起弹窗。采集包保存当时的视口截图、已挂载元素、样式和图片，可以离线重开，也可以交给同事继续设计。

## 导入后可以改什么

- **文字**会生成原生 Figma 文字层。网址导入优先匹配 Chrome 实际绘制时用到的字体，本机缺少字体时按网页的备选字体匹配。
- **图片和 SVG** 会尽可能转为可替换填充和矢量图层。符合条件的图片同时保留原图和按浏览器绘制结果校准的填充。
- **布局**保留画框、坐标、裁切和支持的滚动区域。长页可选择自适应尺寸，展开已经挂载的内容。

虚拟列表尚未加载的项目、跨域内嵌页、视频、复杂 CSS 和字体抗锯齿会影响还原效果。生成的是当前状态的设计快照。分享采集包前，请检查页面中可见的个人内容和已填表单。

## 本地开发

使用 Python 3 构建插件，使用 Node.js 20 或更高版本运行 JavaScript 测试。

```sh
python3 build.py --plugins-only
node --test tests/*.test.js
python3 -m unittest discover -s renderer -p 'test_*.py'
```

Figma 导入器在 `src/`，Chrome 扩展在 `browser-extension/`，本机渲染器在 `renderer/`。发布流程在各目标系统构建原生程序。[渲染服务](renderer/README.md) · [第三方声明](THIRD-PARTY.md) · [反馈问题](https://github.com/luoboruodai/webpage-to-figma/issues)
