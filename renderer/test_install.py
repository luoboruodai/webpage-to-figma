"""Installer regressions with isolated data and no desktop service changes."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from renderer.install import install, MARKER


class InstallerTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='webfig-install-test-')
        self.addCleanup(self.temporary.cleanup)
        self.support = Path(self.temporary.name) / 'support with spaces'
        self.source = Path(__file__).resolve().parent.parent

    def run_install(self, **options):
        return install(self.source, self.support, start=False, open_guide=False, **options)

    def test_dry_run_does_not_create_support(self):
        paths = self.run_install(dry_run=True)
        self.assertFalse(self.support.exists())
        self.assertEqual(paths['manifest'], self.support.resolve() / 'plugin/manifest.json')

    def test_install_and_upgrade_preserve_pairing_and_login_profile(self):
        paths = self.run_install()
        token = json.loads(paths['config'].read_text())['token']
        self.assertEqual(len(token), 64)
        installed_ui = (self.support / 'plugin/ui.html').read_text(encoding='utf-8')
        self.assertIn(token, installed_ui)
        self.assertNotIn(MARKER, installed_ui)
        self.assertIn(MARKER, (self.source / 'ui.html').read_text(encoding='utf-8'))
        profile = self.support / 'renderer/profile/Default'
        profile.mkdir(parents=True)
        (profile / 'test-cookie').write_text('saved login')
        self.run_install()
        self.assertEqual(json.loads(paths['config'].read_text())['token'], token)
        self.assertEqual((profile / 'test-cookie').read_text(), 'saved login')
        self.assertEqual((self.support / 'browser-extension/manifest.json').read_bytes(),
                         (self.source / 'browser-extension/manifest.json').read_bytes())
        self.assertIn(str(paths['manifest']), paths['guide'].read_text(encoding='utf-8'))

    def test_invalid_existing_config_stops_before_replacing_plugin(self):
        paths = self.run_install()
        ui = (self.support / 'plugin/ui.html').read_bytes()
        paths['config'].write_text('{"token":"invalid"}')
        with self.assertRaisesRegex(ValueError, 'invalid token'):
            self.run_install()
        self.assertEqual((self.support / 'plugin/ui.html').read_bytes(), ui)
        self.assertEqual(paths['config'].read_text(), '{"token":"invalid"}')

    def test_failed_guide_write_restores_previous_payload(self):
        self.run_install()
        plugin = self.support / 'plugin/code.js'
        plugin.write_text('previous plugin')
        with patch('renderer.install.write_guide', side_effect=OSError('disk write failed')):
            with self.assertRaises(OSError):
                self.run_install()
        self.assertEqual(plugin.read_text(), 'previous plugin')

    def test_failed_first_install_removes_incomplete_pairing_and_payload(self):
        with patch('renderer.install.write_guide', side_effect=OSError('unwritable guide')):
            with self.assertRaises(OSError):
                self.run_install()
        for name in ('plugin', 'browser-extension', 'renderer/config.json', 'renderer/server.py', 'START-HERE.html'):
            self.assertFalse((self.support / name).exists(), name)

    def test_incomplete_source_is_rejected_before_creating_destination(self):
        absent = Path(self.temporary.name) / 'empty'
        absent.mkdir()
        with self.assertRaisesRegex(ValueError, 'Incomplete package'):
            install(absent, self.support, start=False, open_guide=False)
        self.assertFalse(self.support.exists())


class ServiceLifecycleTests(unittest.TestCase):
    def test_shutdown_requires_pairing_and_local_origin(self):
        import http.client
        import threading
        from renderer.server import RendererServer, DEFAULT_CHROME
        token = 'a' * 64
        server = RendererServer(('127.0.0.1', 0), token, Path('unused.js'), DEFAULT_CHROME)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            for supplied, origin in [('b' * 64, None), (token, 'null'), (token, None)]:
                connection = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=3)
                headers = {'Content-Type': 'application/json', 'X-Web-To-Figma-Token': supplied}
                if origin is not None:
                    headers['Origin'] = origin
                connection.request('POST', '/shutdown', '{}', headers)
                response = connection.getresponse()
                response.read()
                self.assertEqual(response.status, 200 if supplied == token and origin is None else 403)
                connection.close()
            thread.join(timeout=3)
            self.assertFalse(thread.is_alive())
        finally:
            if thread.is_alive():
                server.shutdown()
            server.server_close()


if __name__ == '__main__':
    unittest.main()
