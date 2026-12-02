"""Assemble a platform ZIP from built plugin templates and a native PyInstaller executable."""
import argparse
from importlib import metadata
import json
from pathlib import Path
import stat
import sys
import sysconfig
import zipfile

ROOT = Path(__file__).resolve().parents[1]
EXTENSION = ('manifest.json', 'background.js', 'bridge.js', 'panel.html', 'panel.css',
             'panel.js', 'icon-16.png', 'icon-32.png', 'capture-runtime.html',
             'capture-runtime.js', 'archive.js', 'capture.js', 'fflate-LICENSE', 'open-htmltofigma-LICENSE')
TARGETS = ('macOS-arm64', 'macOS-x64', 'Windows-x64')


def license_files():
    python_dirs = (Path(sysconfig.get_path('stdlib')), Path(sys.base_prefix))
    python_license = next((p / 'LICENSE.txt' for p in python_dirs if (p / 'LICENSE.txt').is_file()), None)
    if python_license is None:
        raise RuntimeError('CPython distribution license is missing')
    dist = metadata.distribution('pyinstaller')
    loader_license = next(dist.locate_file(p) for p in dist.files if p.name == 'COPYING.txt')
    return {'notices/Python-LICENSE.txt': python_license,
            'notices/PyInstaller-COPYING.txt': loader_license,
            'notices/Open-HTML-to-Figma-LICENSE.txt': ROOT / 'src/vendor/open-htmltofigma-LICENSE',
            'notices/fflate-LICENSE.txt': ROOT / 'src/vendor/fflate-LICENSE',
            'notices/CPython-bundled-notices.rst': ROOT / 'docs/notices/CPython-bundled-notices.rst'}


def package(target, runtime, output):
    windows = target.startswith('Windows')
    wrapper = 'Install-Windows.cmd' if windows else 'Install-macOS.command'
    executable = 'runtime/webfig-setup' + ('.exe' if windows else '')
    files = {name: ROOT / name for name in (wrapper, 'manifest.json', 'ui.html', 'code.js',
             'src/capture.js', 'renderer/setup.py', 'renderer/install.py', 'renderer/server.py',
             'renderer/install.command', 'renderer/login.command', 'THIRD-PARTY.md',
             'examples/field-notes.webfig.zip', 'examples/field-notes/index.html', 'examples/field-notes/theme.css')}
    files.update({'browser-extension/' + f: ROOT / 'browser-extension' / f for f in EXTENSION})
    files.update({'INSTALL.md': ROOT / 'docs/INSTALL.md', 'INSTALL.zh-CN.md': ROOT / 'docs/INSTALL.zh-CN.md',
                  executable: runtime})
    files.update(license_files())
    version = json.loads(files['browser-extension/manifest.json'].read_text(encoding='utf-8'))['version']
    if '__WEB_TO_FIGMA_RENDERER_TOKEN__' not in files['ui.html'].read_text(encoding='utf-8'):
        raise ValueError('Only an unpaired Figma template may ship')
    output.mkdir(parents=True, exist_ok=True)
    final = output / f'Webpage-to-Figma-{version}-{target}.zip'
    temporary = final.with_suffix('.zip.tmp')
    prefix = 'Webpage-to-Figma/'
    with zipfile.ZipFile(temporary, 'w') as archive:
        for member, path in sorted(files.items()):
            info = zipfile.ZipInfo(prefix + member)
            info.create_system = 3
            mode = 0o755 if member.endswith(('.command', '.cmd')) or member == executable else 0o644
            info.external_attr = (stat.S_IFREG | mode) << 16
            data = path.read_bytes()
            if member.endswith('.cmd'):
                data = data.replace(b'\r\n', b'\n').replace(b'\n', b'\r\n')
            archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED)
    with zipfile.ZipFile(temporary) as archive:
        if archive.testzip() or set(archive.namelist()) != {prefix + f for f in files}:
            raise ValueError('ZIP contents failed verification')
        for lang in ('INSTALL.md', 'INSTALL.zh-CN.md'):
            guide = archive.read(prefix + lang).decode('utf-8')
            if version not in guide or wrapper not in guide:
                raise ValueError('Packaged instructions do not match the installer')
    temporary.replace(final)
    print(final)
    return final


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('target', choices=TARGETS)
    parser.add_argument('runtime', type=Path)
    parser.add_argument('--out', type=Path, default=ROOT / 'release-assets')
    args = parser.parse_args()
    package(args.target, args.runtime, args.out)
