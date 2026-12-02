"""Run with: python3 -m unittest renderer/test_renderer.py"""

import http.client
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import subprocess
import struct
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit, parse_qs
import zlib

from renderer.server import (CDPWebSocket, RendererServer, CaptureError, DEFAULT_CHROME,
                             _chrome_json, _debug_port, _full_viewport_crop, _png_rgb, _verified_border_edges,
                             add_rendered_font_evidence, add_text_ink_samples, add_background_samples)


FIXTURE = '''<!doctype html><html><head><meta charset="utf-8"><title>Local renderer fixture</title><style>
@font-face{font-family:"FixtureAlias";src:url('/font.ttf') format('truetype')}
body{margin:0;font:16px Arial}#scroll{width:150px;height:35px;overflow-y:auto}
#below{margin-top:900px}#background{width:50px;height:50px;background-image:url(http://127.0.0.1:__IMAGE_PORT__/cors.png);background-size:cover}
#native-radial{position:absolute;left:20px;top:1500px;width:200px;height:100px;background:radial-gradient(circle 50px at 25% 40%,white,transparent)}
#native-layered{position:absolute;left:20px;top:1620px;width:200px;height:100px;background:linear-gradient(45deg,rgba(255,0,0,.5),rgba(0,0,255,.5)),radial-gradient(circle,white,black)}
#gradient{width:56px;height:36px;background-image:linear-gradient(90deg,rgb(255,255,255) 0%,rgba(0,0,0,0) 100%)}
#badge{width:34px;height:20px;display:flex;justify-content:center;align-items:center;background:rgba(23,131,255,.1);border-radius:4px}
#badge::before{content:'New';font:12px/18px Arial;color:rgb(23,131,255)}
#proof-surface{position:absolute;left:540px;top:100px;width:140px;height:46px;background:rgb(251,250,249)}
#proof-direct,#proof-composited,#proof-filtered{position:absolute;top:9px;width:34px;height:28px;background:rgba(23,131,255,.1);border-radius:4px}
#proof-direct{left:8px}#proof-composited{left:52px;transform:translateZ(0)}#proof-filtered{left:96px;filter:opacity(1)}
#tray{position:relative;width:100px;height:40px}#tray::before{content:'';position:absolute;left:0;top:0;width:100px;height:40px;background:rgba(245,245,245,.9);border-radius:0 0 12px 12px}
#menu{width:100px;height:40px;background:white;border-radius:16px;box-shadow:rgba(0,0,0,.13) 0 0 0 .5px inset,rgba(0,0,0,.1) 0 4px 16px 0}
#raised{position:absolute;z-index:10;width:10px;height:10px;background:red}#normal{width:10px;height:10px;background:blue}
#flipped{width:56px;height:36px;transform:rotate(180deg);background-image:linear-gradient(90deg,rgb(255,255,255) 0%,rgba(0,0,0,0) 100%)}
#translated-parent{position:absolute;left:100.5px;top:200px;width:40px;height:40px}
#translated{position:absolute;left:0;top:0;width:20px;height:20px;transform:translateX(20.25px)}
#half-svg{position:absolute;left:100.5px;top:250.5px;width:18px;height:18px}
#half-panel{position:absolute;left:411.5px;top:20.25px;width:80.75px;height:32.5px;box-sizing:border-box;border:1px solid #111;padding:4px;box-shadow:0 3px 10px #0002}
#panel-child{position:absolute;left:4px;top:5px;width:3px;height:3px;background:blue}
#border-anchor{position:absolute;left:100.5px;top:300.5px}
.border-card{position:absolute;left:0;top:0;width:64.9px;height:40.9px;box-sizing:border-box;border:1px solid rgba(0,0,0,.13);border-radius:8px;overflow:hidden}
.border-card img{display:block;width:100%;height:100%;object-fit:cover}
#border-card-one::after{content:'';position:absolute;left:10px;top:5px;width:4px;height:4px;background:blue}
#border-shift{will-change:transform;position:absolute;left:0;top:60px;transform:translateX(522.6666667px)}
#border-card-two{background:rgba(197,152,112,.3)}
#border-scaled{position:absolute;left:0;top:120px;transform:scale(1.1);transform-origin:0 0}
#border-opacity{position:absolute;left:0;top:180px;opacity:.8}
#generated-fonts{position:absolute;left:10px;top:1040px}
#generated-fonts::before,#generated-fonts::after{display:inline-block;width:42px;height:18px}
#generated-fonts::before{content:'New';font:14px Georgia,serif}
#generated-fonts::after{content:'Code';font:14px 'Courier New',monospace}
</style></head><body><div>Top text</div><div id="generated-fonts"></div>
<div id="badge"></div><div id="proof-surface"><div id="proof-direct"></div><div id="proof-composited"></div><div id="proof-filtered"></div></div><div id="tray"></div><div id="menu"></div><div id="layer"><div id="raised"></div><div id="normal"></div></div>
<div id="flipped"><svg id="flipped-chevron" width="20" height="20" viewBox="0 0 20 20"><path d="M12 2L4 10L12 18" fill="none" stroke="black"/></svg></div>
<div id="translated-parent"><div id="translated"><img id="translated-image" width="20" height="20" style="object-fit:cover;object-position:right center" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAFElEQVR4nGP8zwACjAwgmgnMhgIAKjcCA84vINUAAAAASUVORK5CYII="></div></div>
<svg id="half-svg" viewBox="0 0 18 18"><circle cx="9" cy="9" r="7" fill="blue"/></svg>
<div id="half-panel"><span id="panel-child"></span></div>
<div id="border-anchor"><div id="border-card-one" class="border-card"><img id="border-image-one" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAFElEQVR4nGP8zwACjAwgmgnMhgIAKjcCA84vINUAAAAASUVORK5CYII="></div>
<div id="border-shift"><div id="border-card-two" class="border-card"><img id="border-image-two" src="http://127.0.0.1:__IMAGE_PORT__/cors.png"></div></div>
<div id="border-scaled"><div id="border-card-scaled" class="border-card"><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAFElEQVR4nGP8zwACjAwgmgnMhgIAKjcCA84vINUAAAAASUVORK5CYII="></div></div>
<div id="border-opacity"><div id="border-card-opacity" class="border-card"><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAFElEQVR4nGP8zwACjAwgmgnMhgIAKjcCA84vINUAAAAASUVORK5CYII="></div></div></div>
<div id="pre" style="white-space:pre">Alpha
Beta</div><div id="prewrap" style="white-space:pre-wrap;width:80px">Gamma delta
Epsilon</div>
<div id="font-fallback" style="font-family:MissingExample,Arial,sans-serif">Fallback Latin</div>
<div id="font-alias" style="font-family:FixtureAlias,monospace">Alias Latin</div>
<div id="font-mixed" style="font-family:MissingExample,Arial,sans-serif">Hello 世界 😀</div>
<div id="font-long" style="font-family:MissingExample,Arial,sans-serif">__LONG_TEXT__</div>
<div id="font-detached" style="font-family:FixtureAlias,monospace">Detached alias</div>
<div id="font-changed" style="font-family:Georgia,serif">Source Serif</div>
<div id="font-mixed-detached" style="font-family:MissingExample,Arial,sans-serif">Hello 世界 😀</div>
<div id="font-cjk-detached" style="font-family:Arial,sans-serif">游</div>
<div id="font-cjk-changed" style="font-family:Arial,sans-serif">戏</div>
<div id="ink-solid" style="margin-left:220px;padding:4px;background:rgb(220,230,240);font:14px/22px Arial">Editable ink</div>
<div id="ink-gradient" style="margin-left:220px;padding:4px;background:linear-gradient(90deg,#dce6f0,#ffffff);font:14px/22px Arial">Reject gradient</div>
<div id="collapse" style="white-space:nowrap">  3D  Make</div>
<div id="wrap" style="width:110px;line-height:20px">Alpha beta gamma delta epsilon zeta</div>
<div id="scroll"><div>First</div><div>Second</div><div>Third</div></div>
<div id="below">Mounted below fold <svg width="120" height="40" viewBox="0 0 120 40"><circle cx="10" cy="10" r="8" fill="blue"/><text x="25" y="15" style="font-family:MissingExample,Arial,sans-serif">SVG Word</text><text x="25" y="34" style="font-family:MissingExample,Arial,sans-serif"><tspan>世界</tspan></text></svg>
<img width="10" height="10" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==">
<img id="fit" width="20" height="20" style="object-fit:cover;object-position:right center" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAFElEQVR4nGP8zwACjAwgmgnMhgIAKjcCA84vINUAAAAASUVORK5CYII=">
<div id="fit-overlay" style="position:fixed;width:6px;height:6px;background:lime;pointer-events:none"></div>
<img id="cors" width="10" height="10" src="http://127.0.0.1:__IMAGE_PORT__/cors.png"><div id="background"></div>
<div id="embedded" style="width:12px;height:12px;background-image:url(data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==)"></div>
<svg id="animated" width="18" height="18" viewBox="0 0 24 24"><path id="plus" d="M-3 0h6M0-3v6" style="fill:none;stroke:black;transform:translate(11.5px,11.5px)"/><g style="display:none"><path id="hidden" d="M0 0h20"/></g></svg>
<div id="logo" style="width:32px;height:32px;background-image:url(data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==);background-size:28px auto;background-position:50% 50%;background-repeat:no-repeat"></div>
<div id="gradient"></div><div id="native-radial"></div><div id="native-layered"></div>
<div id="spa">Loading</div></div>
<script>setTimeout(()=>document.getElementById('spa').textContent='SPA mounted after load',800);
let fitRect=document.getElementById('fit').getBoundingClientRect(),overlay=document.getElementById('fit-overlay');
overlay.style.left=(fitRect.left+8)+'px';overlay.style.top=(fitRect.top+8)+'px';</script>
</body></html>'''.encode('utf-8')
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==')
FONT = (Path(os.environ.get('WINDIR', 'C:/Windows')) / 'Fonts/arial.ttf' if sys.platform == 'win32'
        else Path('/System/Library/Fonts/Supplemental/Arial.ttf'))
