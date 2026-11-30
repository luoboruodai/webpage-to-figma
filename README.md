[English](README.md) · [简体中文](README.zh-CN.md)

# Webpage to Figma

Bring a Chrome tab, a URL or local HTML into Figma. Rewrite the headline, move a frame or change the color stops of a CSS gradient on the canvas.

**[Download for Mac or Windows](https://github.com/luoboruodai/webpage-to-figma/releases/tag/v1.3.0)** · [Try the sample capture](https://raw.githubusercontent.com/luoboruodai/webpage-to-figma/v1.3.0/examples/field-notes.webfig.zip) · [Installation guide](docs/INSTALL.md)

![Field Notes at 720 by 480. Chrome source on the left and the actual Figma frame export on the right.](docs/media/webpage-to-figma.png)

Both views use the same [Field Notes HTML and CSS](examples/field-notes). The Figma export contains 12 editable text layers, a native three-stop gradient and a top-only footer stroke. The session used Inter for Arial and Noto Serif for Georgia. Those substitutions are visible in the comparison.

## Quick start

Use Figma Desktop and Google Chrome 116 or newer. Extract the entire ZIP for your computer, then double-click the installer. It sets up and pairs the local renderer and includes its runtime.

| Computer | Installer ZIP | Double-click |
| --- | --- | --- |
| Mac · Apple silicon | [Download arm64](https://github.com/luoboruodai/webpage-to-figma/releases/download/v1.3.0/Webpage-to-Figma-1.3.0-macOS-arm64.zip) | `Install-macOS.command` |
| Mac · Intel | [Download x64](https://github.com/luoboruodai/webpage-to-figma/releases/download/v1.3.0/Webpage-to-Figma-1.3.0-macOS-x64.zip) | `Install-macOS.command` |
| Windows · Intel or AMD | [Download x64](https://github.com/luoboruodai/webpage-to-figma/releases/download/v1.3.0/Webpage-to-Figma-1.3.0-Windows-x64.zip) | `Install-Windows.cmd` |

On first install, the setup guide shows two paths to register. In a Figma design file, choose **Plugins → Development → Import plugin from manifest…** and select the installed `plugin/manifest.json`. In Chrome, open `chrome://extensions`, enable **Developer mode** and **Load unpacked** from the installed `browser-extension` folder.

**Try an edit.** Download the [sample capture ZIP](https://raw.githubusercontent.com/luoboruodai/webpage-to-figma/v1.3.0/examples/field-notes.webfig.zip). Run the plugin and choose **打开采集包** (Open capture). Double-click “The high pass” and type a new title. To reproduce the browser side of the comparison, choose **本地 HTML → 选择文件夹**, select the included `examples/field-notes` folder and set a custom size of **720 × 480**.

## Choose your source

| Starting point | In the plugin |
| --- | --- |
| A URL at a particular viewport | Choose **网页链接**, paste the URL, pick a desktop, tablet, phone, content-fit or custom size, then select **导入设计稿**. The local renderer uses a separate Chrome profile. |
| An open tab with a menu expanded or a signed-in view | In the Chrome toolbar popup, choose **截图并采集当前状态**. Open the downloaded ZIP in Figma with **打开采集包**. The popup keeps the viewport width intact. |
| An HTML snippet, file or folder | Choose **本地 HTML**. Paste markup, select a file, or choose the folder containing the HTML and its relative stylesheets, images and fonts. For multiple HTML files, select an entry page. |

**What carries over.** Text maps to native text layers. The importer uses the fonts Chrome rendered when available in Figma. Images can become replaceable fills, SVGs can become vectors, and supported linear and radial CSS backgrounds become editable gradient fills. Same-color solid borders retain individual side widths. Mounted frames, clipping and supported scroll areas retain their layout.

**Capture boundaries.** Local HTML renders statically with the assets you select. Use the Chrome popup for pages that need JavaScript, remote assets or a signed-in session. The archive contains the captured content and a viewport reference image. Check its contents before sharing a private tab. Virtualized items outside the mounted DOM, cross-origin frames, video and complex gradients such as conic or repeating patterns can differ from the browser.

## Development

Build with Python 3 and run the JavaScript suite with Node.js 20+. The renderer tests use an installed Chrome.

```sh
python3 build.py --plugins-only
node --test tests/*.test.js
python3 -m unittest discover -s renderer -p 'test_*.py'
```

The importer lives in `src/`, the toolbar popup in `browser-extension/` and the renderer in `renderer/`. The HTML and gradient work draws on [Open HTML to Figma](https://github.com/kevicebryan/open-htmltofigma). [Attribution](THIRD-PARTY.md) · [Renderer setup](renderer/README.md) · [Release history](CHANGELOG.md) · [Report an issue](https://github.com/luoboruodai/webpage-to-figma/issues)
