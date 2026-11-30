#!/usr/bin/env python3
"""Native setup entry point. Package with PyInstaller --onefile --name webfig-setup."""
import argparse
from pathlib import Path
import sys

import install
import server


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(encoding='utf-8')
    arguments = sys.argv[1:]
    command = arguments.pop(0) if arguments and not arguments[0].startswith('-') else 'install'
    if command == 'serve':
        server.main(arguments)
        return 0
    if command == 'install':
        return install.main(arguments)
    if command == 'login':
        parser = argparse.ArgumentParser(description='Open a dedicated Chrome login profile')
        parser.add_argument('url', nargs='?', default='about:blank')
        parser.add_argument('--support', type=Path, default=install.default_support())
        args = parser.parse_args(arguments)
        if args.url != 'about:blank':
            server.validate_request({'url': args.url, 'width': 1440, 'height': 900})
        server.open_chrome(server.find_chrome(), args.url, args.support / 'renderer/profile')
        print('Close the dedicated Chrome window before importing a URL in Figma.')
        return 0
    raise SystemExit('Unknown command. Choose install, serve, or login.')


if __name__ == '__main__':
    raise SystemExit(main())
