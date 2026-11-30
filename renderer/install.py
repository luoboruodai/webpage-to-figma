#!/usr/bin/env python3
"""Install a paired plugin, browser extension, and per-user renderer."""

import argparse
import html
import http.client
import json
import os
from pathlib import Path
import plistlib
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import webbrowser

LABEL = 'com.webpagetofigma.renderer'
MARKER = '__WEB_TO_FIGMA_RENDERER_TOKEN__'
EXTENSION_FILES = ('manifest.json', 'background.js', 'bridge.js', 'panel.html', 'panel.css', 'panel.js',
                   'icon-16.png', 'icon-32.png', 'capture-runtime.html', 'capture-runtime.js',
                   'capture.js', 'archive.js', 'fflate-LICENSE', 'open-htmltofigma-LICENSE')


def valid_token(token):
    return isinstance(token, str) and len(token) == 64 and all(c in '0123456789abcdef' for c in token)


def existing_token(config):
    if not config.exists():
        return None
    token = json.loads(config.read_text(encoding='utf-8')).get('token')
    if not valid_token(token):
        raise ValueError('Existing renderer config has an invalid token. Preserve the config and repair it before installing.')
    return token


def write_private_json(path, data):
    descriptor, temporary = tempfile.mkstemp(prefix='.config-', dir=path.parent)
    try:
        with os.fdopen(descriptor, 'w', encoding='utf-8') as output:
            json.dump(data, output)
            output.write('\n')
        os.replace(temporary, path)
        os.chmod(path, 0o600)
    finally:
        Path(temporary).unlink(missing_ok=True)


def default_support():
    if sys.platform == 'win32':
        return Path(os.environ['LOCALAPPDATA']) / 'WebpageToFigma'
    return Path.home() / 'Library/Application Support/WebpageToFigma'


def request_service(port, token, stop=False):
    connection = http.client.HTTPConnection('127.0.0.1', port, timeout=2)
    headers = {'X-Web-To-Figma-Token': token}
    try:
        if stop:
            headers['Content-Type'] = 'application/json'
            connection.request('POST', '/shutdown', '{}', headers)
        else:
            connection.request('GET', '/health', headers=headers)
        response = connection.getresponse()
        result = json.loads(response.read())
        return response.status == 200 and result.get('stopping' if stop else 'status') == (True if stop else 'ok')
    except (OSError, ValueError, http.client.HTTPException):
        return False
    finally:
        connection.close()


def port_in_use(port):
    try:
        with socket.create_connection(('127.0.0.1', port), timeout=.3):
            return True
    except OSError:
        return False


def wait_service(port, token, present=True):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if (request_service(port, token) if present else not port_in_use(port)):
            return
        time.sleep(.15)
    raise RuntimeError('Renderer did not ' + ('start' if present else 'stop') + '. Check the renderer service logs and rerun setup.')


def service_command(support, port):
    runner = support / 'runtime' / ('webfig-setup.exe' if sys.platform == 'win32' else 'webfig-setup')
    command = [str(runner), 'serve'] if runner.is_file() else [sys.executable, str(support / 'renderer/server.py')]
    return command + ['--config', str(support / 'renderer/config.json'),
                      '--capture-script', str(support / 'renderer/capture.js'),
                      '--profile', str(support / 'renderer/profile'), '--port', str(port)]


def windows_startup():
    return Path(os.environ['APPDATA']) / 'Microsoft/Windows/Start Menu/Programs/Startup/WebpageToFigma.vbs'


