"""Build the local Figma plugin and its installable folder using Python 3."""
from pathlib import Path
from urllib.parse import quote
import html
import os
import sys
import zipfile

project = Path(__file__).resolve().parent
src = project / "src"
code = "\n\n".join((src / name).read_text(encoding='utf-8') for name in ("fonts.js", "ink.js", "edge.js", "import.js", "main.js"))
(project / "code.js").write_bytes(code.encode("utf-8"))
extension = project / "browser-extension"
archive_script = (src / "vendor/fflate-0.8.2.js").read_text(encoding='utf-8') + "\n" + (src / "archive.js").read_text(encoding='utf-8')
(extension / "archive.js").write_bytes(archive_script.encode("utf-8"))
(extension / "capture.js").write_bytes((src / "capture.js").read_bytes())
(extension / "fflate-LICENSE").write_bytes((src / "vendor/fflate-LICENSE").read_bytes())
(extension / "open-htmltofigma-LICENSE").write_bytes((src / "vendor/open-htmltofigma-LICENSE").read_bytes())
panel_script = "\n".join([archive_script, (src / "media-corners.js").read_text(encoding='utf-8'), (src / "panel.js").read_text(encoding='utf-8')])


def render_panel(name, default_size):
    picker = (src / "size-picker.html").read_text(encoding='utf-8').strip()
    value = f'value="{default_size}"'
    picker = picker.replace(value, value + " checked", 1)
    template = (src / name).read_text(encoding='utf-8')
    return template.replace("__SIZE_PICKER__", picker).replace(
        "__SIZE_PICKER_CSS__", (src / "size-picker.css").read_text(encoding='utf-8').strip())


(extension / "panel.html").write_bytes(render_panel("browser-panel.html", "content").encode("utf-8"))
panel = render_panel("panel.html", "1440x900")
panel = panel.replace("__BRAND_MARK__", (src / "brand-mark.svg").read_text(encoding='utf-8').strip())
panel = panel.replace("__PANEL_JS__", panel_script)
(project / "ui.html").write_bytes(panel.encode("utf-8"))
script = (src / "capture.js").read_text(encoding='utf-8')
bookmark = "javascript:" + quote("void " + script[script.index("(async function"):], safe="()!~*'-._")
guide = """<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>网页采集书签 · Webpage to Figma</title>
<style>body{max-width:640px;margin:12vh auto;padding:0 24px;background:#faf9f7;color:#222;font:16px/1.7 system-ui,sans-serif}h1{font-size:30px;line-height:1.3}li{margin:.7em 0}a{display:inline-block;color:#fff;background:#171717;padding:9px 21px;border-radius:9px;text-decoration:none;font-weight:600}small{color:#666}</style>
<h1>网页采集书签</h1><p>把下面的按钮拖到浏览器书签栏。</p><a href="BOOKMARK">采集到 Figma</a>
<ol><li>在桌面浏览器里打开目标网页，切到要保存的语言和界面状态。</li><li>点击刚保存的书签，浏览器会下载一个 JSON 采集文件。</li><li>在 Figma 运行 <b>Webpage to Figma</b>，在首页点击「打开采集包」，选择下载的 JSON。</li></ol>
<small>采集当前页面已加载的内容。虚拟列表仅包含当前挂载的项目。需要登录的网页可在登录后采集。浏览器限制读取的图片会在导入结果中列出。</small></html>"""
(project / "网页采集.html").write_bytes(guide.replace("BOOKMARK", html.escape(bookmark, quote=True)).encode("utf-8"))
if "--plugins-only" in sys.argv[1:]:
    print("Built the Figma plugin and Chrome extension.")
    sys.exit(0)
members = ["examples/field-notes.webfig.zip", "examples/field-notes/index.html", "examples/field-notes/theme.css", "Install-macOS.command", "Install-Windows.cmd", "manifest.json", "code.js", "网页采集.html", "使用说明.md", "src/capture.js"]
members.extend("renderer/" + name for name in ("install.command", "install.py", "setup.py", "server.py", "login.command"))
members.extend("browser-extension/" + name for name in
               ("manifest.json", "background.js", "bridge.js", "panel.html", "panel.css", "panel.js",
                "icon-16.png", "icon-32.png", "capture-runtime.html", "capture-runtime.js", "archive.js", "capture.js", "fflate-LICENSE","open-htmltofigma-LICENSE"))
archive = project / "Webpage-to-Figma.zip"
temporary = archive.with_suffix(".zip.tmp")
with zipfile.ZipFile(temporary, "w", zipfile.ZIP_DEFLATED) as out:
    out.writestr("Webpage-to-Figma/ui.html", panel)
    for member in members:
        out.write(project / member, "Webpage-to-Figma/" + member)
os.replace(temporary, archive)
print("Built Webpage-to-Figma.zip")
