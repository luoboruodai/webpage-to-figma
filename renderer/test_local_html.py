"""Exercise the paired HTML endpoint in Chrome, including a nested local stylesheet."""
import base64
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
import threading
import unittest

from renderer.server import DEFAULT_CHROME, RendererServer, validate_local


def descendants(node):
    yield node
    for child in node.get('children', []):
        yield from descendants(child)


class LocalHtmlTests(unittest.TestCase):
    def test_rejects_files_outside_the_selected_bundle(self):
        for name in ('../escape.css', 'safe/../escape.css', '/root.css', '.git/config', 'run.js'):
            with self.subTest(name=name), self.assertRaises(ValueError):
                validate_local(dict(html='<p>ok</p>', entry='index.html', assets={name: ''}, width=640, height=480))

    @unittest.skipUnless(DEFAULT_CHROME.is_file(), 'Google Chrome is required')
    def test_paired_static_capture_uses_selected_assets_and_keeps_native_text(self):
        requests = []
        class External(BaseHTTPRequestHandler):
            def do_GET(self):
                requests.append(self.path)
                self.send_error(404)
            def log_message(self, *args):
                pass
        with (tempfile.TemporaryDirectory() as scratch,
              ThreadingHTTPServer(('127.0.0.1', 0), External) as external,
              RendererServer(('127.0.0.1', 0), 'e'*64, Path(__file__).resolve().parents[1]/'src/capture.js',
                             DEFAULT_CHROME, Path(scratch)/'url-profile') as server):
            for service in (external, server):
                threading.Thread(target=service.serve_forever, daemon=True).start()
            try:
                def post(data, token):
                    conn = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=90)
                    try:
                        conn.request('POST','/capture-html',json.dumps(data),headers={'Origin':'null',
                            'Content-Type':'application/json','X-Web-To-Figma-Token':token})
                        result = conn.getresponse()
                        return result.status, json.loads(result.read())
                    finally:
                        conn.close()
                external_url = f'http://127.0.0.1:{external.server_port}/outside'
                html = ('<!doctype html><title>Local import</title><link rel="stylesheet" href="../css/main.css">'
                        '<h1 id="headline">Editable sample</h1><script>document.title="changed";</script>'
                        f'<img src="{external_url}"><img src="missing.png">')
                assets = {'css/main.css':base64.b64encode(b'@import "type.css";').decode(),
                          'css/type.css':base64.b64encode(b'h1{font:37px Arial;color:rgb(11,22,33)}').decode()}
                data = dict(entry='pages/index.html', html=html, assets=assets, width=720, height=460)
                self.assertEqual(post(data, '')[0], 403)
                status, capture = post(data, 'e'*64)
                self.assertEqual(status, 200, capture.get('error'))
                self.assertEqual(capture['title'], 'Local import')
                self.assertEqual(capture['viewport'], {'width':720,'height':460})
                text = next(n for n in descendants(capture['root']) if n.get('characters') == 'Editable sample')
                self.assertEqual((text['kind'], text['fontSize']), ('text',37))
                self.assertTrue(any('pages/missing.png' in warning for warning in capture['warnings']))
                self.assertFalse(requests)
                self.assertFalse((Path(scratch)/'url-profile').exists())
            finally:
                server.shutdown()
                external.shutdown()
