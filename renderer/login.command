#!/bin/bash
set -euo pipefail
script_dir="$(cd -- "$(dirname -- "$0")" && pwd)"
if [ -x "$script_dir/../runtime/webfig-setup" ]; then
  exec "$script_dir/../runtime/webfig-setup" login "$@"
fi
exec /usr/bin/env python3 "$script_dir/setup.py" login "$@"