LONG_TEXT = 'Paragraph ' + 'a' * 220 + ' 世界'


class FixtureHandler(BaseHTTPRequestHandler):
    image_port = None

    def do_GET(self):
        if self.path == '/font.ttf' and FONT.is_file():
            body = FONT.read_bytes()
            self.send_response(200)
            self.send_header('Content-Type', 'font/ttf')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path == '/page-gradient':
            body = b'<!doctype html><style>body{margin:0;height:1200px;background:linear-gradient(to bottom,red,blue)}p{margin:0}</style><p>Editable gradient page</p><footer style="position:absolute;top:700px;left:30px;width:200px;height:50px;border-top:1px solid rgb(24,48,32)">Footer</footer><aside style="position:absolute;top:800px;left:30px;width:200px;height:50px;border-right:2px solid rgb(24,48,32)">Aside</aside>'
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        body = FIXTURE.replace(b'__IMAGE_PORT__', str(self.image_port).encode('ascii'))
        body = body.replace(b'__LONG_TEXT__', LONG_TEXT.encode('utf-8'))
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


class ImageHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Type', 'image/png')
        self.send_header('Content-Length', str(len(PNG)))
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()
        self.wfile.write(PNG)

    def log_message(self, *_):
        pass


def walk(node):
    yield node
    for child in node.get('children', []):
        yield from walk(child)


