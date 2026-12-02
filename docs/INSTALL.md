[English](INSTALL.md) · [简体中文](INSTALL.zh-CN.md)

# Install Webpage to Figma 1.4.0

Download the [v1.4.0 installer](https://github.com/luoboruodai/webpage-to-figma/releases/tag/v1.4.0) for your computer.

1. Install Google Chrome 116+ and Figma Desktop. Use the 1.4.0 ZIP for your processor. On a Mac, **About This Mac** lists either an Apple chip (arm64) or Intel (x64). On Windows, use the x64 package for an Intel or AMD PC.
2. Extract the whole ZIP. Double-click **Install-macOS.command** or **Install-Windows.cmd**. The script installs a local renderer, registers it to start when you log in, and pairs your Figma plugin. It runs under your account and includes its own runtime.
3. Follow the local **START-HERE.html** page opened by setup. In Chrome, go to `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the installed **browser-extension** folder. In Figma Desktop, open a design file and use **Plugins → Development → Import plugin from manifest…** to choose the installed **plugin/manifest.json**. Use the copy buttons in the guide to get the exact paths.
4. To try it, open a webpage in Chrome, click the extension icon and select **截图并采集当前状态**. In the Figma plugin, click **打开采集包** and open the downloaded ZIP. Alternatively, paste a URL in Figma and click **导入设计稿**.

In the Chrome popup, choose an artboard size before capturing. **自适应** (content fit) keeps the current layout and fits the Figma frame to the captured content. A preset or **自定义** (custom) temporarily lays out the live tab at that CSS width and height. Chrome may show its debugging banner during capture. On import, Figma reads the frame mode from the new ZIP.

## Try the included sample

In Figma choose **打开采集包** and select `examples/field-notes.webfig.zip` from the extracted installer package. Select “The high pass” with the text tool, or select the landscape frame to edit its gradient stops. The plugin opens the sample at its captured size. The **软件界面** tab is a coming-soon placeholder.

## Installed files

| Platform | User installation folder |
| --- | --- |
| macOS | `~/Library/Application Support/WebpageToFigma/` |
| Windows | `%LOCALAPPDATA%\WebpageToFigma\` |

You can reopen **START-HERE.html** inside this folder. In a macOS file picker, press **⌘⇧G** to enter a path. In a Windows file picker, paste a path in the location field.

## Upgrade or troubleshoot

Extract the new platform ZIP and double-click its installer. Your pairing and dedicated Chrome profile are preserved. Reopen the Figma plugin, and select **Reload** on the extension’s card in Chrome. If you registered the manifest inside a download folder, register the installed manifest shown in the guide.

If URL import cannot connect, rerun the installer and check that Google Chrome is installed. The service listens on loopback port **47831**. To capture a signed-in page, open it in your regular Chrome and use the toolbar extension.

The installers have no commercial code signature or Apple notarization. If your OS prompts for approval, verify the ZIP against the release’s **SHA256SUMS.txt** before approving this file in system settings. On managed devices, your administrator’s installation policy applies.

## Compare an import with its capture

After importing a fixed viewport with a reference PNG, choose **与原网页截图对比**. The plugin exports the current frame at the capture's pixel dimensions and checks each RGB triplet on a white background. Bright pixels mark differences. A full-content frame with different bounds cannot be scored against a viewport screenshot. Text remains editable.

Imports create ordinary editable frames. All nine size cards are visible in a 3 × 3 grid: desktop, tablet, phone, laptop, presentation, A4, Letter, content-fit and custom. Older ZIPs follow the Figma panel’s content-fit choice. New browser captures use the choice saved in the ZIP.