def start_service(support, launch_agent, port):
    command = service_command(support, port)
    renderer = support / 'renderer'
    if sys.platform == 'darwin':
        launch_agent.parent.mkdir(parents=True, exist_ok=True)
        definition = {'Label': LABEL, 'ProgramArguments': command, 'RunAtLoad': True, 'KeepAlive': True,
                      'EnvironmentVariables': {'PYINSTALLER_RESET_ENVIRONMENT': '1'},
                      'StandardOutPath': str(renderer / 'service.log'),
                      'StandardErrorPath': str(renderer / 'service-error.log')}
        with launch_agent.open('wb') as output:
            plistlib.dump(definition, output)
        domain = 'gui/' + str(os.getuid())
        subprocess.run(['launchctl', 'bootstrap', domain, str(launch_agent)], check=True)
        subprocess.run(['launchctl', 'kickstart', '-k', domain + '/' + LABEL], check=True)
    else:
        startup = windows_startup()
        startup.parent.mkdir(parents=True, exist_ok=True)
        line = subprocess.list2cmdline(command).replace('"', '""')
        startup.write_text('Set shell = CreateObject("WScript.Shell")\r\nshell.Environment("PROCESS")("PYINSTALLER_RESET_ENVIRONMENT") = "1"\r\nshell.Run "' + line + '", 0, False\r\n', encoding='utf-16')
        environment = dict(os.environ, PYINSTALLER_RESET_ENVIRONMENT='1')
        with (renderer / 'service.log').open('ab') as log:
            subprocess.Popen(command, stdout=log, stderr=log, creationflags=subprocess.CREATE_NO_WINDOW,
                             env=environment, close_fds=True)