def png_rgba_pixel(data_url, x, y):
    data = base64.b64decode(data_url.split(',', 1)[1])
    width = int.from_bytes(data[16:20], 'big')
    height = int.from_bytes(data[20:24], 'big')
    assert data[24:26] == bytes((8, 6)) and 0 <= x < width and 0 <= y < height
    chunks = []
    offset = 8
    while offset < len(data):
        length = int.from_bytes(data[offset:offset + 4], 'big')
        kind = data[offset + 4:offset + 8]
        if kind == b'IDAT':
            chunks.append(data[offset + 8:offset + 8 + length])
        offset += 12 + length
    pixels = zlib.decompress(b''.join(chunks))
    stride = width * 4
    previous = bytearray(stride)
    cursor = 0
    for row_index in range(y + 1):
        method = pixels[cursor]
        row = bytearray(pixels[cursor + 1:cursor + 1 + stride])
        cursor += 1 + stride
        for column in range(stride):
            left = row[column - 4] if column >= 4 else 0
            above = previous[column]
            upper_left = previous[column - 4] if column >= 4 else 0
            if method == 1:
                row[column] = (row[column] + left) & 255
            elif method == 2:
                row[column] = (row[column] + above) & 255
            elif method == 3:
                row[column] = (row[column] + (left + above) // 2) & 255
            elif method == 4:
                predictor = left + above - upper_left
                distances = (abs(predictor - left), abs(predictor - above), abs(predictor - upper_left))
                chosen = (left, above, upper_left)[distances.index(min(distances))]
                row[column] = (row[column] + chosen) & 255
            else:
                assert method == 0
        previous = row
    return tuple(previous[x * 4:x * 4 + 4])


def solid_rgb_png(width, height, color):
    def chunk(kind, payload):
        return struct.pack('!I', len(payload)) + kind + payload + struct.pack('!I', zlib.crc32(kind + payload))
    header = struct.pack('!IIBBBBB', width, height, 8, 2, 0, 0, 0)
    rows = (b'\0' + bytes(color) * width) * height
    png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', header) + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b'')
    return base64.b64encode(png).decode('ascii')


class ToolbarIconTest(unittest.TestCase):
    def test_toolbar_pngs_have_transparent_corners(self):
        extension = Path(__file__).resolve().parents[1] / 'browser-extension'
        icons = json.loads((extension / 'manifest.json').read_text(encoding='utf-8'))['action']['default_icon']
        for size, filename in icons.items():
            with self.subTest(filename=filename):
                png = (extension / filename).read_bytes()
                width = int(size)
                self.assertEqual(struct.unpack('!II', png[16:24]), (width, width))
                data_url = 'data:image/png;base64,' + base64.b64encode(png).decode('ascii')
                for x in (0, width - 1):
                    for y in (0, width - 1):
                        self.assertEqual(png_rgba_pixel(data_url, x, y)[3], 0)
                self.assertEqual(png_rgba_pixel(data_url, width // 2, width // 2)[3], 255)


@unittest.skipUnless(DEFAULT_CHROME.is_file(), 'Google Chrome is not installed')
class RendererTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix='web-to-figma-test-')
        cls.images = ThreadingHTTPServer(('127.0.0.1', 0), ImageHandler)
        cls.image_thread = threading.Thread(target=cls.images.serve_forever, daemon=True)
        cls.image_thread.start()
        FixtureHandler.image_port = cls.images.server_port
        cls.site = ThreadingHTTPServer(('127.0.0.1', 0), FixtureHandler)
        cls.site_thread = threading.Thread(target=cls.site.serve_forever, daemon=True)
        cls.site_thread.start()
        cls.token = secrets.token_hex(32)
        capture = Path(__file__).resolve().parent.parent / 'src' / 'capture.js'
        cls.profile = Path(cls.temp.name) / 'profile'
        cls.renderer = RendererServer(('127.0.0.1', 0), cls.token, capture, DEFAULT_CHROME, cls.profile)
        cls.renderer_thread = threading.Thread(target=cls.renderer.serve_forever, daemon=True)
        cls.renderer_thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.renderer.shutdown()
        cls.renderer.server_close()
        cls.site.shutdown()
        cls.site.server_close()
        cls.images.shutdown()
        cls.images.server_close()
        cls.temp.cleanup()

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.renderer.server_port, timeout=45)
        connection.request(method, path, body=body, headers=headers or {})
        response = connection.getresponse()
        data = response.read()
        result = response.status, dict(response.getheaders()), json.loads(data) if data else None
        connection.close()
        return result

    def assert_fixture_background_samples(self, nodes, screenshot):
        width, height, pixels = _png_rgb(screenshot)
        self.assertEqual((width, height), (800, 600))
        def pixel(x, y):
            start = (y * width + x) * 3
            return list(pixels[start:start + 3])
        direct = pixel(565, 123)
        self.assertNotIn('backgroundSample', next(node for node in nodes if node['name'] == 'div#proof-direct'))
        for name, x in [('div#proof-composited', 609), ('div#proof-filtered', 653)]:
            frame = next(node for node in nodes if node['name'] == name)
            sampled = pixel(x, 123)
            if sampled == direct:
                self.assertNotIn('backgroundSample', frame)
            else:
                self.assertEqual(frame['backgroundSample'], {
                    'backdrop': [251, 250, 249], 'composite': sampled})

    def assert_fixture_border_proof(self, card, screenshot):
        width, _, pixels = _png_rgb(screenshot)
        def pixel(x, y):
            start = (y * width + x) * 3
            return pixels[start:start + 3]
        expected_sides = []
        for side, column, neighbor, center in [('left', 623, 622, 84), ('right', 687, 688, 171)]:
            for coverage in range(center - 2, center + 3):
                # This fixture has an alpha-33 black border over the alpha-77
                # RGB(197,152,112) fill. Its premultiplied values are (51,40,30), alpha 100.
                target = bytes(255 - (100 * coverage + 127) // 255 + (value * coverage + 127) // 255
                               for value in (51, 40, 30))
                run = longest = 0
                for y in range(368, 394):
                    run = run + 1 if pixel(column, y) == target and pixel(neighbor, y) == b'\xff\xff\xff' else 0
                    longest = max(longest, run)
                if longest >= 8:
                    expected_sides.append(side)
                    break
        self.assertEqual([edge['side'] for edge in card.get('verifiedBorderEdges', [])], expected_sides)
        for edge in card.get('verifiedBorderEdges', []):
            column, neighbor = (623, 622) if edge['side'] == 'left' else (687, 688)
            coverage = edge['coverage']
            expected = bytes(255 - (100 * coverage + 127) // 255 + (value * coverage + 127) // 255
                             for value in (51, 40, 30))
            self.assertGreaterEqual(edge['bottom'] - edge['top'], 8)
            for y in range(361 + edge['top'], 361 + edge['bottom']):
                self.assertEqual(pixel(column, y), expected)
                self.assertEqual(pixel(neighbor, y), b'\xff\xff\xff')

    def test_fractional_image_border_requires_matching_pixels_and_white_backdrop(self):
        card = {'width': 18, 'height': 20, 'radii': [2]*4,
                'background': 'rgba(197,152,112,.3)', 'stroke': 'rgba(0,0,0,.13)'}
        pixels = bytearray([255] * (40 * 24 * 3))
        def column(x, first, last, color):
            for y in range(first, last):
                start = (40*y + x) * 3
                pixels[start:start+3] = bytes(color)
        column(7, 3, 21, [222,215,208])
        column(25, 3, 21, [239,235,232])
        column(6, 6, 7, [225,225,225])
        column(25, 3, 12, [238,235,232])
        edges = _verified_border_edges(card, 7 + 1/3, 2, 40, 24, pixels)
        self.assertEqual(edges, [{'side':'left', 'top':5, 'bottom':19, 'coverage':170},
                                 {'side':'right', 'top':10, 'bottom':19, 'coverage':85}])
        self.assertEqual(_verified_border_edges(card, 7 + 1/3, 2, 40, 24, bytes(len(pixels))), [])

    def test_health_and_security(self):
        self.assertEqual(add_rendered_font_evidence(None, None, {'root': {'kind': 'frame', 'children': []}}), [])
        status, headers, body = self.request('GET', '/health', headers={'Origin': 'null'})
        self.assertEqual((status, body), (200, {'status': 'ok'}))
        self.assertEqual(headers['Access-Control-Allow-Origin'], 'null')
        status, _, body = self.request('GET', '/health', headers={'Host': 'localhost:' + str(self.renderer.server_port)})
        self.assertEqual((status, body), (200, {'status': 'ok'}))
        status, headers, _ = self.request('OPTIONS', '/capture', headers={
            'Origin': 'null', 'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'content-type,x-web-to-figma-token'})
        self.assertEqual(status, 204)
        self.assertEqual(headers['Access-Control-Allow-Origin'], 'null')
        payload = json.dumps({'url': 'https://example.com', 'width': 800, 'height': 600})
        standard = {'Origin': 'null', 'Content-Type': 'application/json'}
        status, _, body = self.request('POST', '/capture', payload, standard)
        self.assertEqual(status, 403)
        self.assertIn('error', body)
        status, _, body = self.request('POST', '/capture', payload, dict(standard, **{
            'Origin': 'https://evil.example', 'X-Web-To-Figma-Token': self.token}))
        self.assertEqual(status, 403)
        self.assertIn('error', body)
        status, _, body = self.request('POST', '/capture', payload, {
            'Origin': 'null', 'Content-Type': 'text/plain', 'X-Web-To-Figma-Token': self.token})
        self.assertEqual(status, 415)
        self.assertIn('error', body)

    def test_open_browser_for_active_capture(self):
        url = 'https://example.org/page?q=two&lang=zh#result'
        headers = {'Origin': 'null', 'Content-Type': 'application/json'}
        with patch('renderer.server.open_chrome') as launch:
            status, _, _ = self.request('POST', '/open-browser', json.dumps({'url': url}), headers)
            self.assertEqual(status, 403)
            headers['X-Web-To-Figma-Token'] = self.token
            status, _, _ = self.request('POST', '/open-browser', '{"url":"file:///tmp/test"}', headers)
            self.assertEqual(status, 400)
            launch.assert_not_called()
            status, _, body = self.request('POST', '/open-browser', json.dumps({'url': url}), headers)
            self.assertEqual((status, body), (200, {'opened': True}))
            self.assertEqual(launch.call_args.args[0], DEFAULT_CHROME)
            landing = urlsplit(launch.call_args.args[1])
            self.assertEqual((landing.hostname, landing.port, landing.path),
                             ('localhost', self.renderer.server_port, '/browser-capture'))
            self.assertEqual(parse_qs(landing.query), {'url': [url]})

    def test_full_page_native_gradient_keeps_document_geometry(self):
        payload = json.dumps({'url': 'http://127.0.0.1:' + str(self.site.server_port) + '/page-gradient',
                              'width': 800, 'height': 600})
        status, _, body = self.request('POST', '/capture', payload, {
            'Origin': 'null', 'Content-Type': 'application/json', 'X-Web-To-Figma-Token': self.token})
        self.assertEqual(status, 200, body)
        self.assertEqual(body['root']['height'], 1200)
        fill = body['root']['backgroundGradients'][0]
        self.assertEqual(fill['type'], 'GRADIENT_LINEAR')
        for actual, expected in zip(fill['gradientTransform'][0], [0, 1, 0]):
            self.assertAlmostEqual(actual, expected)
        self.assertEqual(body['warnings'], [])
        nodes = list(walk(body['root']))
        footer = next(node for node in nodes if node['name'] == 'footer')
        aside = next(node for node in nodes if node['name'] == 'aside')
        self.assertEqual(footer['strokeWidths'], [1, 0, 0, 0])
        self.assertEqual(aside['strokeWidths'], [0, 2, 0, 0])
        self.assertEqual(footer['stroke'], 'rgb(24, 48, 32)')
        self.assertEqual(aside['stroke'], 'rgb(24, 48, 32)')
        self.assertTrue(any('Editable gradient page' in node.get('characters', '') for node in walk(body['root'])))
        width, height, pixels = _png_rgb(body['viewportReference'].split(',', 1)[1])
        self.assertEqual((width, height), (800, 600))
        start = (300 * width + 400) * 3
        for actual, expected in zip(pixels[start:start + 3], [191, 0, 64]):
            self.assertLessEqual(abs(actual - expected), 1)

    def test_real_chrome_capture(self):
        payload = json.dumps({'url': 'http://127.0.0.1:' + str(self.site.server_port) + '/',
                              'width': 800, 'height': 600})
        self.profile.mkdir(parents=True, exist_ok=True)
        (self.profile / 'DevToolsActivePort').write_text('9999\n/stale\n')
        status, _, body = self.request('POST', '/capture', payload, {
            'Origin': 'null', 'Content-Type': 'application/json', 'X-Web-To-Figma-Token': self.token})
        self.assertEqual(status, 200, body)
        self.assertEqual((body['format'], body['version'], body['title']),
                         ('web-to-figma', 1, 'Local renderer fixture'))
        self.assertEqual(body['viewport'], {'width': 800, 'height': 600})
        self.assertGreater(body['root']['height'], body['viewport']['height'])
        nodes = list(walk(body['root']))
        self.assertTrue(any('Mounted below fold' in node.get('characters', '') for node in nodes))
        self.assertTrue(any('SPA mounted after load' in node.get('characters', '') for node in nodes))
        self.assertTrue(any(node['kind'] == 'svg' for node in nodes))
        self.assertTrue(any(node['kind'] == 'image' for node in nodes))
        self.assertTrue(any(node.get('scroll') == 'VERTICAL' for node in nodes))
        self.assertTrue(any(node['kind'] == 'image' and node['name'] == 'img#cors' for node in nodes))
        self.assertTrue(any(node['kind'] == 'image' and node['name'] == 'div#background background image' for node in nodes))
        self.assertTrue(any(node['kind'] == 'image' and node['name'] == 'div#embedded background image' for node in nodes))
        logo = next(node for node in nodes if node['name'] == 'div#logo background image')
        self.assertEqual((logo['x'], logo['y'], logo['width'], logo['height']), (2, 2, 28, 28))
        gradient = next(node for node in nodes if node['name'] == 'div#gradient')['backgroundGradients'][0]
        self.assertEqual(gradient['type'], 'GRADIENT_LINEAR')
        for actual, expected in zip(gradient['gradientTransform'][0], [1, 0, 0]):
            self.assertAlmostEqual(actual, expected)
        self.assertTrue(all(stop['color']['r'] == stop['color']['g'] == stop['color']['b'] == 1
                            for stop in gradient['gradientStops']))
        self.assertEqual(gradient['gradientStops'][-1]['color']['a'], 0)
        flipped_gradient = next(node for node in nodes if node['name'] == 'div#flipped')['backgroundGradients'][0]
        self.assertAlmostEqual(flipped_gradient['gradientTransform'][0][0], -1)
        self.assertAlmostEqual(flipped_gradient['gradientTransform'][0][2], 1)
        radial = next(node for node in nodes if node['name'] == 'div#native-radial')['backgroundGradients'][0]
        self.assertEqual(radial['type'], 'GRADIENT_RADIAL')
        for row, expected in zip(radial['gradientTransform'], [[2, 0, 0], [0, 1, .1]]):
            for actual, value in zip(row, expected):
                self.assertAlmostEqual(actual, value)
        layered = next(node for node in nodes if node['name'] == 'div#native-layered')['backgroundGradients']
        self.assertEqual([paint['type'] for paint in layered], ['GRADIENT_LINEAR','GRADIENT_RADIAL'])
        flipped_chevron = next(node for node in nodes if node['name'] == 'svg#flipped-chevron')
        self.assertIn('matrix(-1 0 0 -1 20 20)', flipped_chevron['svg'])
        half_svg = next(node for node in nodes if node['name'] == 'svg#half-svg')
        self.assertEqual((half_svg['x'], half_svg['y'], half_svg['width'], half_svg['height']),
                         (101, 251, 18, 18))
        panel = next(node for node in nodes if node['name'] == 'div#half-panel')
        self.assertEqual((panel['x'], panel['y'], panel['width'], panel['height']), (412, 20, 80, 33))
        child = next(node for node in panel['children'] if node['name'] == 'span#panel-child')
        self.assertEqual((panel['x'] + child['x'], panel['y'] + child['y']), (416.5, 26.25))
        self.assertNotIn('clip', panel)
        card_one = next(node for node in nodes if node['name'] == 'div#border-card-one')
        card_two = next(node for node in nodes if node['name'] == 'div#border-card-two')
        self.assertTrue(card_two['imagePaddingClip'])
        self.assert_fixture_border_proof(card_two, body['viewportReference'].split(',', 1)[1])
        self.assertNotIn('imagePaddingClip', card_one)
        self.assertEqual((card_one['x'], card_one['y'], card_one['width'], card_one['height']),
                         (101, 301, 64, 40))
        self.assertEqual((card_two['x'], card_two['y'], card_two['width'], card_two['height']),
                         (623.67, 361, 64, 40))
        pseudo = next(child for child in card_one['children'] if child['name'] == 'div#border-card-one::after')
        self.assertEqual((pseudo['x'], pseudo['y']), (9.5, 4.5))
        generated = [node for node in nodes if node.get('name', '').startswith('div#generated-fonts::')]
        self.assertEqual([(node['characters'], node['resolvedFontFamily']) for node in generated],
                         [('New', 'Georgia'), ('Code', 'Courier New')])
        image_one = next(node for node in nodes if node['name'] == 'img#border-image-one')
        image_two = next(node for node in nodes if node['name'] == 'img#border-image-two')
        self.assertEqual((image_one['x'], image_one['y']), (0.5, 0.5))
        self.assertEqual((image_two['x'], image_two['y']), (0.5, 0.5))
        self.assertEqual((card_one['x'] + image_one['displayBox']['x'],
                          card_two['x'] + image_two['displayBox']['x']), (101, 624))
        scaled = next(node for node in nodes if node['name'] == 'div#border-card-scaled')
        faded = next(node for node in nodes if node['name'] == 'div#border-card-opacity')
        self.assertNotEqual(scaled['width'], 64)
        self.assertEqual(faded['x'], 100.5)
        self.assertAlmostEqual(faded['width'], 64.9, delta=0.02)
        animated = next(node for node in nodes if node['name'] == 'svg#animated')
        self.assertIn('transform="matrix(1, 0, 0, 1, 11.5, 11.5)"', animated['svg'])
        self.assertNotIn('id="hidden"', animated['svg'])
        def asset_size(key):
            raw = base64.b64decode(body['assets'][key].split(',', 1)[1])
            return (int.from_bytes(raw[16:20], 'big'), int.from_bytes(raw[20:24], 'big'))
        fit = next(node for node in nodes if node['name'] == 'img#fit')
        self.assertEqual(asset_size(fit['asset']), (4, 2))
        self.assertEqual(asset_size(fit['displayAsset']), (21, 20))
        self.assertEqual((fit['width'], fit['displayBox']['width']), (20, 21))
        self.assertEqual(png_rgba_pixel(body['assets'][fit['displayAsset']], 10, 10), (0, 0, 255, 255))
        self.assertNotIn('displayVerifiedPixels', fit)  # The green overlapping DOM layer rejects page pixels.
        translated = next(node for node in nodes if node['name'] == 'img#translated-image')
        self.assertEqual(asset_size(translated['displayAsset']), (21, 20))
        self.assertEqual(translated['displayBox']['x'], -0.75)
        self.assertEqual(png_rgba_pixel(body['assets'][translated['displayAsset']], 10, 10), (0, 0, 255, 255))
        self.assertGreater(translated['displayVerifiedPixels'], 0)
        cors = next(node for node in nodes if node['name'] == 'img#cors')
        self.assertEqual(asset_size(cors['asset']), (1, 1))
        self.assertEqual(asset_size(cors['displayAsset']),
                         (cors['displayBox']['width'], cors['displayBox']['height']))
        self.assertFalse(any('_imageRender' in node for node in nodes))
        direct = next(node for node in nodes if node['name'] == 'div#proof-direct')
        composited = next(node for node in nodes if node['name'] == 'div#proof-composited')
        filtered = next(node for node in nodes if node['name'] == 'div#proof-filtered')
        self.assert_fixture_background_samples(nodes, body['viewportReference'].split(',', 1)[1])
        self.assertEqual(composited['background'], 'rgba(23, 131, 255, 0.1)')
        self.assertFalse(any(key.startswith('backgroundProbe') for node in nodes for key in node))
        self.assertEqual(body['warnings'], [
            'Browser image sampling was unavailable for 1 image(s); original assets were retained.'])
        self.assertTrue(self.profile.is_dir())
        badge = next(node for node in nodes if node['name'] == 'div#badge')
        self.assertEqual(badge['children'][0]['characters'], 'New')
        self.assertGreater(badge['children'][0]['x'], 4)
        self.assertLess(badge['children'][0]['x'], 6)
        self.assertEqual(badge['children'][0]['y'], 1)
        badge_ink = badge['children'][0]['textLines'][0]['inkSample']
        self.assertLess(badge_ink['height'], 20)
        badge_pixels = base64.b64decode(badge_ink['pixels'])
        row_bytes = 3 * badge_ink['width']
        flat_margin = bytes(badge_ink['background']) * badge_ink['width']
        self.assertEqual(badge_pixels[:row_bytes], flat_margin)
        self.assertEqual(badge_pixels[-row_bytes:], flat_margin)
        self.assertNotEqual(badge_pixels, flat_margin * badge_ink['height'])
        tray = next(node for node in nodes if node['name'] == 'div#tray')
        self.assertEqual(tray['children'][0]['radii'], [0, 0, 12, 12])
        menu = next(node for node in nodes if node['name'] == 'div#menu')
        self.assertEqual([shadow['inset'] for shadow in menu['shadows']], [True, False])
        self.assertEqual([shadow['spread'] for shadow in menu['shadows']], [0.5, 0])
        layer = next(node for node in nodes if node['name'] == 'div#layer')
        self.assertEqual([child['name'] for child in layer['children']], ['div#normal', 'div#raised'])
        for name in ('div#pre', 'div#prewrap'):
            entry = next(node for node in nodes if node['name'] == name)
            lines = next(child for child in entry['children'] if child['kind'] == 'text')['textLines']
            self.assertGreater(len(lines), 1)
            self.assertFalse(any('\n' in line['characters'] or '\r' in line['characters'] for line in lines))
        def text_under(name):
            parent = next(node for node in nodes if node['name'] == name)
            return next(child for child in parent['children'] if child['kind'] == 'text')
        fallback = text_under('div#font-fallback')
        self.assertEqual(fallback['fontFamily'], 'MissingExample, Arial, sans-serif')
        self.assertEqual(fallback['resolvedFontFamily'], 'Arial')
        alias = text_under('div#font-alias')
        self.assertEqual(alias['fontFamily'], 'FixtureAlias, monospace')
        self.assertTrue(alias['renderedFonts'][0]['isCustomFont'])
        mixed = text_under('div#font-mixed')
        families = {font['familyName'] for font in mixed['renderedFonts']}
        cjk_family = text_under('div#font-cjk-detached')['resolvedFontFamily']
        emoji_family = next(font['familyName'] for font in mixed['renderedFonts']
                            if 'emoji' in font['postScriptName'].lower())
        self.assertEqual(families, {'Arial', cjk_family, emoji_family})
        if sys.platform == 'darwin':
            self.assertIn(cjk_family, ('PingFang SC', '蘋方-簡', '苹方-简'))
            self.assertEqual(emoji_family, 'Apple Color Emoji')
        self.assertEqual([(run['start'], run['end'], run['familyName']) for run in mixed['fontRuns']],
                         [(0, 6, 'Arial'), (6, 8, cjk_family),
                          (8, 9, 'Arial'), (9, 11, emoji_family)])
        long_text = text_under('div#font-long')
        self.assertGreater(len(long_text['characters']), 160)
        self.assertEqual(long_text['fontRuns'][-1]['end'], len(LONG_TEXT))
        self.assertEqual(long_text['fontRuns'][-1]['familyName'], cjk_family)
        ink = text_under('div#ink-solid')['textLines'][0]['inkSample']
        pixels = base64.b64decode(ink['pixels'])
        self.assertEqual(len(pixels), 3 * ink['width'] * ink['height'])
        self.assertEqual(ink['background'], [220, 230, 240])
        self.assertTrue(any(pixels[offset:offset + 3] != bytes(ink['background'])
                            for offset in range(0, len(pixels), 3)))
        self.assertNotIn('inkSample', text_under('div#ink-gradient')['textLines'][0])
        collapsed = text_under('div#collapse')
        self.assertEqual(collapsed['textLines'][0]['characters'], '3D Make')
        self.assertEqual(collapsed['textLines'][0]['sourceOffsets'][0], 2)
        self.assertEqual(collapsed['textLines'][0]['sourceOffsets'][-1], len(collapsed['characters']) - 1)
        wrapped = text_under('div#wrap')
        self.assertGreater(len(wrapped['textLines']), 1)
        self.assertTrue(all(line['characters'] for line in wrapped['textLines']))
        self.assertEqual(sorted(line['y'] for line in wrapped['textLines']), [line['y'] for line in wrapped['textLines']])
        svg = next(node for node in nodes if node['kind'] == 'svg' and 'svgText' in node)
        self.assertEqual([entry['characters'] for entry in svg['svgText']], ['SVG Word', '世界'])
        self.assertEqual([entry['resolvedFontFamily'] for entry in svg['svgText']], ['Arial', cjk_family])
        self.assertFalse(any('fontProbeIndex' in node for node in nodes))

    def test_side_panel_keeps_form_text_and_excludes_covered_photos(self):
        profile = Path(self.temp.name) / 'side-panel-profile'
        process = subprocess.Popen([str(DEFAULT_CHROME), '--headless=new', '--no-first-run',
                                    '--remote-debugging-port=0', '--user-data-dir=' + str(profile), 'about:blank'],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        page = None
        try:
            target = next(item for item in _chrome_json(_debug_port(profile, process)) if item['type'] == 'page')
            page = CDPWebSocket(target['webSocketDebuggerUrl'])
            page.call('Runtime.evaluate', {'awaitPromise': True, 'expression': """(async () => {
                document.body.innerHTML = `<style>
                  section {position:relative;width:100px;height:52px;margin:10px;overflow:hidden;border-radius:8px}
                  img {width:100%;height:100%;object-fit:cover} span {position:absolute;inset:0}
                  section:last-of-type {transform:scale(.8)} .tools {position:absolute;right:0;top:0;opacity:0}
                  </style><section><img id="clear"><div class="tools"><button>Edit</button></div></section>
                  <section><img id="covered"><span>Editable overlay</span></section>
                  <section><img id="scaled"></section><input value="Saved value">`;
                const canvas = document.createElement('canvas');
                canvas.getContext('2d').fillRect(0, 0, canvas.width, canvas.height);
                for (const image of document.images) { image.src = canvas.toDataURL(); await image.decode(); }
                window.__WEB_TO_FIGMA_RETURN_CAPTURE__ = true;
                window.__WEB_TO_FIGMA_CAPTURE_STATE__ = true;
            })()"""})
            source = (Path(__file__).resolve().parent.parent / 'src' / 'capture.js').read_text()
            result = page.call('Runtime.evaluate', {'expression':source, 'returnByValue':True, 'awaitPromise':True})
            def walk(node):
                yield node
                for child in node.get('children', []):
                    yield from walk(child)
            nodes = list(walk(result['result']['value']['root']))
            images = {node['name']:node['imageLayout'] for node in nodes if node['kind'] == 'image'}
            self.assertTrue(images['img#clear']['photo']['corners'])
            self.assertNotIn('photo', images['img#covered'])
            self.assertNotIn('photo', images['img#scaled'])
            text = {node['characters'] for node in nodes if node['kind'] == 'text'}
            self.assertTrue({'Saved value', 'Editable overlay'} <= text)
        finally:
            if page:
                page.close()
            process.terminate()
            process.wait(timeout=10)

    def test_bookmarklet_still_downloads_json(self):
        profile = Path(self.temp.name) / 'bookmark-profile'
        downloads = Path(self.temp.name) / 'downloads'
        downloads.mkdir()
        process = subprocess.Popen([str(DEFAULT_CHROME), '--headless=new', '--no-first-run',
                                    '--no-default-browser-check', '--remote-debugging-address=127.0.0.1',
                                    '--remote-debugging-port=0', '--user-data-dir=' + str(profile),
                                    'about:blank'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        browser = page = None
        try:
            port = _debug_port(profile, process)
            connection = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
            connection.request('GET', '/json/version')
            version = json.loads(connection.getresponse().read())
            connection.close()
            browser = CDPWebSocket(version['webSocketDebuggerUrl'])
            browser.call('Browser.setDownloadBehavior', {'behavior': 'allow', 'downloadPath': str(downloads)})
            target = next(item for item in _chrome_json(port) if item['type'] == 'page')
            page = CDPWebSocket(target['webSocketDebuggerUrl'])
            page.call('Page.enable')
            page.events.clear()
            page.call('Page.navigate', {'url': 'http://127.0.0.1:' + str(self.site.server_port) + '/'})
            page.wait_event('Page.loadEventFired')
            source = (Path(__file__).resolve().parent.parent / 'src' / 'capture.js').read_text()
            page.call('Runtime.evaluate', {'expression': source, 'awaitPromise': True})
            deadline = time.monotonic() + 8
            files = []
            while time.monotonic() < deadline and not files:
                files = list(downloads.glob('web-capture-*.json'))
                time.sleep(0.05)
            self.assertTrue(files, 'bookmarklet did not download JSON')
            document = json.loads(files[0].read_text())
            self.assertEqual((document['format'], document['version']), ('web-to-figma', 1))
            self.assertEqual(document['title'], 'Local renderer fixture')
            self.assertFalse(any('fontProbeIndex' in node or 'renderedFonts' in node for node in walk(document['root'])))
            svg = next(node for node in walk(document['root']) if node['kind'] == 'svg' and 'svgText' in node)
            self.assertEqual([entry['characters'] for entry in svg['svgText']], ['SVG Word', '世界'])
            self.assertFalse(any('renderedFonts' in entry for entry in svg['svgText']))
        finally:
            if page:
                page.close()
            if browser:
                browser.close()
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()

    def test_font_evidence_after_text_change_or_unmount(self):
        profile = Path(self.temp.name) / 'font-probe-profile'
        process = subprocess.Popen([str(DEFAULT_CHROME), '--headless=new', '--no-first-run',
                                    '--no-default-browser-check', '--remote-debugging-address=127.0.0.1',
                                    '--remote-debugging-port=0', '--user-data-dir=' + str(profile),
                                    'about:blank'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        page = None
        try:
            port = _debug_port(profile, process)
            target = next(item for item in _chrome_json(port) if item['type'] == 'page')
            page = CDPWebSocket(target['webSocketDebuggerUrl'])
            page.call('Page.enable')
            page.call('Emulation.setDeviceMetricsOverride', {
                'width': 800, 'height': 600, 'deviceScaleFactor': 1, 'mobile': False})
            page.events.clear()
            navigation = page.call('Page.navigate', {
                'url': 'http://127.0.0.1:' + str(self.site.server_port) + '/'})
            page.wait_event('Page.loadEventFired')
            world = page.call('Page.createIsolatedWorld', {
                'frameId': navigation['frameId'], 'worldName': 'font-probe-test'})
            context_id = world['executionContextId']
            area = {'left': 100, 'top': 200, 'right': 160, 'bottom': 240}
            full = page.call('Page.captureScreenshot', {'format': 'png', 'fromSurface': True})['data']
            width, height, full_pixels = _png_rgb(full)
            crop = _full_viewport_crop(page, context_id, {'width': 800, 'height': 600}, area)
            crop_width, crop_height, crop_pixels = _png_rgb(crop)
            self.assertEqual((width, height, crop_width, crop_height), (800, 600, 60, 40))
            for row in range(crop_height):
                start = ((area['top'] + row) * width + area['left']) * 3
                self.assertEqual(crop_pixels[row * crop_width * 3:(row + 1) * crop_width * 3],
                                 full_pixels[start:start + crop_width * 3])
            with self.assertRaises(CaptureError):
                _full_viewport_crop(page, context_id, {'width': 799, 'height': 600}, area)
            page.call('Runtime.evaluate', {'expression': 'document.fonts.ready', 'awaitPromise': True})
            source = (Path(__file__).resolve().parent.parent / 'src' / 'capture.js').read_text()
            result = page.call('Runtime.evaluate', {
                'expression': 'window.__WEB_TO_FIGMA_RETURN_CAPTURE__ = true;\n' + source,
                'contextId': context_id, 'awaitPromise': True, 'returnByValue': True})
            document = result['result']['value']
            page.call('Runtime.evaluate', {'expression': '''
              document.getElementById('font-detached').remove();
              document.getElementById('font-mixed-detached').remove();
              document.getElementById('font-cjk-detached').remove();
              document.getElementById('font-cjk-changed').textContent = 'A';
              const changed = document.getElementById('font-changed');
              changed.style.fontFamily = 'Arial';
              changed.textContent = 'Now Arial';
            ''', 'contextId': context_id})
            specs = add_rendered_font_evidence(page, context_id, document)
            page.call('Runtime.evaluate', {
                'expression': 'window.scrollTo(0, 100); new Promise(resolve => requestAnimationFrame(resolve))',
                'contextId': context_id, 'awaitPromise': True})
            add_text_ink_samples(page, context_id, document, specs)
            nodes = list(walk(document['root']))
            def captured_text(name):
                parent = next(node for node in nodes if node['name'] == name)
                return next(child for child in parent['children'] if child['kind'] == 'text')
            detached = captured_text('div#font-detached')
            self.assertEqual(detached['characters'], 'Detached alias')
            self.assertEqual(detached['fontFamily'], 'FixtureAlias, monospace')
            live_alias = captured_text('div#font-alias')
            self.assertEqual(detached['resolvedFontFamily'], live_alias['resolvedFontFamily'])
            self.assertEqual(detached['resolvedPostScriptName'], live_alias['resolvedPostScriptName'])
            self.assertTrue(detached['renderedFonts'][0]['isCustomFont'])
            changed = captured_text('div#font-changed')
            self.assertEqual(changed['characters'], 'Source Serif')
            self.assertEqual(changed['fontFamily'], 'Georgia, serif')
            self.assertEqual(changed['resolvedFontFamily'], 'Georgia')
            mixed = captured_text('div#font-mixed-detached')
            live_mixed = captured_text('div#font-mixed')
            self.assertEqual([run['familyName'] for run in mixed['fontRuns']],
                             [run['familyName'] for run in live_mixed['fontRuns']])
            cjk_family = live_mixed['fontRuns'][1]['familyName']
            for name, character in [('div#font-cjk-detached', '游'), ('div#font-cjk-changed', '戏')]:
                chinese = captured_text(name)
                self.assertEqual(chinese['characters'], character)
                self.assertEqual(chinese['resolvedFontFamily'], cjk_family)
            ink = captured_text('div#ink-solid')['textLines'][0]['inkSample']
            position = page.call('Runtime.evaluate', {'expression': '''(() => {
              const range = document.createRange();
              range.selectNodeContents(document.getElementById('ink-solid').firstChild);
              return {top:Math.floor(range.getBoundingClientRect().top - 2), scrollY:window.scrollY};
            })()''', 'contextId': context_id, 'returnByValue': True})['result']['value']
            self.assertEqual(position['scrollY'], 100)
            self.assertEqual(ink['top'], position['top'] + position['scrollY'])
            self.assertEqual(ink['background'], [220, 230, 240])
            cleanup = page.call('Runtime.evaluate', {'expression': '''({
              highlights:Array.from(CSS.highlights.keys()).filter(key => key.startsWith('webfigink')).length,
              detached:document.getElementById('font-detached') === null,
              changed:document.getElementById('font-cjk-changed').textContent
            })''', 'contextId': context_id, 'returnByValue': True})['result']['value']
            self.assertEqual(cleanup, {'highlights': 0, 'detached': True, 'changed': 'A'})
            self.assertFalse(any('fontProbeIndex' in node or 'fontProbeStyle' in node for node in nodes))
        finally:
            if page:
                page.close()
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()

    def test_background_proof_restores_dom_and_skips_changed_frames(self):
        profile = Path(self.temp.name) / 'background-probe-profile'
        process = subprocess.Popen([str(DEFAULT_CHROME), '--headless=new', '--no-first-run',
                                    '--no-default-browser-check', '--remote-debugging-address=127.0.0.1',
                                    '--remote-debugging-port=0', '--user-data-dir=' + str(profile),
                                    'about:blank'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        page = None
        try:
            port = _debug_port(profile, process)
            target = next(item for item in _chrome_json(port) if item['type'] == 'page')
            page = CDPWebSocket(target['webSocketDebuggerUrl'])
            page.call('Page.enable')
            page.call('Emulation.setDeviceMetricsOverride', {
                'width': 800, 'height': 600, 'deviceScaleFactor': 1, 'mobile': False})
            page.events.clear()
            navigation = page.call('Page.navigate', {
                'url': 'http://127.0.0.1:' + str(self.site.server_port) + '/'})
            page.wait_event('Page.loadEventFired')
            context_id = page.call('Page.createIsolatedWorld', {
                'frameId': navigation['frameId'], 'worldName': 'background-probe-test'})['executionContextId']
            capture = (Path(__file__).resolve().parent.parent / 'src' / 'capture.js').read_text()
            def collect():
                result = page.call('Runtime.evaluate', {
                    'expression': 'window.__WEB_TO_FIGMA_RETURN_CAPTURE__ = true;\n' + capture,
                    'contextId': context_id, 'awaitPromise': True, 'returnByValue': True})
                return result['result']['value']
            document = collect()
            before = page.call('Runtime.evaluate', {
                'expression': 'document.adoptedStyleSheets.length',
                'contextId': context_id, 'returnByValue': True})['result']['value']
            screenshot = page.call('Page.captureScreenshot', {'format': 'png', 'fromSurface': True})['data']
            add_background_samples(page, context_id, document)
            nodes = list(walk(document['root']))
            self.assert_fixture_background_samples(nodes, screenshot)
            cleanup = page.call('Runtime.evaluate', {'expression': '''({
              markers:document.querySelectorAll('[data-webfig-background-proof]').length,
              sheets:document.adoptedStyleSheets.length,
              color:getComputedStyle(document.getElementById('proof-composited')).backgroundColor
            })''', 'contextId': context_id, 'returnByValue': True})['result']['value']
            self.assertEqual(cleanup, {'markers': 0, 'sheets': before,
                                       'color': 'rgba(23, 131, 255, 0.1)'})
            # Exercise the exact premultiplied calibration even on browser
            # backends whose real compositing already equals direct CSS alpha.
            document = collect()
            def calibration_crop(websocket, context, viewport, area):
                if area['left'] != 594:
                    return _full_viewport_crop(websocket, context, viewport, area)
                hidden = page.call('Runtime.evaluate', {
                    'expression': "getComputedStyle(document.getElementById('proof-composited')).backgroundColor === 'rgba(0, 0, 0, 0)'",
                    'contextId': context_id, 'returnByValue': True})['result']['value']
                return solid_rgb_png(area['right'] - area['left'], area['bottom'] - area['top'],
                                     [251, 250, 249] if hidden else [227, 238, 250])
            with patch('renderer.server._full_viewport_crop', side_effect=calibration_crop):
                add_background_samples(page, context_id, document)
            calibrated = next(node for node in walk(document['root']) if node['name'] == 'div#proof-composited')
            self.assertEqual(calibrated['backgroundSample'], {
                'backdrop': [251, 250, 249], 'composite': [227, 238, 250]})
            document = collect()
            page.call('Runtime.evaluate', {'expression': '''
              document.getElementById('proof-composited').style.backgroundColor = 'rgba(255, 0, 0, 0.1)';
              document.getElementById('proof-filtered').remove();
            ''', 'contextId': context_id})
            add_background_samples(page, context_id, document)
            nodes = list(walk(document['root']))
            for name in ('div#proof-composited', 'div#proof-filtered'):
                self.assertNotIn('backgroundSample', next(node for node in nodes if node['name'] == name))
            self.assertFalse(any(key.startswith('backgroundProbe') for node in nodes for key in node))
            self.assertEqual(page.call('Runtime.evaluate', {'expression': '''({
              markers:document.querySelectorAll('[data-webfig-background-proof]').length,
              sheets:document.adoptedStyleSheets.length
            })''', 'contextId': context_id, 'returnByValue': True})['result']['value'],
                             {'markers': 0, 'sheets': before})
        finally:
            if page:
                page.close()
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


if __name__ == '__main__':
    unittest.main()
