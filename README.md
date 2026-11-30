[English](README.md) · [简体中文](README.zh-CN.md)

![Webpage to Figma — a browser page becomes editable text, images and frames](docs/media/webpage-to-figma.png)

# Webpage to Figma

Bring a webpage into Figma with text you can rewrite, images you can replace, and frames you can rearrange. Paste a URL to render a fresh page, or capture the Chrome tab you already have open to keep its current scroll position and expanded content.

**[Download v1.2.0](https://github.com/luoboruodai/webpage-to-figma/releases/tag/v1.2.0)** · [Installation guide](docs/INSTALL.md) · [Release notes](docs/releases/v1.2.0.md)

## Install

Use Figma Desktop and Google Chrome 116 or later. The installer includes the local renderer and its runtime. Choose the ZIP for your computer and extract the entire folder.

| Computer | Download | Double-click |
| --- | --- | --- |
| Mac with Apple silicon | [macOS arm64 ZIP](https://github.com/luoboruodai/webpage-to-figma/releases/download/v1.2.0/Webpage-to-Figma-1.2.0-macOS-arm64.zip) | `Install-macOS.command` |
| Mac with an Intel processor | [macOS Intel ZIP](https://github.com/luoboruodai/webpage-to-figma/releases/download/v1.2.0/Webpage-to-Figma-1.2.0-macOS-x64.zip) | `Install-macOS.command` |
| Windows on Intel or AMD | [Windows x64 ZIP](https://github.com/luoboruodai/webpage-to-figma/releases/download/v1.2.0/Webpage-to-Figma-1.2.0-Windows-x64.zip) | `Install-Windows.cmd` |

The script installs and pairs the components for your user account. Finish the two host approvals once:

1. In a Figma Desktop design file, use **Plugins → Development → Import plugin from manifest…** and select the installed `plugin/manifest.json`.
2. In Chrome, open `chrome://extensions`, turn on **Developer mode**, select **Load unpacked**, and choose the installed `browser-extension` folder. Pin the extension for quick access.

The installer shows both locations. GitHub’s **Source code** archives are for building the project. The ZIPs in the table include the ready-to-run installer.

## Two ways to import

| What you want to keep | How to capture it |
| --- | --- |
| A page at a particular width | Run **Webpage to Figma** in Figma, paste its URL, choose desktop, tablet, phone or content-fit sizing, then select **导入设计稿** (Import). The local renderer opens a separate Chrome profile. |
| The state of a tab you’re using | Set the page up in Chrome. Click the extension → **截图并采集当前状态** (Capture). In Figma, choose **打开采集包** (Open capture) and select the downloaded ZIP. |

The toolbar popup preserves the page’s viewport. Capture can finish downloading after the popup closes. Each capture package carries its reference screenshot, mounted page elements, styles and image assets. You can reopen it later or give it to a teammate.

## What you can edit

- **Text** becomes native Figma text. URL imports use the fonts Chrome actually rendered where Figma has them. Missing fonts fall back to the page’s available alternatives.
- **Images and SVGs** become image fills and vectors where supported. Compatible images keep the original alongside a reference-matched fill.
- **Layout** retains frames, positions, clipping and supported scroll areas. Content-fit sizing expands the mounted content of long pages.

Only mounted content is available to capture. Virtualized items, cross-origin frames, video, complex CSS and font rendering can differ. The captured state is a design snapshot. Review captures before sharing, especially if the page displays personal information or filled forms.

## Develop

Build the plugin from the public sources with Python 3. Use Node.js 20+ to run the JavaScript tests.

```sh
python3 build.py --plugins-only
node --test tests/*.test.js
python3 -m unittest discover -s renderer -p 'test_*.py'
```

The Figma importer lives in `src/`, the Chrome extension in `browser-extension/`, and the local URL renderer in `renderer/`. The native release pipeline builds on each target OS. [Local renderer](renderer/README.md) · [Third-party notices](THIRD-PARTY.md) · [Report an issue](https://github.com/luoboruodai/webpage-to-figma/issues)