def stop_service(support, launch_agent, port, token):
    if sys.platform == 'darwin' and launch_agent.exists():
        subprocess.run(['launchctl', 'bootout', 'gui/' + str(os.getuid()), str(launch_agent)],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
    if not port_in_use(port):
        return
    if not request_service(port, token):
        raise RuntimeError('Port ' + str(port) + ' is occupied by another service or pairing. No installation files were replaced.')
    if not request_service(port, token, stop=True):
        raise RuntimeError('The running renderer cannot stop automatically. Sign out and back in, then rerun setup.')
    wait_service(port, token, present=False)
    if sys.platform == 'win32':
        time.sleep(.5)


def write_guide(support):
    manifest = str(support / 'plugin/manifest.json')
    extension = str(support / 'browser-extension')
    guide = support / 'START-HERE.html'
    template = '''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Webpage to Figma · Setup</title>
<style>body{margin:48px auto;padding:0 24px;max-width:720px;background:#191e1b;color:#eff4f0;font:16px/1.65 system-ui,sans-serif}h1{font-size:36px;line-height:1.2}h2{margin-top:32px;font-size:22px}code{display:block;padding:14px 16px;background:#252e28;border:1px solid #455548;border-radius:10px;overflow-wrap:anywhere}button,a{font:inherit;color:#92e9b1}button{margin-top:12px;border:1px solid #526958;background:transparent;border-radius:6px;padding:7px 12px;cursor:pointer}small{color:#bdc9bf}.en{color:#bdc9bf}hr{border:0;border-top:1px solid #354039;margin:32px 0}</style>
<h1>Webpage to Figma</h1><p>安装配置已完成。首次使用，请完成下面两次宿主注册。</p><p class="en">Setup is complete. Register the two plugins once using the paths below.</p>
<h2>1 · Chrome</h2><p>在 Chrome 地址栏打开 <b>chrome://extensions</b>，开启「开发者模式」，点击「加载已解压的扩展程序」，选择此文件夹。</p><p class="en">Open <b>chrome://extensions</b> in Chrome. Enable Developer mode, choose Load unpacked, and select this folder.</p><code id="extension">EXTENSION</code><button onclick="copyPath('extension',this)">复制路径 · Copy path</button>
<h2>2 · Figma Desktop</h2><p>进入一个 Design 文件，在菜单 Plugins → Development → Import plugin from manifest 中选择下面的文件。</p><p class="en">Open a Design file. Choose Plugins → Development → Import plugin from manifest and select this file.</p><code id="manifest">MANIFEST</code><button onclick="copyPath('manifest',this)">复制路径 · Copy path</button>
<hr><p>在网页点 Chrome 工具栏里的扩展图标，采集当前状态并下载 ZIP。在 Figma 插件中打开采集包，即可创建可编辑图层。</p><p class="en">Click the extension icon in Chrome to capture the current page and download a ZIP. Open that capture package in the Figma plugin to create editable layers.</p><p><small>升级时重新双击安装脚本，在 Chrome 扩展管理页点「重新加载」，并重新运行 Figma 插件。已保存的专用登录配置保留。</small></p><p class="en"><small>For updates, rerun setup, reload the Chrome extension, and reopen the Figma plugin. Your dedicated login profile is preserved.</small></p>
<script>async function copyPath(id,button){const value=document.getElementById(id).textContent;try{await navigator.clipboard.writeText(value);button.textContent='已复制 · Copied'}catch(error){const range=document.createRange();range.selectNodeContents(document.getElementById(id));const selection=getSelection();selection.removeAllRanges();selection.addRange(range);button.textContent='请复制所选路径 · Copy selected path'}}</script></html>'''
    guide.write_text(template.replace('EXTENSION', html.escape(extension)).replace('MANIFEST', html.escape(manifest)), encoding='utf-8')
    return guide


def install(source, support, launch_agents=None, dry_run=False, start=True, open_guide=True, port=47831):
    source, support = Path(source).resolve(), Path(support).resolve()
    if sys.platform not in ('darwin', 'win32') and start:
        raise RuntimeError('Desktop setup supports macOS and Windows. Use --no-service for package validation on this system.')
    required = ['renderer/server.py', 'renderer/setup.py', 'renderer/install.py', 'renderer/login.command', 'src/capture.js',
                'manifest.json', 'code.js', 'ui.html'] + ['browser-extension/' + name for name in EXTENSION_FILES]
    absent = [name for name in required if not (source / name).is_file()]
    if absent:
        raise ValueError('Incomplete package. Missing ' + ', '.join(absent))
    ui = (source / 'ui.html').read_text(encoding='utf-8')
    manifest = json.loads((source / 'manifest.json').read_text(encoding='utf-8'))
    if MARKER not in ui or manifest.get('main') != 'code.js' or manifest.get('ui') != 'ui.html':
        raise ValueError('The package does not contain a pairable Figma plugin.')
    config = support / 'renderer/config.json'
    token = existing_token(config) or secrets.token_hex(32)
    launch_agents = Path(launch_agents) if launch_agents else Path.home() / 'Library/LaunchAgents'
    launch_agent = launch_agents / (LABEL + '.plist')
    paths = {'renderer': support / 'renderer', 'manifest': support / 'plugin/manifest.json',
             'config': config, 'extension': support / 'browser-extension', 'guide': support / 'START-HERE.html'}
    paths['launch_agent' if sys.platform == 'darwin' else 'startup'] = launch_agent if sys.platform == 'darwin' else (windows_startup() if sys.platform == 'win32' else support / 'unused-startup')
    if dry_run:
        return paths
    support.mkdir(parents=True, exist_ok=True)
    os.chmod(support, 0o700)
    backup = support / '.previous-install'
    if backup.exists():
        shutil.rmtree(backup)
    backup.mkdir()
    changed = []
    file_backups = {}
    stopped = False
    with tempfile.TemporaryDirectory(prefix='.install-', dir=support) as temporary:
        staged = Path(temporary)
        (staged / 'plugin').mkdir()
        (staged / 'renderer-files').mkdir()
        (staged / 'browser-extension').mkdir()
        for name in ('manifest.json', 'code.js'):
            shutil.copy2(source / name, staged / 'plugin' / name)
        (staged / 'plugin/ui.html').write_text(ui.replace(MARKER, token), encoding='utf-8')
        for name in EXTENSION_FILES:
            shutil.copy2(source / 'browser-extension' / name, staged / 'browser-extension' / name)
        for name in ('server.py', 'setup.py', 'install.py', 'login.command'):
            shutil.copy2(source / 'renderer' / name, staged / 'renderer-files' / name)
        shutil.copy2(source / 'src/capture.js', staged / 'renderer-files/capture.js')
        runtime = source / 'runtime'
        runner_name = 'webfig-setup.exe' if sys.platform == 'win32' else 'webfig-setup'
        has_runtime = (runtime / runner_name).is_file()
        if getattr(sys, 'frozen', False) and not has_runtime:
            raise ValueError('The native runtime is missing from the extracted package.')
        if has_runtime:
            (staged / 'runtime').mkdir()
            shutil.copy2(runtime / runner_name, staged / 'runtime' / runner_name)
            os.chmod(staged / 'runtime' / runner_name, 0o755)
        startup = launch_agent if sys.platform == 'darwin' else paths['startup']
        files = [paths['guide'], config, *(paths['renderer'] / item.name for item in (staged / 'renderer-files').iterdir())]
        if start:
            files.append(startup)
        for index, destination in enumerate(files):
            previous = None
            if destination.exists():
                previous = backup / ('file-' + str(index))
                shutil.copy2(destination, previous)
            file_backups[destination] = previous
        if start:
            stop_service(support, launch_agent, port, token)
            stopped = True
        try:
            for name in ['plugin', 'browser-extension'] + (['runtime'] if has_runtime or (support / 'runtime').exists() else []):
                destination = support / name
                if destination.exists():
                    destination.rename(backup / name)
                changed.append(name)
                if (staged / name).exists():
                    (staged / name).rename(destination)
            renderer = support / 'renderer'
            renderer.mkdir(exist_ok=True)
            os.chmod(renderer, 0o700)
            os.chmod(support / 'plugin', 0o700)
            os.chmod(support / 'plugin/ui.html', 0o600)
            for item in (staged / 'renderer-files').iterdir():
                destination = renderer / item.name
                shutil.copy2(item, destination)
            if not config.exists():
                write_private_json(config, {'token': token})
            guide = write_guide(support)
            if start:
                start_service(support, launch_agent, port)
                wait_service(port, token)
        except Exception:
            if stopped:
                try:
                    stop_service(support, launch_agent, port, token)
                except (OSError, RuntimeError):
                    pass
            for name in reversed(changed):
                destination = support / name
                if destination.exists():
                    shutil.rmtree(destination)
                previous = backup / name
                if previous.exists():
                    previous.rename(destination)
            for destination, previous in file_backups.items():
                if previous is None:
                    destination.unlink(missing_ok=True)
                else:
                    shutil.copy2(previous, destination)
            if stopped and startup.is_file() and paths['manifest'].exists():
                start_service(support, launch_agent, port)
            raise
    if open_guide:
        webbrowser.open(guide.as_uri())
    return paths


def main(argv=None):
    parser = argparse.ArgumentParser(description='Install Webpage to Figma / 安装网页转设计稿')
    parser.add_argument('--source', type=Path, default=Path(__file__).resolve().parent.parent)
    parser.add_argument('--support', type=Path, default=default_support())
    parser.add_argument('--dry-run', action='store_true')
    parser.add_argument('--no-service', action='store_true', help='install files without starting or registering a service')
    parser.add_argument('--no-open', action='store_true', help='do not open the local registration guide')
    parser.add_argument('--port', type=int, default=47831)
    args = parser.parse_args(argv)
    if not 1024 <= args.port <= 65535:
        parser.error('--port must be between 1024 and 65535')
    try:
        paths = install(args.source, args.support, dry_run=args.dry_run, start=not args.no_service,
                        open_guide=not args.no_open, port=args.port)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print('Setup failed / 安装失败: ' + str(error), file=sys.stderr)
        return 1
    for label in ('manifest', 'extension', 'guide'):
        print(label + ': ' + str(paths[label]))
    print('Validation complete.' if args.dry_run else 'Setup complete / 安装完成. Follow START-HERE.html for the two first-time registrations.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
