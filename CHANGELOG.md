# Changelog · 更新日志

## 1.4.0

- Chrome and Figma show the same nine artboard sizes. The Chrome popup captures the current tab at its selected CSS viewport, or preserves the current layout with content-fit. The ZIP records this choice for import. After a fixed-size capture, the extension restores the original tab viewport and scroll position.
- Figma 与 Chrome 均以九张卡片展示画板尺寸。浏览器弹窗支持按所选 CSS 视口采集当前页面，也可选择自适应以保留当前布局。新版 ZIP 记录该选择，固定尺寸采集后恢复标签页原来的视口和滚动位置。
- The Figma panel has **网页链接 / 软件界面** tabs, with the software tab marked coming soon. Imports create editable frames without a component option. A capture ZIP or fixed-size URL import can be compared with its reference PNG pixel by pixel. The Chrome popup uses a transparent toolbar icon and a compact theme-aware layout.
- Figma 面板使用「网页链接／软件界面」标签，软件界面目前显示敬请期待。导入普通可编辑画板，不再提供主组件选项。可用参考截图逐像素对比采集包或固定尺寸的网址导入结果。浏览器弹窗使用透明工具栏图标与紧凑的明暗主题界面。
- The package includes `examples/field-notes.webfig.zip`. The local renderer retains `/capture-html` for existing clients, while the current panel focuses on URL and ZIP import.
- 安装包内含 `examples/field-notes.webfig.zip`。本地渲染器保留 `/capture-html` 兼容旧客户端，当前面板以网址和采集包为入口。

[Release notes · 版本说明](docs/releases/v1.4.0.md)

## 1.3.0

- Import static HTML from pasted markup, a file, or a folder with local assets. Set a custom viewport, edit supported linear and radial gradient stops, and preserve individual widths on same-color solid borders.
- 支持粘贴 HTML 源码、导入文件或带资源的文件夹，并可自定义视口尺寸。支持的线性和径向渐变可编辑色标，同色实线支持分边描边。
- Try the [Field Notes sample](examples/field-notes) or open the [capture ZIP · 示例采集包](examples/field-notes.webfig.zip) in Figma.

[Release notes · 版本说明](docs/releases/v1.3.0.md)

## 1.2.0

- Native double-click setup for Windows x64, Apple silicon Macs and Intel Macs, with a bundled renderer runtime and a local host-registration guide.
- Windows x64、Apple 芯片和 Intel 芯片 Mac 可双击安装。内置运行环境，并通过本地引导页完成首次登记。

[Release notes · 版本说明](docs/releases/v1.2.0.md)

## 1.1.0

- Chrome toolbar popup captures a live page without resizing its viewport. Closing the popup after capture starts allows the ZIP download to finish in the background.
- Chrome 工具栏弹窗可保留网页视口，开始采集后收起弹窗仍可完成下载。
