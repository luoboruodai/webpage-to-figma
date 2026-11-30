[English](INSTALL.md) · [简体中文](INSTALL.zh-CN.md)

# Install Webpage to Figma 1.3.0

1. Install Google Chrome 116+ and Figma Desktop. Get the ZIP for your processor from the [v1.3.0 release](https://github.com/luoboruodai/webpage-to-figma/releases/tag/v1.3.0). On a Mac, **About This Mac** lists either an Apple chip (arm64) or Intel (x64). On Windows, use the x64 package for an Intel or AMD PC.
2. Extract the whole ZIP. Double-click **Install-macOS.command** or **Install-Windows.cmd**. The script installs a local renderer, registers it to start when you log in, and pairs your Figma plugin. It runs under your account and includes its own runtime.
3. Follow the local **START-HERE.html** page opened by setup. In Chrome, go to `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the installed **browser-extension** folder. In Figma Desktop, open a design file and use **Plugins → Development → Import plugin from manifest…** to choose the installed **plugin/manifest.json**. Use the copy buttons in the guide to get the exact paths.
4. To try it, open a webpage in Chrome, click the extension icon and select **截图并采集当前状态**. In the Figma plugin, click **打开采集包** and open the downloaded ZIP. Alternatively, paste a URL in Figma and click **导入设计稿**.

## Try the included sample

In Figma choose **本地 HTML → 选择文件夹** and select the extracted `examples/field-notes` folder. Choose **自定义** and enter **720 × 480**, then import. Select “The high pass” with the text tool, or select the landscape frame to edit its gradient stops. For a single-file design you can choose an HTML file or paste the markup directly.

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
