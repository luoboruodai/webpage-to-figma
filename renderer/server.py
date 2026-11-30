#!/usr/bin/env python3
"""Local, token-gated Chrome renderer for Webpage to Figma. Python stdlib only."""

import argparse
import base64
from contextlib import nullcontext
import hashlib
import hmac
import http.client
import json
import math
import os
from pathlib import Path
import secrets
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import quote, unquote, urlsplit, urlencode


def find_chrome():
    if sys.platform == 'darwin':
        candidates = [Path('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
                      Path.home() / 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
    elif sys.platform == 'win32':
        candidates = [Path(os.environ.get(name, '')) / 'Google/Chrome/Application/chrome.exe'
                      for name in ('PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA') if os.environ.get(name)]
    else:
        import shutil
        candidates = [Path(path) for name in ('google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser')
                      if (path := shutil.which(name))]
    return next((path for path in candidates if path.is_file()), candidates[0] if candidates else Path('google-chrome'))


DEFAULT_CHROME = find_chrome()


def open_chrome(chrome_path, url, profile=None):
    chrome = Path(chrome_path)
    if not chrome.is_file():
        raise OSError('Google Chrome is not installed. Install Chrome and run setup again.')
    command = [str(chrome)]
    if profile is not None:
        Path(profile).mkdir(parents=True, exist_ok=True)
        command.extend(['--user-data-dir=' + str(profile), '--no-first-run', '--no-default-browser-check'])
    command.append(url)
    options = {'creationflags': subprocess.CREATE_NO_WINDOW} if sys.platform == 'win32' else {'start_new_session': True}
    subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **options)
ALLOWED_ORIGINS = {'null', 'https://figma.com', 'https://www.figma.com', 'https://desktop.figma.com'}
MAX_REQUEST_BYTES = 4096
MAX_WS_BYTES = 64 * 1024 * 1024


class CaptureError(Exception):
    pass


class CDPWebSocket:
    """The small WebSocket subset needed by Chrome DevTools Protocol."""

    def __init__(self, url):
        parsed = urlsplit(url)
        if parsed.scheme != 'ws' or parsed.hostname not in ('127.0.0.1', 'localhost'):
            raise CaptureError('Chrome debugging endpoint is not local')
        self.sock = socket.create_connection((parsed.hostname, parsed.port), timeout=30)
        self.sock.settimeout(30)
        self.buffer = b''
        self.next_id = 1
        self.local_bundle = None
        self.events = []
        key = base64.b64encode(os.urandom(16)).decode('ascii')
        request = (
            f'GET {parsed.path} HTTP/1.1\r\nHost: {parsed.hostname}:{parsed.port}\r\n'
            f'Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\n'
            'Sec-WebSocket-Version: 13\r\n\r\n'
        )
        self.sock.sendall(request.encode('ascii'))
        response = b''
        while b'\r\n\r\n' not in response:
            response += self.sock.recv(4096)
            if len(response) > 16384:
                raise CaptureError('Invalid Chrome debugging handshake')
        header, self.buffer = response.split(b'\r\n\r\n', 1)
        expected = base64.b64encode(hashlib.sha1((key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode('ascii')).digest())
        if b' 101 ' not in header.split(b'\r\n')[0] or b'Sec-WebSocket-Accept: ' + expected not in header:
            raise CaptureError('Chrome debugging handshake failed')

    def close(self):
        self.sock.close()

    def _exact(self, length):
        while len(self.buffer) < length:
            part = self.sock.recv(min(65536, length - len(self.buffer)))
            if not part:
                raise CaptureError('Chrome debugging connection closed')
            self.buffer += part
        data, self.buffer = self.buffer[:length], self.buffer[length:]
        return data

    def _send_frame(self, payload, opcode=1):
        mask = os.urandom(4)
        size = len(payload)
        header = bytes([0x80 | opcode])
        if size < 126:
            header += bytes([0x80 | size])
        elif size < 65536:
            header += bytes([0x80 | 126]) + struct.pack('!H', size)
        else:
            header += bytes([0x80 | 127]) + struct.pack('!Q', size)
        masked = bytes(value ^ mask[index % 4] for index, value in enumerate(payload))
        self.sock.sendall(header + mask + masked)

    def _message(self):
        chunks = []
        total = 0
        while True:
            first, second = self._exact(2)
            opcode = first & 15
            size = second & 127
            if size == 126:
                size = struct.unpack('!H', self._exact(2))[0]
            elif size == 127:
                size = struct.unpack('!Q', self._exact(8))[0]
            if total + size > MAX_WS_BYTES:
                raise CaptureError('Capture exceeds the local renderer size limit')
            mask = self._exact(4) if second & 0x80 else None
            payload = self._exact(size)
            if mask:
                payload = bytes(value ^ mask[index % 4] for index, value in enumerate(payload))
            if opcode == 8:
                raise CaptureError('Chrome debugging connection closed')
            if opcode == 9:
                self._send_frame(payload, 10)
                continue
            if opcode not in (0, 1):
                continue
            chunks.append(payload)
            total += size
            if first & 0x80:
                message = json.loads(b''.join(chunks))
                if self.local_bundle and message.get('method') == 'Fetch.requestPaused':
                    self.send_command('Fetch.fulfillRequest', self.local_bundle.response(message['params']))
                    return {}
                return message

    def send_command(self, method, params):
        call_id = self.next_id
        self.next_id += 1
        self._send_frame(json.dumps({'id': call_id, 'method': method, 'params': params or {}}).encode('utf-8'))
        return call_id

    def call(self, method, params=None):
        self.sock.settimeout(30)
        call_id = self.send_command(method, params)
        while True:
            message = self._message()
            if message.get('id') == call_id:
                if 'error' in message:
                    raise CaptureError('Chrome: ' + message['error'].get('message', 'request failed'))
                return message.get('result', {})
            if 'method' in message:
                self.events.append(message)

    def wait_network_idle(self, quiet=0.8, maximum=10):
        pending = set()
        start = last_activity = time.monotonic()

        def drain():
            nonlocal last_activity
            retained = []
            for event in self.events:
                name = event.get('method')
                params = event.get('params', {})
                request_id = params.get('requestId')
                if name == 'Network.requestWillBeSent' and params.get('type') not in ('WebSocket', 'EventSource'):
                    pending.add(request_id)
                    last_activity = time.monotonic()
                elif name in ('Network.loadingFinished', 'Network.loadingFailed'):
                    pending.discard(request_id)
                    last_activity = time.monotonic()
                else:
                    retained.append(event)
            self.events = retained

        deadline = start + maximum
        while time.monotonic() < deadline:
            drain()
            now = time.monotonic()
            if not pending and now - last_activity >= quiet and now - start >= 1.2:
                return
            self.sock.settimeout(min(0.2, max(0.01, deadline - now)))
            try:
                message = self._message()
            except socket.timeout:
                continue
            if 'method' in message:
                self.events.append(message)

    def wait_event(self, name, timeout=30):
        deadline = time.monotonic() + timeout
        while True:
            for index, event in enumerate(self.events):
                if event.get('method') == name:
                    return self.events.pop(index)
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise CaptureError('Page did not finish loading')
            self.sock.settimeout(remaining)
            message = self._message()
            if message.get('method') == name:
                return message
            if 'method' in message:
                self.events.append(message)


def _chrome_json(port):
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
    try:
        conn.request('GET', '/json')
        response = conn.getresponse()
        if response.status != 200:
            raise CaptureError('Could not connect to isolated Chrome')
        return json.loads(response.read())
    finally:
        conn.close()


def _debug_port(profile, process):
    port_file = profile / 'DevToolsActivePort'
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise CaptureError('专用 Chrome 无法启动；请关闭手动登录窗口后重试。')
        try:
            lines = port_file.read_text(encoding='ascii').splitlines()
        except (FileNotFoundError, PermissionError):
            # Chrome can hold an exclusive handle while publishing this file on Windows.
            lines = []
        if lines and lines[0].isdigit():
            return int(lines[0])
        time.sleep(0.05)
    raise CaptureError('专用 Chrome 启动超时；请关闭手动登录窗口后重试。')


def _text_specs(node):
    if node.get('kind') == 'text' and 'fontProbeIndex' in node:
        yield node
    for child in node.get('children', []):
        yield from _text_specs(child)
    for child in node.get('svgText', []):
        yield from _text_specs(child)


def _font_node_id(websocket, object_id, pseudo=None):
    node_id = websocket.call('DOM.requestNode', {'objectId': object_id}).get('nodeId')
    if not node_id:
        return None
    if pseudo in ('::before', '::after'):
        host = websocket.call('DOM.describeNode', {'nodeId': node_id, 'depth': 1}).get('node', {})
        child = next((e for e in host.get('pseudoElements', []) if e.get('pseudoType') == pseudo[2:]), None)
        if not child:
            return None
        ids = websocket.call('DOM.pushNodesByBackendIdsToFrontend', {
            'backendNodeIds': [child['backendNodeId']]
        }).get('nodeIds', [])
        if not ids or not ids[0]:
            return None
        node_id = ids[0]
    return node_id


def _font_usage(websocket, object_id, pseudo=None):
    node_id = _font_node_id(websocket, object_id, pseudo)
    if not node_id:
        return []
    return websocket.call('CSS.getPlatformFontsForNode', {'nodeId': node_id}).get('fonts', [])


def _snapshot_text_object(websocket, context_id, index, value, snapshot):
    """Use a source node only while its text and captured font context still match."""
    data = json.dumps({'index': index, 'value': value, 'snapshot': snapshot}, separators=(',', ':'))
    expression = '''(() => {
      const data = ''' + data + ''';
      const node = window.__WEB_TO_FIGMA_FONT_TEXT_NODES__[data.index];
      if (!node || !node.isConnected) return null;
      const pseudo = data.snapshot.pseudo;
      const host = pseudo ? node : node.parentElement;
      if (!host || (!pseudo && node.nodeValue !== data.value)) return null;
      const style = getComputedStyle(host, pseudo || null);
      if (pseudo && style.content !== data.snapshot.content) return null;
      for (const property of Object.keys(data.snapshot.css)) {
        if (style.getPropertyValue(property) !== data.snapshot.css[property]) return null;
      }
      const language = host.closest('[lang]');
      if ((language ? language.lang : document.documentElement.lang) !== data.snapshot.lang) return null;
      return node;
    })()'''
    return websocket.call('Runtime.evaluate', {
        'expression': expression, 'contextId': context_id
    }).get('result', {}).get('objectId')


def _probe_snapshot_font(websocket, context_id, value, snapshot):
    """Measure the captured text with its captured CSS in a scoped ShadowRoot."""
    data = json.dumps({'value': value, 'snapshot': snapshot}, separators=(',', ':'))
    expression = '''(() => {
      const data = ''' + data + ''';
      let host = window.__WEB_TO_FIGMA_FONT_PROBE_HOST__;
      if (!host) {
        host = document.createElement('div');
        host.style.cssText = 'position:fixed;left:-100000px;top:0;width:max-content;pointer-events:none';
        host.attachShadow({mode:'open'});
        document.documentElement.appendChild(host);
        window.__WEB_TO_FIGMA_FONT_PROBE_HOST__ = host;
      }
      const root = host.shadowRoot;
      root.textContent = '';
      const span = document.createElement('span');
      for (const property of Object.keys(data.snapshot.css)) {
        span.style.setProperty(property, data.snapshot.css[property]);
      }
      if (data.snapshot.lang) span.lang = data.snapshot.lang;
      span.textContent = data.value;
      root.appendChild(span);
      span.getBoundingClientRect();
      return span.firstChild;
    })()'''
    return websocket.call('Runtime.evaluate', {
        'expression': expression, 'contextId': context_id
    }).get('result', {}).get('objectId')


def _probe_mixed_font_runs(websocket, context_id, value, snapshot, original_fonts):
    """Use short-lived, offscreen Shadow DOM text probes; never edit source text."""
    data = json.dumps({'value': value, 'snapshot': snapshot}, separators=(',', ':'))
    expression = '''(() => {
      const data = ''' + data + ''';
      const value = data.value;
      const pieces = new Intl.Segmenter(undefined, {granularity:'grapheme'}).segment(value);
      function category(s) {
        if (/\\p{Extended_Pictographic}/u.test(s)) return 'emoji';
        if (/[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}]/u.test(s)) return 'cjk';
        if (/^\\s+$/u.test(s)) return 'space';
        return /^[\\x00-\\x7f]+$/.test(s) ? 'latin' : 'other';
      }
      const groups = [];
      let seen = false;
      for (const part of pieces) {
        seen = true;
        const type = category(part.segment), end = part.index + part.segment.length;
        const last = groups[groups.length - 1];
        if (last && last.type === type && last.end === part.index) last.end = end;
        else groups.push({start:part.index, end, type});
        if (groups.length > 80) return null;
      }
      if (!seen) return null;
      let host = window.__WEB_TO_FIGMA_FONT_PROBE_HOST__;
      if (!host) {
        host = document.createElement('div');
        host.style.cssText = 'position:fixed;left:-100000px;top:0;width:max-content;pointer-events:none';
        host.attachShadow({mode:'open'});
        document.documentElement.appendChild(host);
        window.__WEB_TO_FIGMA_FONT_PROBE_HOST__ = host;
      }
      const root = host.shadowRoot;
      root.textContent = '';
      const css = data.snapshot.css;
      const lang = data.snapshot.lang;
      const nodes = [];
      for (const group of groups) {
        const span = document.createElement('span');
        for (const property of Object.keys(css)) span.style.setProperty(property, css[property]);
        if (lang) span.lang = lang;
        span.textContent = value.slice(group.start, group.end);
        root.appendChild(span);
        nodes.push(span.firstChild);
      }
      host.getBoundingClientRect();
      for (const node of nodes) node.parentElement.getBoundingClientRect();
      window.__WEB_TO_FIGMA_FONT_PROBE_NODES__ = nodes;
      return groups.map(group => ({start:group.start,end:group.end,space:group.type==='space'}));
    })()'''
    result = websocket.call('Runtime.evaluate', {
        'expression': expression, 'contextId': context_id, 'returnByValue': True
    })
    groups = result.get('result', {}).get('value')
    if not isinstance(groups, list) or not groups:
        return None
    original_keys = {(item['familyName'], item.get('postScriptName', '')) for item in original_fonts}
    evidence = []
    for probe_index, group in enumerate(groups):
        node = websocket.call('Runtime.evaluate', {
            'expression': 'window.__WEB_TO_FIGMA_FONT_PROBE_NODES__[' + str(probe_index) + ']',
            'contextId': context_id
        }).get('result', {})
        if not node.get('objectId'):
            return None
        fonts = [item for item in _font_usage(websocket, node['objectId']) if item.get('glyphCount', 0) > 0]
        if not fonts and not group.get('space'):
            websocket.call('Runtime.evaluate', {
                'expression': 'window.__WEB_TO_FIGMA_FONT_PROBE_NODES__[' + str(probe_index) + '].parentElement.getBoundingClientRect()',
                'contextId': context_id
            })
            fonts = [item for item in _font_usage(websocket, node['objectId']) if item.get('glyphCount', 0) > 0]
        if not fonts and group.get('space'):
            evidence.append((group, None))
            continue
        if len(fonts) != 1:
            return None
        font = fonts[0]
        if (font.get('familyName'), font.get('postScriptName', '')) not in original_keys:
            return None
        evidence.append((group, font))
    runs = []
    for position, (group, font) in enumerate(evidence):
        if font is None:
            font = next((evidence[prior][1] for prior in range(position - 1, -1, -1)
                         if evidence[prior][1] is not None), None)
            if font is None:
                font = next((later_font for _, later_font in evidence[position + 1:]
                             if later_font is not None), None)
            if font is None:
                return None
        run = {'start': group['start'], 'end': group['end'],
               'familyName': font['familyName'], 'postScriptName': font.get('postScriptName', ''),
               'isCustomFont': bool(font.get('isCustomFont'))}
        if runs and all(runs[-1][key] == run[key] for key in ('familyName', 'postScriptName', 'isCustomFont')) and runs[-1]['end'] == run['start']:
            runs[-1]['end'] = run['end']
        else:
            runs.append(run)
    return runs


def add_rendered_font_evidence(websocket, context_id, document):
    """Read actual platform fonts from original Text nodes without changing page DOM."""
    specs = [(spec, spec.pop('fontProbeIndex'), spec.pop('fontProbeStyle', None))
             for spec in list(_text_specs(document['root']))]
    if not specs:
        return []
    deadline = time.monotonic() + 10
    try:
        websocket.call('DOM.enable')
        websocket.call('CSS.enable')
        websocket.call('DOM.getDocument')
        for spec, index, snapshot in specs:
            if time.monotonic() >= deadline:
                break
            try:
                if not isinstance(snapshot, dict) or not snapshot.get('css'):
                    continue
                value = spec.get('characters', '')
                object_id = _snapshot_text_object(websocket, context_id, index, value, snapshot)
                fonts = _font_usage(websocket, object_id, snapshot.get('pseudo')) if object_id else []
                if not any(item.get('glyphCount', 0) > 0 for item in fonts):
                    object_id = _probe_snapshot_font(websocket, context_id, value, snapshot)
                    fonts = _font_usage(websocket, object_id) if object_id else []
                fonts = [dict(familyName=item['familyName'], postScriptName=item.get('postScriptName', ''),
                              isCustomFont=bool(item.get('isCustomFont')), glyphCount=item.get('glyphCount', 0))
                         for item in fonts if item.get('familyName') and item.get('glyphCount', 0) > 0]
                if fonts:
                    spec['renderedFonts'] = fonts
                    if len(fonts) == 1:
                        spec['resolvedFontFamily'] = fonts[0]['familyName']
                        spec['resolvedPostScriptName'] = fonts[0]['postScriptName']
                    else:
                        runs = _probe_mixed_font_runs(websocket, context_id, value, snapshot, fonts)
                        if runs and runs[0]['start'] == 0 and runs[-1]['end'] == len(spec.get('characters', '').encode('utf-16-le')) // 2:
                            spec['fontRuns'] = runs
            except (CaptureError, OSError, ValueError, KeyError, TypeError):
                # The original text may have been unmounted by a live app after capture.
                continue
    finally:
        try:
            websocket.call('Runtime.evaluate', {
                'expression': 'if (window.__WEB_TO_FIGMA_FONT_PROBE_HOST__) { window.__WEB_TO_FIGMA_FONT_PROBE_HOST__.remove(); delete window.__WEB_TO_FIGMA_FONT_PROBE_HOST__; delete window.__WEB_TO_FIGMA_FONT_PROBE_NODES__; }',
                'contextId': context_id
            })
        except (CaptureError, OSError):
            pass
    return specs


def _png_rgb(encoded):
    """Decode Chrome's 8-bit RGB/RGBA screenshot without a color-space round trip."""
    data = base64.b64decode(encoded)
    if not data.startswith(b'\x89PNG\r\n\x1a\n'):
        raise ValueError('Chrome screenshot is not PNG')
    width = height = color_type = None
    chunks = []
    offset = 8
    while offset + 12 <= len(data):
        length = struct.unpack_from('>I', data, offset)[0]
        kind = data[offset + 4:offset + 8]
        payload = data[offset + 8:offset + 8 + length]
        if kind == b'IHDR':
            width, height, depth, color_type, compression, filtering, interlace = struct.unpack('>IIBBBBB', payload)
            if depth != 8 or color_type not in (2, 6) or interlace:
                raise ValueError('Unsupported Chrome screenshot format')
        elif kind == b'IDAT':
            chunks.append(payload)
        elif kind == b'IEND':
            break
        offset += length + 12
    channels = 3 if color_type == 2 else 4
    stride = width * channels
    raw = zlib.decompress(b''.join(chunks))
    previous = bytearray(stride)
    rgb = bytearray(width * height * 3)
    position = 0
    for y in range(height):
        method = raw[position]
        row = bytearray(raw[position + 1:position + 1 + stride])
        position += stride + 1
        for column in range(stride):
            left = row[column - channels] if column >= channels else 0
            above = previous[column]
            upper_left = previous[column - channels] if column >= channels else 0
            if method == 1:
                row[column] = (row[column] + left) & 255
            elif method == 2:
                row[column] = (row[column] + above) & 255
            elif method == 3:
                row[column] = (row[column] + (left + above) // 2) & 255
            elif method == 4:
                predictor = left + above - upper_left
                distances = (abs(predictor - left), abs(predictor - above), abs(predictor - upper_left))
                row[column] = (row[column] + (left, above, upper_left)[distances.index(min(distances))]) & 255
            elif method != 0:
                raise ValueError('Unsupported Chrome screenshot filter')
        if channels == 3:
            rgb[y * width * 3:(y + 1) * width * 3] = row
        else:
            for x in range(width):
                if row[x * 4 + 3] != 255:
                    raise ValueError('Chrome screenshot has transparent pixels')
                rgb[(y * width + x) * 3:(y * width + x) * 3 + 3] = row[x * 4:x * 4 + 3]
        previous = row
    return width, height, bytes(rgb)


def _full_viewport_crop(websocket, context_id, viewport, area):
    """Crop a full 1x Chrome frame in a detached canvas, away from page DOM."""
    captured = websocket.call('Page.captureScreenshot', {
        'format': 'png', 'fromSurface': True
    })['data']
    left, top, right, bottom = (area[key] for key in ('left', 'top', 'right', 'bottom'))
    if not (0 <= left < right <= viewport['width'] and 0 <= top < bottom <= viewport['height']):
        raise CaptureError('Chrome image proof crop is outside the viewport')
    payload = json.dumps({'png': captured,
                          'viewport': viewport, 'area': area}, separators=(',', ':'))
    result = websocket.call('Runtime.evaluate', {
        'expression': '''(async function() {
          var data = ''' + payload + ''';
          var raw = atob(data.png), bytes = new Uint8Array(raw.length);
          for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
          var image = await createImageBitmap(new Blob([bytes], {type:'image/png'}));
          if (image.width !== data.viewport.width || image.height !== data.viewport.height) {
            image.close(); return null;
          }
          var box = data.area;
          var canvas = document.createElement('canvas');
          canvas.width = box.right - box.left;
          canvas.height = box.bottom - box.top;
          canvas.getContext('2d').drawImage(image, box.left, box.top, canvas.width, canvas.height,
            0, 0, canvas.width, canvas.height);
          image.close();
          return canvas.toDataURL('image/png');
        })()''', 'contextId': context_id, 'awaitPromise': True, 'returnByValue': True
    })
    cropped = result.get('result', {}).get('value')
    if not cropped or not cropped.startswith('data:image/png;base64,'):
        raise CaptureError('Chrome screenshot viewport changed during image proof')
    return cropped.split(',', 1)[1]


def _background_frames(node):
    if node.get('kind') == 'frame':
        yield node
    for child in node.get('children', []):
        yield from _background_frames(child)


def add_background_samples(websocket, context_id, document):
    """Prove a composited CSS fill against the page's own flat backdrop."""
    specs = []
    for spec in _background_frames(document['root']):
        index = spec.pop('backgroundProbeIndex', None)
        color = spec.pop('backgroundProbeColor', None)
        rect = spec.pop('backgroundProbeRect', None)
        if isinstance(index, int) and isinstance(color, str) and isinstance(rect, list):
            specs.append((spec, index, color, rect))
    if not specs:
        return
    viewport = document['viewport']
    deadline = time.monotonic() + 15
    for spec, index, color, rect in specs[:24]:
        if time.monotonic() >= deadline:
            break
        try:
            values = [float(part) for part in color[5:-1].split(',')]
            if not color.startswith('rgba(') or len(values) != 4:
                continue
            foreground = [int(value) for value in values[:3]]
            alpha8 = math.floor(values[3] * 255 + .5)
            if not 0 < alpha8 < 255:
                continue
            data = json.dumps({'index': index, 'color': color, 'rect': rect,
                               'viewport': viewport}, separators=(',', ':'))
            bounds = websocket.call('Runtime.evaluate', {
                'expression': '''(() => {
                  const data = ''' + data + ''';
                  const element = (window.__WEB_TO_FIGMA_BACKGROUND_NODES__ || [])[data.index];
                  if (!element || !element.isConnected) return null;
                  const style = getComputedStyle(element), rect = element.getBoundingClientRect();
                  if (style.backgroundColor !== data.color || style.backgroundImage !== 'none' ||
                      +style.opacity !== 1 || style.mixBlendMode !== 'normal' ||
                      style.backdropFilter !== 'none' ||
                      [rect.left,rect.top,rect.width,rect.height].some((v,i) => Math.abs(v-data.rect[i]) > .05)) return null;
                  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
                    const paint = getComputedStyle(parent);
                    if (+paint.opacity !== 1 || paint.mixBlendMode !== 'normal' ||
                        paint.backdropFilter !== 'none') return null;
                  }
                  const corners = [style.borderTopLeftRadius,style.borderTopRightRadius,
                    style.borderBottomRightRadius,style.borderBottomLeftRadius];
                  const radius = Math.max(...corners.map(v => parseFloat(v) || 0));
                  const border = Math.max(parseFloat(style.borderTopWidth)||0,parseFloat(style.borderRightWidth)||0,
                    parseFloat(style.borderBottomWidth)||0,parseFloat(style.borderLeftWidth)||0);
                  const inset = Math.max(2,border+2);
                  const left = Math.max(0,Math.ceil(rect.left+inset));
                  const top = Math.max(0,Math.ceil(rect.top+inset));
                  const right = Math.min(data.viewport.width,Math.floor(rect.right-inset),left+64);
                  const bottom = Math.min(data.viewport.height,Math.floor(rect.bottom-inset),top+32);
                  if (right-left < 7 || bottom-top < 4) return null;
                  function awayFromCorner(x,y) {
                    const localX = x+.5-rect.left, localY = y+.5-rect.top;
                    const corner = Math.min(10,radius+1);
                    return !((localX < corner || localX > rect.width-corner) &&
                      (localY < corner || localY > rect.height-corner));
                  }
                  const groups = [];
                  for (let y=top; y+1<bottom; y+=2) for (let x=left; x+2<right; x+=2) {
                    if ([0,1,2].every(dx => awayFromCorner(x+dx,y) && awayFromCorner(x+dx,y+1) &&
                        document.elementFromPoint(x+dx+.5,y+.5) === element &&
                        document.elementFromPoint(x+dx+.5,y+1.5) === element)) groups.push([x-left,y-top]);
                  }
                  return groups.length ? {left,top,right,bottom,groups} : null;
                })()''', 'contextId': context_id, 'returnByValue': True
            }).get('result', {}).get('value')
            if not bounds:
                continue
            area = {key: bounds[key] for key in ('left', 'top', 'right', 'bottom')}
            source = _full_viewport_crop(websocket, context_id, viewport, area)
            hidden = None
            try:
                hide = websocket.call('Runtime.evaluate', {
                    'expression': '''new Promise(resolve => {
                      const data = ''' + data + ''';
                      const element = (window.__WEB_TO_FIGMA_BACKGROUND_NODES__ || [])[data.index];
                      if (!element || !element.isConnected || window.__WEB_TO_FIGMA_BG_PROOF__ ||
                          !window.CSSStyleSheet || element.hasAttribute('data-webfig-background-proof')) return resolve(false);
                      const rect = element.getBoundingClientRect();
                      if ([rect.left,rect.top,rect.width,rect.height].some((v,i) => Math.abs(v-data.rect[i]) > .05) ||
                          getComputedStyle(element).backgroundColor !== data.color) return resolve(false);
                      const token = 'proof-' + data.index + '-' + Math.random().toString(36).slice(2);
                      const sheet = new CSSStyleSheet();
                      sheet.replaceSync('[data-webfig-background-proof="' + token + '"] { background-color: transparent !important; }');
                      window.__WEB_TO_FIGMA_BG_PROOF__ = {element,sheet,token};
                      document.adoptedStyleSheets = [...document.adoptedStyleSheets,sheet];
                      element.setAttribute('data-webfig-background-proof',token);
                      requestAnimationFrame(() => resolve(getComputedStyle(element).backgroundColor === 'rgba(0, 0, 0, 0)'));
                    })''', 'contextId': context_id, 'awaitPromise': True,
                    'returnByValue': True
                }).get('result', {}).get('value')
                if hide is True:
                    hidden = _full_viewport_crop(websocket, context_id, viewport, area)
            finally:
                websocket.call('Runtime.evaluate', {
                    'expression': '''new Promise(resolve => {
                      const proof = window.__WEB_TO_FIGMA_BG_PROOF__;
                      if (proof) {
                        if (proof.element.getAttribute('data-webfig-background-proof') === proof.token)
                          proof.element.removeAttribute('data-webfig-background-proof');
                        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(sheet => sheet !== proof.sheet);
                        delete window.__WEB_TO_FIGMA_BG_PROOF__;
                      }
                      requestAnimationFrame(() => resolve(true));
                    })''', 'contextId': context_id, 'awaitPromise': True
                })
            if hidden is None:
                continue
            restored = _full_viewport_crop(websocket, context_id, viewport, area)
            width, height, source_rgb = _png_rgb(source)
            hidden_width, hidden_height, hidden_rgb = _png_rgb(hidden)
            restored_width, restored_height, restored_rgb = _png_rgb(restored)
            if ((width, height) != (area['right']-area['left'],area['bottom']-area['top']) or
                    (hidden_width,hidden_height) != (width,height) or
                    (restored_width,restored_height) != (width,height) or source_rgb != restored_rgb):
                continue
            def pixel(rgb, x, y):
                offset = (y * width + x) * 3
                return tuple(rgb[offset:offset+3])
            def rounded(value):
                return math.floor(value + .5)
            valid = []
            for x, y in bounds['groups']:
                backdrop = pixel(hidden_rgb, x, y)
                composite = pixel(source_rgb, x, y)
                if (not all(pixel(hidden_rgb, x+dx, y+dy) == backdrop and
                            pixel(source_rgb, x+dx, y+dy) == composite
                            for dy in (0,1) for dx in (0,1,2)) or composite == backdrop):
                    continue
                direct = tuple(rounded((alpha8*f+(255-alpha8)*b)/255)
                               for f,b in zip(foreground,backdrop))
                separate = tuple(min(255,rounded(alpha8*f/255)+rounded((255-alpha8)*b/255))
                                 for f,b in zip(foreground,backdrop))
                if composite == separate and composite != direct:
                    valid.append((x,y,backdrop,composite))
            for first in valid:
                if any(other[2:] == first[2:] and
                       (abs(other[0]-first[0]) >= 4 or abs(other[1]-first[1]) >= 3)
                       for other in valid):
                    spec['backgroundSample'] = {'backdrop': list(first[2]), 'composite': list(first[3])}
                    break
        except (CaptureError, OSError, ValueError, KeyError, TypeError, IndexError):
            # Unstable pages keep the original editable CSS color.
            continue


def _flat_ink_crop(source, hidden, width, height):
    """Keep the complete glyph and a flat one-pixel margin for native placement trials."""
    if hidden == hidden[:3] * (width * height):
        return 0, 0, width, height, source, hidden[:3]
    left, top, right, bottom = width, height, -1, -1
    for y in range(height):
        for x in range(width):
            i = (y * width + x) * 3
            if source[i:i+3] != hidden[i:i+3]:
                left, right = min(left, x), max(right, x)
                top, bottom = min(top, y), max(bottom, y)
    if left <= 0 or top <= 0 or right >= width - 1 or bottom >= height - 1 or right < left:
        return None
    left, top, right, bottom = left - 1, top - 1, right + 2, bottom + 2
    stride = width * 3
    row_width = (right - left) * 3
    first = top * stride + left * 3
    background = hidden[first:first+3]
    flat_row = background * (right - left)
    rows = []
    for start in range(first, bottom * stride, stride):
        if hidden[start:start+row_width] != flat_row:
            return None
        rows.append(source[start:start+row_width])
    return left, top, right - left, bottom - top, b''.join(rows), background


def add_text_ink_samples(websocket, context_id, document, specs):
    """Retain source glyph RGB solely as evidence for editable text positioning."""
    deadline = time.monotonic() + 25
    sampled = 0
    viewport = document['viewport']
    for spec, index, snapshot in specs:
        if sampled >= 80 or time.monotonic() >= deadline:
            break
        lines = spec.get('textLines') or []
        if (len(lines) != 1 or not lines[0].get('characters') or
                not 0 < spec.get('fontSize', 0) <= 18 or not spec.get('renderedFonts') or
                not isinstance(snapshot, dict) or not snapshot.get('css')):
            continue
        value = spec.get('characters', '')
        try:
            source_object = _snapshot_text_object(websocket, context_id, index, value, snapshot)
            if not source_object:
                continue
            pseudo = snapshot.get('pseudo')
            quad = None
            if pseudo:
                node_id = _font_node_id(websocket, source_object, pseudo)
                if not node_id:
                    continue
                quad = websocket.call('DOM.getBoxModel', {'nodeId': node_id})['model']['content']
                if (len(quad) != 8 or quad[0] != quad[6] or quad[2] != quad[4] or
                        quad[1] != quad[3] or quad[5] != quad[7]):
                    continue
            data = json.dumps({'index': index, 'value': value, 'snapshot': snapshot,
                               'viewport': viewport, 'quad': quad}, separators=(',', ':'))
            bounds = websocket.call('Runtime.evaluate', {
                'expression': '''(() => {
                  const data = ''' + data + ''';
                  const node = window.__WEB_TO_FIGMA_FONT_TEXT_NODES__[data.index];
                  const pseudo = data.snapshot.pseudo;
                  if (!node || !node.isConnected || (!pseudo && node.nodeValue !== data.value)) return null;
                  const host = pseudo ? node : node.parentElement;
                  const style = getComputedStyle(host, pseudo || null);
                  if (pseudo && (window.scrollX || window.scrollY || style.content !== data.snapshot.content)) return null;
                  if (style.textShadow !== 'none' || style.backgroundClip === 'text' ||
                      !/^rgba?\\(/.test(style.color) || +style.opacity !== 1) return null;
                  for (let parent = host; parent; parent = parent.parentElement) {
                    const paint = getComputedStyle(parent);
                    if (+paint.opacity !== 1 || paint.filter !== 'none' ||
                        paint.backdropFilter !== 'none' || paint.mixBlendMode !== 'normal') return null;
                  }
                  const range = document.createRange();
                  range.selectNodeContents(node);
                  const rect = pseudo
                    ? new DOMRect(data.quad[0], data.quad[1], data.quad[2]-data.quad[0], data.quad[7]-data.quad[1])
                    : range.getBoundingClientRect();
                  const anchor = pseudo ? host.getBoundingClientRect() : rect;
                  const left = Math.floor(rect.left - 2), top = Math.floor(rect.top - 2);
                  const right = Math.ceil(rect.right + 2), bottom = Math.ceil(rect.bottom + 2);
                  if (rect.width <= 0 || rect.height <= 0 || right-left > 384 ||
                      bottom-top > 40 || (right-left)*(bottom-top) > 15000 ||
                      left < 0 || top < 0 || right > data.viewport.width || bottom > data.viewport.height) return null;
                  return {left,top,width:right-left,height:bottom-top,
                    range:[anchor.left,anchor.top,anchor.width,anchor.height],
                    scrollX:window.scrollX,scrollY:window.scrollY};
                })()''', 'contextId': context_id, 'returnByValue': True
            }).get('result', {}).get('value')
            if not bounds:
                continue
            clip = {'x': bounds['left'] + bounds['scrollX'],
                    'y': bounds['top'] + bounds['scrollY'],
                    'width': bounds['width'], 'height': bounds['height'], 'scale': 1}
            source = websocket.call('Page.captureScreenshot', {
                'format': 'png', 'fromSurface': True, 'clip': clip})['data']
            hidden = None
            try:
                hide_data = json.dumps({'index': index, 'value': value, 'range': bounds['range'],
                                        'pseudo': pseudo, 'content': snapshot.get('content')},
                                       separators=(',', ':'))
                hide = websocket.call('Runtime.evaluate', {
                    'expression': '''new Promise(resolve => {
                      const data = ''' + hide_data + ''';
                      const node = window.__WEB_TO_FIGMA_FONT_TEXT_NODES__[data.index];
                      if (!node || !node.isConnected || window.__WEB_TO_FIGMA_INK_PROOF__ ||
                          !window.CSSStyleSheet) return resolve(false);
                      const range = document.createRange();
                      range.selectNodeContents(node);
                      const name = 'webfigink' + data.index;
                      const sheet = new CSSStyleSheet();
                      if (data.pseudo) {
                        if (getComputedStyle(node, data.pseudo).content !== data.content ||
                            node.hasAttribute('data-webfig-ink-proof')) return resolve(false);
                        sheet.replaceSync('[data-webfig-ink-proof="'+name+'"]'+data.pseudo+
                          '{-webkit-text-fill-color:transparent!important;text-shadow:none!important;}');
                        window.__WEB_TO_FIGMA_INK_PROOF__ = {sheet, name, host:node};
                        node.setAttribute('data-webfig-ink-proof',name);
                      } else {
                        if (node.nodeValue !== data.value || !window.Highlight || !window.CSS ||
                            !CSS.highlights || CSS.highlights.has(name)) return resolve(false);
                        sheet.replaceSync('::highlight(' + name + ') { color: transparent !important; text-shadow: none !important; }');
                        window.__WEB_TO_FIGMA_INK_PROOF__ = {sheet, name};
                        CSS.highlights.set(name, new Highlight(range));
                      }
                      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
                      const rect = data.pseudo ? node.getBoundingClientRect() : range.getBoundingClientRect(), before = data.range;
                      if ([rect.left,rect.top,rect.width,rect.height].some((v,i) => Math.abs(v-before[i]) > .05)) return resolve(false);
                      requestAnimationFrame(() => resolve(true));
                    })''', 'contextId': context_id, 'awaitPromise': True,
                    'returnByValue': True
                }).get('result', {}).get('value')
                if hide is True:
                    hidden = websocket.call('Page.captureScreenshot', {
                        'format': 'png', 'fromSurface': True, 'clip': clip})['data']
            finally:
                websocket.call('Runtime.evaluate', {
                    'expression': '''new Promise(resolve => {
                      const proof = window.__WEB_TO_FIGMA_INK_PROOF__;
                      if (proof) {
                        if (proof.host) {
                          if (proof.host.getAttribute('data-webfig-ink-proof') === proof.name)
                            proof.host.removeAttribute('data-webfig-ink-proof');
                        } else CSS.highlights.delete(proof.name);
                        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(sheet => sheet !== proof.sheet);
                        delete window.__WEB_TO_FIGMA_INK_PROOF__;
                      }
                      requestAnimationFrame(() => resolve(true));
                    })''', 'contextId': context_id, 'awaitPromise': True
                })
            if hidden is None:
                continue
            restored = websocket.call('Page.captureScreenshot', {
                'format': 'png', 'fromSurface': True, 'clip': clip})['data']
            width, height, source_rgb = _png_rgb(source)
            hidden_width, hidden_height, hidden_rgb = _png_rgb(hidden)
            restored_width, restored_height, restored_rgb = _png_rgb(restored)
            if ((width, height) != (clip['width'], clip['height']) or
                    (hidden_width, hidden_height) != (width, height) or
                    (restored_width, restored_height) != (width, height) or
                    source_rgb != restored_rgb or source_rgb == hidden_rgb):
                continue
            crop = _flat_ink_crop(source_rgb, hidden_rgb, width, height)
            if crop is None:
                continue
            left, top, width, height, source_rgb, background = crop
            lines[0]['inkSample'] = {
                'left': bounds['left'] + bounds['scrollX'] + left,
                'top': bounds['top'] + bounds['scrollY'] + top,
                'width': width, 'height': height, 'background': list(background),
                'pixels': base64.b64encode(source_rgb).decode('ascii')
            }
            sampled += 1
        except (CaptureError, OSError, ValueError, KeyError, TypeError):
            # An unstable or overlapping text stays editable without a sample.
            continue


def _source_only_pixels(websocket, context_id, render, source, viewport):
    """Prove each retained page pixel comes solely from this IMG's opaque contribution."""
    left = max(0, math.floor(render['left']))
    top = max(0, math.floor(render['top']))
    right = min(viewport['width'], math.ceil(render['left'] + render['width']))
    bottom = min(viewport['height'], math.ceil(render['top'] + render['height']))
    if right - left < 8 or bottom - top < 8:
        return None
    params = {'index': render['index'], 'source': source, 'rect': render,
              'area': {'left': left, 'top': top, 'right': right, 'bottom': bottom}}
    prepare = '''(async function() {
      var data = ''' + json.dumps(params, separators=(',', ':')) + ''';
      var image = window.__WEB_TO_FIGMA_IMAGE_NODES__[data.index];
      if (!image || !image.isConnected || image.hasAttribute('srcset') ||
          (image.parentElement && image.parentElement.tagName === 'PICTURE')) return false;
      var rect = image.getBoundingClientRect();
      if (Math.abs(rect.left - data.rect.left) > .05 || Math.abs(rect.top - data.rect.top) > .05 ||
          Math.abs(rect.width - data.rect.width) > .05 || Math.abs(rect.height - data.rect.height) > .05) return false;
      var ancestors = new Set();
      for (var parent = image; parent; parent = parent.parentElement) {
        ancestors.add(parent);
        if (parent.shadowRoot) return false;
        var style = getComputedStyle(parent);
        if (style.display === 'none' || style.visibility !== 'visible' || +style.opacity !== 1 ||
            style.filter !== 'none' || style.backdropFilter !== 'none' ||
            style.mixBlendMode !== 'normal' || style.clipPath !== 'none' ||
            (style.maskImage && style.maskImage !== 'none')) return false;
        for (var suffix of ['::before', '::after']) {
          var pseudo = getComputedStyle(parent, suffix);
          if (pseudo && pseudo.content !== 'none' && pseudo.content !== 'normal' &&
              pseudo.visibility === 'visible' && +pseudo.opacity > 0) return false;
        }
      }
      function visible(element) {
        for (var current = element; current; current = current.parentElement) {
          var style = getComputedStyle(current);
          if (style.display === 'none' || style.visibility !== 'visible' || +style.opacity === 0) return false;
        }
        return true;
      }
      for (var element of document.querySelectorAll('*')) {
        if (ancestors.has(element) || !visible(element)) continue;
        var box = element.getBoundingClientRect();
        if (box.width > 0 && box.height > 0 && box.right > data.area.left &&
            box.left < data.area.right && box.bottom > data.area.top && box.top < data.area.bottom) return false;
      }
      var centerX = Math.max(data.area.left + .5, Math.min(data.area.right - .5, rect.left + rect.width / 2));
      var centerY = Math.max(data.area.top + .5, Math.min(data.area.bottom - .5, rect.top + rect.height / 2));
      if (document.elementsFromPoint(centerX, centerY).find(visible) !== image) return false;
      var original = new Image();
      original.src = data.source;
      await original.decode();
      if (original.naturalWidth !== image.naturalWidth || original.naturalHeight !== image.naturalHeight) return false;
      var canvas = document.createElement('canvas');
      canvas.width = original.naturalWidth; canvas.height = original.naturalHeight;
      var context = canvas.getContext('2d');
      context.drawImage(original, 0, 0);
      var pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      for (var p = 0; p < pixels.data.length; p += 4) pixels.data[p] = pixels.data[p+1] = pixels.data[p+2] = 0;
      context.putImageData(pixels, 0, 0);
      var black = canvas.toDataURL('image/png');
      for (var p = 0; p < pixels.data.length; p += 4) pixels.data[p] = pixels.data[p+1] = pixels.data[p+2] = 255;
      context.putImageData(pixels, 0, 0);
      window.__WEB_TO_FIGMA_PIXEL_PROOF__ = {image: image, black: black,
        white: canvas.toDataURL('image/png'), hadSrc: image.hasAttribute('src'),
        originalSrc: image.getAttribute('src'), rect: data.rect};
      return true;
    })()'''
    result = websocket.call('Runtime.evaluate', {
        'expression': prepare, 'contextId': context_id, 'awaitPromise': True, 'returnByValue': True
    })
    if result.get('result', {}).get('value') is not True:
        return None
    area = {'left': left, 'top': top, 'right': right, 'bottom': bottom}
    shots = []
    try:
        shots.append(_full_viewport_crop(websocket, context_id, viewport, area))
        for color in ('black', 'white'):
            switch = '''(async function() {
              var proof = window.__WEB_TO_FIGMA_PIXEL_PROOF__;
              proof.image.src = proof.''' + color + ''';
              await proof.image.decode();
              await new Promise(function(resolve) { requestAnimationFrame(resolve); });
              var box = proof.image.getBoundingClientRect(), rect = proof.rect;
              return Math.abs(box.left - rect.left) <= .05 &&
                Math.abs(box.top - rect.top) <= .05 && Math.abs(box.width - rect.width) <= .05 &&
                Math.abs(box.height - rect.height) <= .05;
            })()'''
            response = websocket.call('Runtime.evaluate', {
                'expression': switch, 'contextId': context_id, 'awaitPromise': True, 'returnByValue': True
            })
            if response.get('result', {}).get('value') is not True:
                return None
            shots.append(_full_viewport_crop(websocket, context_id, viewport, area))
    finally:
        try:
            websocket.call('Runtime.evaluate', {'expression': '''(async function() {
              var proof = window.__WEB_TO_FIGMA_PIXEL_PROOF__;
              if (!proof) return;
              if (proof.hadSrc) proof.image.setAttribute('src', proof.originalSrc);
              else proof.image.removeAttribute('src');
              if (proof.hadSrc) {
                await proof.image.decode();
                await new Promise(function(resolve) { requestAnimationFrame(resolve); });
              }
              delete window.__WEB_TO_FIGMA_PIXEL_PROOF__;
            })()''', 'contextId': context_id, 'awaitPromise': True})
        except (CaptureError, OSError):
            pass
    shots.append(_full_viewport_crop(websocket, context_id, viewport, area))
    return {'shots': shots, 'offsetX': left - math.floor(render['left']),
            'offsetY': top - math.floor(render['top'])}


def add_image_display_assets(websocket, context_id, document):
    """Rasterize captured PNGs alone, with their CSS fit and translation layers."""
    def image_specs(node):
        if '_imageRender' in node:
            yield node
        for child in node.get('children', []):
            yield from image_specs(child)

    specs = list(image_specs(document['root']))
    if not specs:
        return
    pending = []
    failures = 0
    for spec in specs:
        render = spec.pop('_imageRender')
        if spec.get('kind') != 'image':
            continue
        source = document['assets'].get(spec.get('asset'))
        if render.get('unsupportedTransform') or not source or not source.startswith('data:image/png;base64,'):
            failures += 1
            continue
        left = math.floor(render['left'])
        top = math.floor(render['top'])
        width = math.ceil(render['left'] + render['width']) - left
        height = math.ceil(render['top'] + render['height']) - top
        if width > 0 and height > 0:
            pending.append((spec, source, render, left, top, width, height))
    if not pending:
        return
    contributions = {}
    for index, (spec, source, render, left, top, width, height) in enumerate(pending, 1):
        try:
            proof = _source_only_pixels(websocket, context_id, render, source, document['viewport'])
            if proof:
                contributions[index] = proof
        except (CaptureError, OSError, KeyError, ValueError, TypeError):
            pass
    websocket.events.clear()
    websocket.call('Page.navigate', {'url': 'about:blank'})
    websocket.wait_event('Page.loadEventFired')
    websocket.call('Emulation.setDefaultBackgroundColorOverride', {
        'color': {'r': 0, 'g': 0, 'b': 0, 'a': 0}
    })
    for index, (spec, source, render, left, top, width, height) in enumerate(pending, 1):
        try:
            params = dict(render)
            params['source'] = source
            expression = '''new Promise(function(resolve, reject) {
              var data = ''' + json.dumps(params, separators=(',', ':')) + ''';
              document.body.innerHTML = '';
              document.body.style.margin = '0';
              document.body.style.minWidth = Math.ceil(data.left + data.width) + 'px';
              document.body.style.minHeight = Math.ceil(data.top + data.height) + 'px';
              var parent = document.body;
              var parentLeft = 0, parentTop = 0;
              for (var i = 0; i < data.ancestors.length; i++) {
                var layer = data.ancestors[i];
                var wrapper = document.createElement('div');
                wrapper.style.position = 'absolute';
                wrapper.style.left = (layer.left - layer.x - parentLeft) + 'px';
                wrapper.style.top = (layer.top - layer.y - parentTop) + 'px';
                wrapper.style.width = layer.width + 'px';
                wrapper.style.height = layer.height + 'px';
                if (layer.transformed) {
                  wrapper.style.transform = 'matrix(1,0,0,1,' + layer.x + ',' + layer.y + ')';
                  wrapper.style.transformOrigin = '0 0';
                }
                parent.appendChild(wrapper);
                parent = wrapper;
                parentLeft = layer.left;
                parentTop = layer.top;
              }
              var image = document.createElement('img');
              image.style.position = 'absolute';
              image.style.left = (data.left - parentLeft) + 'px';
              image.style.top = (data.top - parentTop) + 'px';
              image.style.width = data.width + 'px';
              image.style.height = data.height + 'px';
              image.style.boxSizing = 'border-box';
              image.style.objectFit = data.fit;
              image.style.objectPosition = data.position;
              image.style.imageRendering = data.rendering;
              image.style.padding = data.padding.join(' ');
              image.style.borderStyle = 'solid';
              image.style.borderWidth = data.border.join(' ');
              image.style.borderColor = 'transparent';
              image.onload = function() { requestAnimationFrame(function() { resolve(true); }); };
              image.onerror = function() { reject(new Error('image decode failed')); };
              parent.appendChild(image);
              image.src = data.source;
            })'''
            result = websocket.call('Runtime.evaluate', {'expression': expression, 'awaitPromise': True})
            if 'exceptionDetails' in result:
                raise CaptureError('Chrome image decode failed')
            shot = websocket.call('Page.captureScreenshot', {
                'format': 'png', 'fromSurface': True, 'captureBeyondViewport': True,
                'clip': {'x': left, 'y': top, 'width': width, 'height': height, 'scale': 1}
            })['data']
            proof = contributions.get(index)
            if proof:
                merge = '''(async function() {
                  var data = ''' + json.dumps({
                    'clean': 'data:image/png;base64,' + shot,
                    'original': 'data:image/png;base64,' + proof['shots'][0],
                    'black': 'data:image/png;base64,' + proof['shots'][1],
                    'white': 'data:image/png;base64,' + proof['shots'][2],
                    'restored': 'data:image/png;base64,' + proof['shots'][3],
                    'x': proof['offsetX'], 'y': proof['offsetY']
                }, separators=(',', ':')) + ''';
                  async function pixels(url) {
                    var image = new Image(); image.src = url; await image.decode();
                    var canvas = document.createElement('canvas');
                    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
                    var context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
                    return {canvas: canvas, context: context,
                      pixels: context.getImageData(0, 0, canvas.width, canvas.height)};
                  }
                  var clean = await pixels(data.clean), original = await pixels(data.original);
                  var black = await pixels(data.black), white = await pixels(data.white);
                  var restored = await pixels(data.restored);
                  if (original.canvas.width !== black.canvas.width || original.canvas.width !== white.canvas.width ||
                      original.canvas.width !== restored.canvas.width || original.canvas.height !== black.canvas.height ||
                      original.canvas.height !== white.canvas.height || original.canvas.height !== restored.canvas.height) return null;
                  var target = clean.pixels.data, source = original.pixels.data;
                  var dark = black.pixels.data, light = white.pixels.data;
                  var again = restored.pixels.data, count = 0;
                  for (var y = 0; y < original.canvas.height; y++) {
                    for (var x = 0; x < original.canvas.width; x++) {
                      var from = (y * original.canvas.width + x) * 4;
                      var to = ((data.y + y) * clean.canvas.width + data.x + x) * 4;
                      if (dark[from] === 0 && dark[from+1] === 0 && dark[from+2] === 0 && dark[from+3] === 255 &&
                          light[from] === 255 && light[from+1] === 255 && light[from+2] === 255 && light[from+3] === 255 &&
                          source[from] === again[from] && source[from+1] === again[from+1] &&
                          source[from+2] === again[from+2] &&
                          target[to+3] === 255) {
                        target[to] = source[from]; target[to+1] = source[from+1];
                        target[to+2] = source[from+2]; target[to+3] = 255; count++;
                      }
                    }
                  }
                  if (!count) return null;
                  clean.context.putImageData(clean.pixels, 0, 0);
                  return {asset: clean.canvas.toDataURL('image/png'), count: count};
                })()'''
                merged = websocket.call('Runtime.evaluate', {
                    'expression': merge, 'awaitPromise': True, 'returnByValue': True
                }).get('result', {}).get('value')
                if merged and merged.get('count', 0) > 0:
                    shot = merged['asset'].split(',', 1)[1]
                    spec['displayVerifiedPixels'] = merged['count']
            key = 'display-image-' + str(index)
            document['assets'][key] = 'data:image/png;base64,' + shot
            spec['displayAsset'] = key
            spec['displayBox'] = {
                'x': round(left - render['parentLeft'], 2),
                'y': round(top - render['parentTop'], 2),
                'width': width, 'height': height
            }
        except (CaptureError, OSError, KeyError, ValueError, TypeError):
            failures += 1
    if failures:
        document.setdefault('warnings', []).append(
            'Browser image sampling was unavailable for ' + str(failures) + ' image(s); original assets were retained.')


def _image_border_candidates(node, viewport, x=0, y=0):
    x += node.get('x', 0)
    y += node.get('y', 0)
    children = node.get('children', [])
    width, height = node.get('width', 0), node.get('height', 0)
    if (node.get('borderUniformColor') and node.get('imagePaddingClip') and node.get('clip') and
            node.get('strokeWidth') == 1 and len(children) == 1 and children[0].get('_imageRender') and
            0 < x + width and x < viewport['width'] and 0 < y + height and y < viewport['height'] and
            abs(x - round(x)) > .01 and abs(y - round(y)) < .001 and abs(width - round(width)) < .001):
        yield node, x, round(y)
    for child in children:
        yield from _image_border_candidates(child, viewport, x, y)


def _verified_border_edges(card, x, y, width, height, rgb):
    def rgba(value):
        if not isinstance(value, str) or not value.startswith('rgba('):
            return None
        parts = value[5:-1].split(',')
        if len(parts) == 4:
            return [int(v) for v in parts[:3]] + [math.floor(float(parts[3]) * 255 + .5)]
    bg, border = rgba(card.get('background')), rgba(card.get('stroke'))
    radii = card.get('radii', [])
    if (not bg or not border or not 0 < bg[3] < 255 or not 0 < border[3] < 255 or
            border[:3] != [0, 0, 0] or len(radii) != 4):
        return []

    def mul255(a, b):
        return (a * b + 127) // 255
    alpha = border[3] + mul255(bg[3], 255 - border[3])
    premul = [mul255(mul255(v, bg[3]), 255 - border[3]) for v in bg[:3]]
    phase = x - math.floor(x)
    sides = [('left', math.floor(x), -1, 1 - phase, radii[0], radii[3]),
             ('right', math.floor(x + card['width']), 1, phase, radii[1], radii[2])]
    result = []
    for side, col, step, coverage, top_radius, bottom_radius in sides:
        if min(col, col + step) < 0 or max(col, col + step) >= width:
            continue
        start = max(0, y + max(0, math.floor(top_radius) - 1))
        stop = min(height, math.ceil(y + card['height'] - max(0, bottom_radius - 1)))
        if stop - start < 8:
            continue
        # Capture coordinates are stored to .01 CSS px. Check nearby 8-bit coverages
        # against every pixel of the straight run and its external white neighbor.
        best = None
        center = math.floor(coverage * 255 + .5)
        for delta in (0, -1, 1, -2, 2):
            q = center + delta
            if not 0 < q < 255:
                continue
            target = bytes(255 - mul255(alpha, q) + mul255(v, q) for v in premul)
            if target == b'\xff\xff\xff':
                continue
            begin = start
            for row in range(start, stop + 1):
                at = (row * width + col) * 3
                beside = at + step * 3
                if row < stop and rgb[at:at+3] == target and rgb[beside:beside+3] == b'\xff\xff\xff':
                    continue
                if row - begin >= 8 and (not best or row - begin > best['bottom'] - best['top']):
                    best = {'side': side, 'top': begin-y, 'bottom': row-y, 'coverage': q}
                begin = row + 1
        if best:
            result.append(best)
    return result


def add_image_border_proof(websocket, document):
    viewport = document['viewport']
    candidates = list(_image_border_candidates(document['root'], viewport))
    if not candidates:
        return
    screenshot = websocket.call('Page.captureScreenshot', {'format': 'png', 'fromSurface': True})
    width, height, rgb = _png_rgb(screenshot['data'])
    if (width, height) != (viewport['width'], viewport['height']):
        return
    for card, x, y in candidates:
        edges = _verified_border_edges(card, x, y, width, height, rgb)
        if edges:
            card['verifiedBorderEdges'] = edges


def render_url(url, width, height, capture_script, chrome_path=DEFAULT_CHROME, profile_path=None, local_bundle=None):
    chrome_path = Path(chrome_path)
    if not chrome_path.is_file():
        raise CaptureError('未找到 Google Chrome。请安装 Chrome 后重新运行安装工具。')
    source = Path(capture_script).read_text(encoding='utf-8')
    temporary = tempfile.TemporaryDirectory(prefix='web-to-figma-render-') if profile_path is None else nullcontext(None)
    with temporary as directory:
        profile = Path(directory) / 'profile' if directory else Path(profile_path)
        profile.mkdir(parents=True, exist_ok=True)
        # Chrome leaves this marker behind after some exits. Never trust a previous debugging port.
        (profile / 'DevToolsActivePort').unlink(missing_ok=True)
        command = [str(chrome_path), '--headless=new', '--no-first-run', '--no-default-browser-check',
                   '--disable-extensions', '--disable-sync', '--disable-background-networking',
                   '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
                   '--user-data-dir=' + str(profile), '--window-size=' + str(width) + ',' + str(height),
                   'about:blank']
        options = {'creationflags': subprocess.CREATE_NO_WINDOW} if sys.platform == 'win32' else {}
        process = subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **options)
        websocket = None
        try:
            port = _debug_port(profile, process)
            target = next((item for item in _chrome_json(port) if item.get('type') == 'page'), None)
            if not target:
                raise CaptureError('Chrome did not create a page')
            websocket = CDPWebSocket(target['webSocketDebuggerUrl'])
            websocket.call('Page.enable')
            websocket.call('Network.enable')
            if local_bundle:
                websocket.local_bundle = local_bundle
                websocket.call('Fetch.enable', {'patterns': [{'urlPattern': 'http://*'}, {'urlPattern': 'https://*'}]})
            websocket.call('Emulation.setDeviceMetricsOverride', {
                'width': width, 'height': height, 'deviceScaleFactor': 1, 'mobile': False
            })
            websocket.events.clear()
            navigation = websocket.call('Page.navigate', {'url': url})
            if navigation.get('errorText'):
                raise CaptureError('网页无法打开：' + navigation['errorText'])
            websocket.wait_event('Page.loadEventFired')
            websocket.wait_network_idle()
            # Let SPA layout changes settle after its initial network activity.
            websocket.call('Runtime.evaluate', {'expression': '''new Promise(resolve => {
              let last = Date.now();
              const observer = new MutationObserver(() => { last = Date.now(); });
              observer.observe(document.documentElement, {subtree:true, childList:true, attributes:true, characterData:true});
              const start = Date.now();
              const timer = setInterval(() => {
                if (Date.now() - last >= 650 || Date.now() - start >= 4000) {
                  clearInterval(timer); observer.disconnect(); resolve(true);
                }
              }, 100);
            })''', 'awaitPromise': True})
            websocket.call('Runtime.evaluate', {'expression': 'document.fonts.ready', 'awaitPromise': True})
            world = websocket.call('Page.createIsolatedWorld', {
                'frameId': navigation['frameId'], 'worldName': 'web-to-figma-capture'
            })
            try:
                reference = websocket.call('Page.captureScreenshot', {'format': 'png', 'fromSurface': True}).get('data')
            except (CaptureError, OSError):
                reference = None
            result = websocket.call('Runtime.evaluate', {
                'expression': 'window.__WEB_TO_FIGMA_RETURN_CAPTURE__ = true;\n' + source,
                'contextId': world['executionContextId'], 'awaitPromise': True, 'returnByValue': True
            })
            if 'exceptionDetails' in result:
                raise CaptureError('Page capture failed: ' + result['exceptionDetails'].get('text', 'JavaScript error'))
            value = result.get('result', {}).get('value')
            if not isinstance(value, dict) or value.get('format') != 'web-to-figma' or value.get('version') != 1:
                raise CaptureError('Page capture returned an invalid document')
            if reference:
                value['viewportReference'] = 'data:image/png;base64,' + reference
            font_specs = []
            try:
                font_specs = add_rendered_font_evidence(websocket, world['executionContextId'], value)
            except Exception:
                # Font evidence is optional; never discard a complete page capture for a CDP font error.
                value.setdefault('warnings', []).append('Rendered font detection was unavailable; CSS font stacks were retained.')
            try:
                add_text_ink_samples(websocket, world['executionContextId'], value, font_specs)
            except Exception:
                # A missing ink sample never changes the native editable text layer.
                pass
            try:
                add_background_samples(websocket, world['executionContextId'], value)
            except Exception:
                # The original CSS fill remains editable if page-color proof is unavailable.
                pass
            try:
                add_image_border_proof(websocket, value)
            except (CaptureError, OSError, ValueError, KeyError, TypeError):
                pass
            try:
                add_image_display_assets(websocket, world['executionContextId'], value)
            except Exception:
                # A captured original image remains editable when isolated rasterization is unavailable.
                value.setdefault('warnings', []).append('Browser image sampling was unavailable; original assets were retained.')
            return value
        except (OSError, socket.timeout, json.JSONDecodeError) as error:
            raise CaptureError('Chrome capture failed: ' + str(error)) from error
        finally:
            if websocket:
                websocket.close()
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


LOCAL_TYPES = {'.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
               '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
               '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2',
               '.ttf': 'font/ttf', '.otf': 'font/otf'}
MAX_LOCAL_BYTES = 24 * 1024 * 1024


def local_path(value):
    if not isinstance(value, str) or not value or len(value) > 1024 or any(
            ord(c) < 32 or c == chr(92) for c in value) or any(
            not part or part.startswith('.') for part in value.split('/')):
        raise ValueError('Invalid relative asset path')
    return value


def validate_local(data):
    if not isinstance(data, dict) or set(data) != {'entry', 'html', 'assets', 'width', 'height'}:
        raise ValueError('Expected an HTML entry, its selected assets and a viewport')
    entry = local_path(data['entry'])
    source, assets = data['html'], data['assets']
    if not entry.lower().endswith(('.html', '.htm')) or not isinstance(source, str) or not source.strip():
        raise ValueError('请选择 HTML 文件或粘贴 HTML 源码。')
    if not isinstance(assets, dict):
        raise ValueError('Invalid asset collection')
    width, height = validate_size(data['width'], data['height'])
    files = {entry: ('text/html; charset=utf-8', source.encode('utf-8'))}
    for name, value in assets.items():
        local_path(name)
        mime = LOCAL_TYPES.get(Path(name).suffix.lower())
        if not mime or not isinstance(value, str):
            raise ValueError('Unsupported local asset')
        files[name] = (mime, base64.b64decode(value, validate=True))
    return entry, files, width, height


class LocalBundle:
    origin = 'https://webpage-to-figma.invalid/'
    policy = ("sandbox allow-same-origin allow-scripts; default-src 'none'; script-src 'none'; "
              "style-src 'self' 'unsafe-inline' data:; img-src 'self' data:; font-src 'self' data:; "
              "connect-src 'self' data:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'")

    def __init__(self, entry, files):
        self.entry = entry
        self.url = self.origin + quote(entry)
        self.files = files
        self.missing = set()
        self.opened = False

    def response(self, paused):
        request = paused['request']
        result = {'requestId': paused['requestId'], 'responseCode': 404}
        url = request['url']
        if paused['resourceType'] == 'Document':
            if self.opened or url != self.url:
                result['responseCode'] = 204
                return result
            self.opened = True
        if not url.startswith(self.origin) or request['method'] != 'GET':
            return result
        name = unquote(urlsplit(url).path[1:])
        resource = self.files.get(name)
        if resource is None:
            if name != 'favicon.ico':
                self.missing.add(name)
            return result
        mime, body = resource
        result.update(responseCode=200, body=base64.b64encode(body).decode('ascii'), responseHeaders=[
            {'name': 'Content-Type', 'value': mime}, {'name': 'Content-Security-Policy', 'value': self.policy},
            {'name': 'X-Content-Type-Options', 'value': 'nosniff'}, {'name': 'Cache-Control', 'value': 'no-store'}])
        return result


def validate_size(width, height):
    if type(width) is not int or type(height) is not int or not (320 <= width <= 3840 and 240 <= height <= 2160):
        raise ValueError('Viewport must be integer width 320–3840 and height 240–2160')
    return width, height


def validate_request(data):
    if not isinstance(data, dict) or set(data) != {'url', 'width', 'height'}:
        raise ValueError('Expected {url,width,height}')
    url, width, height = data['url'], data['width'], data['height']
    if not isinstance(url, str) or len(url) > 2048:
        raise ValueError('URL must be a short string')
    parsed = urlsplit(url)
    if parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError('Only HTTP(S) URLs without embedded credentials are accepted')
    return url, *validate_size(width, height)


class RendererServer(ThreadingHTTPServer):
    def __init__(self, address, token, capture_script, chrome_path, profile_path=None):
        super().__init__(address, RendererHandler)
        self.token = token
        self.capture_script = capture_script
        self.chrome_path = chrome_path
        self.profile_path = profile_path
        self.capture_lock = threading.BoundedSemaphore(1)


class RendererHandler(BaseHTTPRequestHandler):
    server_version = 'WebToFigmaRenderer/1'

    def log_message(self, format, *args):
        pass

    def _origin_allowed(self):
        origin = self.headers.get('Origin')
        return origin is None or origin in ALLOWED_ORIGINS

    def _host_allowed(self):
        return self.headers.get('Host') in {
            '127.0.0.1:' + str(self.server.server_port),
            'localhost:' + str(self.server.server_port),
        }

    def _json(self, status, value):
        body = json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Vary', 'Origin')
        origin = self.headers.get('Origin')
        if origin in ALLOWED_ORIGINS:
            self.send_header('Access-Control-Allow-Origin', origin)
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        if not self._host_allowed() or not self._origin_allowed() or self.path not in ('/capture', '/capture-html', '/open-browser'):
            return self._json(403, {'error': 'Origin or host is not allowed'})
        if self.headers.get('Access-Control-Request-Method') != 'POST':
            return self._json(400, {'error': 'Only POST is allowed'})
        self.send_response(204)
        self.send_header('Access-Control-Allow-Origin', self.headers.get('Origin', 'null'))
        self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-Web-To-Figma-Token')
        self.send_header('Access-Control-Max-Age', '600')
        self.send_header('Vary', 'Origin')
        self.end_headers()

    def do_GET(self):
        if not self._host_allowed() or not self._origin_allowed():
            return self._json(403, {'error': 'Origin or host is not allowed'})
        if urlsplit(self.path).path == '/browser-capture':
            body = ("""<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>网页采集 · Webpage to Figma</title>
<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:14vh auto;padding:0 28px;max-width:560px;font:16px/1.65 system-ui,sans-serif;color:#18251f}button{font:inherit;background:#206548;color:white;border:0;border-radius:8px;padding:9px 18px}button:disabled{opacity:.5}code{overflow-wrap:anywhere}</style>
<h1>在 Chrome 中采集网页</h1><button disabled id="open-capture-popup">进入网页并打开采集弹窗</button><p id="launcher-hint" role="status"></p><p id="install-help">首次使用时，打开安装器生成的 START-HERE.html，按提示加载 Chrome 扩展。完成后回到本页并刷新。</p></html>""").encode()
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Cache-Control','no-store')
            self.send_header('Content-Length',str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path != '/health':
            return self._json(404, {'error': 'Not found'})
        supplied = self.headers.get('X-Web-To-Figma-Token')
        if supplied is not None and not hmac.compare_digest(supplied, self.server.token):
            return self._json(403, {'error': 'Renderer pairing does not match'})
        return self._json(200, {'status': 'ok'})

    def _reject_post(self, status, value):
        self._json(status, value)
        # Consume small in-flight bodies so Winsock delivers the response before close.
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if 0 < length <= MAX_REQUEST_BYTES:
                self.connection.settimeout(1)
                self.rfile.read(length)
        except (ValueError, OSError):
            pass

    def do_POST(self):
        if not self._host_allowed() or not self._origin_allowed():
            return self._reject_post(403, {'error': 'Origin or host is not allowed'})
        if self.path not in ('/capture', '/capture-html', '/open-browser', '/shutdown'):
            return self._reject_post(404, {'error': 'Not found'})
        supplied = self.headers.get('X-Web-To-Figma-Token', '')
        if not hmac.compare_digest(supplied, self.server.token):
            return self._reject_post(403, {'error': '本机渲染器配对令牌无效，请重新运行安装工具。'})
        if self.headers.get_content_type() != 'application/json':
            return self._reject_post(415, {'error': '请求必须使用 application/json。'})
        try:
            length = int(self.headers.get('Content-Length', ''))
            limit = MAX_LOCAL_BYTES if self.path == '/capture-html' else MAX_REQUEST_BYTES
            if length < 1 or length > limit:
                raise ValueError('Request body is too large or empty')
            data = json.loads(self.rfile.read(length))
            if self.path == '/shutdown':
                if self.headers.get('Origin') is not None or data != {}:
                    return self._json(403, {'error': 'Only the local installer can stop the renderer'})
                if not self.server.capture_lock.acquire(blocking=False):
                    return self._json(409, {'error': 'A capture is still running. Finish it before installing the update.'})
                self._json(200, {'stopping': True})
                threading.Thread(target=self.server.shutdown, daemon=True).start()
                return
            if self.path == '/open-browser':
                if not isinstance(data, dict) or set(data) != {'url'}:
                    raise ValueError('Expected a webpage URL')
                target = data['url']
                if target:
                    validate_request({'url': target, 'width': 1440, 'height': 900})
                elif target != '':
                    raise ValueError('Expected a webpage URL')
                landing = 'http://localhost:' + str(self.server.server_port) + '/browser-capture'
                if target:
                    landing += '?' + urlencode({'url': target})
                try:
                    open_chrome(self.server.chrome_path, landing)
                except (OSError, subprocess.SubprocessError):
                    return self._json(503, {'error': '未能打开 Google Chrome，请点击 Chrome 工具栏中的 Webpage to Figma 图标。'})
                return self._json(200, {'opened': True})
            if self.path == '/capture-html':
                entry, files, width, height = validate_local(data)
            else:
                url, width, height = validate_request(data)
        except (ValueError, json.JSONDecodeError) as error:
            return self._json(400, {'error': str(error)})
        if not self.server.capture_lock.acquire(blocking=False):
            return self._json(429, {'error': '已有网页正在采集，请稍后重试。'})
        try:
            if self.path == '/capture-html':
                bundle = LocalBundle(entry, files)
                document = render_url(bundle.url, width, height, self.server.capture_script,
                                      self.server.chrome_path, local_bundle=bundle)
                if document.get('title') == urlsplit(bundle.url).hostname:
                    document['title'] = entry
                document.setdefault('warnings', []).extend('缺少本地资源：' + name for name in sorted(bundle.missing))
            else:
                document = render_url(url, width, height, self.server.capture_script, self.server.chrome_path, self.server.profile_path)
            return self._json(200, document)
        except CaptureError as error:
            return self._json(502, {'error': str(error)})
        finally:
            self.server.capture_lock.release()


def main(argv=None):
    parser = argparse.ArgumentParser(description='Local Webpage to Figma renderer')
    parser.add_argument('--config', type=Path, default=Path(__file__).with_name('config.json'))
    parser.add_argument('--capture-script', type=Path, default=Path(__file__).with_name('capture.js'))
    parser.add_argument('--chrome', type=Path, default=DEFAULT_CHROME)
    parser.add_argument('--profile', type=Path, default=Path(__file__).with_name('profile'))
    parser.add_argument('--port', type=int, default=47831)
    args = parser.parse_args(argv)
    config = json.loads(args.config.read_text(encoding='utf-8'))
    token = config.get('token', '')
    if not isinstance(token, str) or len(token) != 64 or any(character not in '0123456789abcdef' for character in token):
        raise SystemExit('Invalid renderer token config')
    server = RendererServer(('127.0.0.1', args.port), token, args.capture_script, args.chrome, args.profile)
    print('Webpage to Figma renderer listening on 127.0.0.1:' + str(server.server_port), flush=True)
    try:
        server.serve_forever()
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
