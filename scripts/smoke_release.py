"""Exercise the shipped entry point and make a real Chrome import from a native ZIP."""
import argparse
import base64
from contextlib import closing
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time
import zipfile


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        body = b'<meta charset="utf-8"><title>Release fixture</title><p>Editable release text</p>'
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def request(port, path, token, payload=None):
    with closing(http.client.HTTPConnection('127.0.0.1', port, timeout=120)) as client:
        headers = {'X-Web-To-Figma-Token': token, 'Content-Type': 'application/json'}
        if path in ('/capture', '/capture-html'):
            headers['Origin'] = 'null'
        client.request('POST' if payload is not None else 'GET', path,
                       json.dumps(payload) if payload is not None else None, headers)
        response = client.getresponse()
        data = json.loads(response.read())
        if response.status != 200:
            raise RuntimeError(f'{path} returned {response.status}: {data.get("error", "")}')
        return data


def texts(node):
    if node.get('kind') == 'text':
        yield node.get('characters', '')
    for child in node.get('children', []):
        yield from texts(child)


def smoke(archive, register):
    if register and os.environ.get('GITHUB_ACTIONS') != 'true':
        raise SystemExit('Use --register-service on a disposable hosted runner. Omit it on a developer machine.')
    windows = sys.platform == 'win32'
    with tempfile.TemporaryDirectory() as scratch:
        work = Path(scratch) / 'Capture 工具'
        with zipfile.ZipFile(archive) as z:
            for info in z.infolist():
                path = Path(z.extract(info, work))
                if not windows:
                    path.chmod(info.external_attr >> 16 & 0o777)
        package = work / 'Webpage-to-Figma'
        support = work / 'Installed files'
        port = 47831
        if not register:
            with closing(socket.socket()) as s:
                s.bind(('127.0.0.1', 0))
                port = s.getsockname()[1]
        wrapper = package / ('Install-Windows.cmd' if windows else 'Install-macOS.command')
        flags = ['--no-open', '--support', str(support), '--port', str(port)]
        if not register:
            flags.append('--no-service')
        def run_installer():
            subprocess.run([str(wrapper), *flags], cwd=package, stdin=subprocess.DEVNULL, check=True, timeout=90)
        process = None
        token = None
        try:
            run_installer()
            config = support / 'renderer/config.json'
            token = json.loads(config.read_text(encoding='utf-8'))['token']
            assert len(token) == 64 and token in (support / 'plugin/ui.html').read_text(encoding='utf-8')
            assert 'START-HERE.html' in {p.name for p in support.iterdir()}
            assert (support / 'browser-extension/panel.js').is_file()
            profile = support / 'renderer/profile'
            profile.mkdir(exist_ok=True)
            probe = profile / 'install-smoke.txt'
            probe.write_text('keep', encoding='utf-8')
            run_installer()
            assert probe.read_text(encoding='utf-8') == 'keep'
            assert json.loads(config.read_text(encoding='utf-8'))['token'] == token
            if register and windows:
                startup = Path(os.environ['APPDATA']) / 'Microsoft/Windows/Start Menu/Programs/Startup/WebpageToFigma.vbs'
                assert startup.is_file()
                request(port, '/shutdown', token, {})
                for _ in range(100):
                    try:
                        with socket.create_connection(('127.0.0.1', port), timeout=.2):
                            time.sleep(.1)
                    except OSError:
                        break
                subprocess.run(['wscript.exe', '//B', '//NoLogo', str(startup)], check=True, timeout=20)
            elif register:
                subprocess.run(['launchctl', 'print', f'gui/{os.getuid()}/com.webpagetofigma.renderer'],
                               check=True, stdout=subprocess.DEVNULL)
            else:
                runner = support / 'runtime' / ('webfig-setup.exe' if windows else 'webfig-setup')
                process = subprocess.Popen([str(runner), 'serve', '--config', str(config), '--capture-script',
                    str(support / 'renderer/capture.js'), '--profile', str(profile), '--port', str(port)])
            for _ in range(100):
                try:
                    if request(port, '/health', token)['status'] == 'ok':
                        break
                except OSError:
                    time.sleep(.1)
            assert request(port, '/health', token)['status'] == 'ok'
            with ThreadingHTTPServer(('127.0.0.1', 0), Page) as site:
                threading.Thread(target=site.serve_forever, daemon=True).start()
                try:
                    capture = request(port, '/capture', token, {
                        'url': f'http://127.0.0.1:{site.server_port}/', 'width': 800, 'height': 600})
                finally:
                    site.shutdown()
            assert capture['viewport'] == {'width': 800, 'height': 600}
            assert 'Editable release text' in list(texts(capture['root']))
            example = package / 'examples/field-notes'
            html_doc = request(port, '/capture-html', token, {
                'entry':'index.html', 'width':720, 'height':480,
                'html':(example / 'index.html').read_text(encoding='utf-8'),
                'assets':{'theme.css':base64.b64encode((example / 'theme.css').read_bytes()).decode('ascii')}})
            assert html_doc['title'] == 'Field Notes · The high pass'
            assert 'The high pass' in list(texts(html_doc['root']))
            def has_gradient(node):
                return bool(node.get('backgroundGradients')) or any(has_gradient(c) for c in node.get('children', []))
            assert has_gradient(html_doc['root'])
            print('PASS: shipped HTML folder, native gradient capture and editable sample text')
            print('PASS: extracted installer, in-place upgrade, retained pairing and profile, live renderer, editable text')
        finally:
            if register and sys.platform == 'darwin':
                plist = Path.home() / 'Library/LaunchAgents/com.webpagetofigma.renderer.plist'
                subprocess.run(['launchctl', 'bootout', f'gui/{os.getuid()}', str(plist)], check=False)
                plist.unlink(missing_ok=True)
            elif token is not None and (process or register):
                try:
                    request(port, '/shutdown', token, {})
                except OSError:
                    pass
            if process:
                process.wait(timeout=15)
            if register and windows:
                startup = Path(os.environ['APPDATA']) / 'Microsoft/Windows/Start Menu/Programs/Startup/WebpageToFigma.vbs'
                startup.unlink(missing_ok=True)
                # Wait for the one-file launcher to release its executable before temporary cleanup.
                runner = support / 'runtime/webfig-setup.exe'
                for _ in range(80):
                    try:
                        runner.unlink(missing_ok=True)
                        break
                    except PermissionError:
                        time.sleep(.1)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--zip', type=Path)
    parser.add_argument('--register-service', action='store_true')
    options = parser.parse_args()
    archive = options.zip
    if archive is None:
        [archive] = Path('release-assets').glob('*.zip')
    smoke(archive, options.register_service)
