#!/bin/bash
set -euo pipefail
package_dir="$(cd -- "$(dirname -- "$0")" && pwd)"
runner="$package_dir/runtime/webfig-setup"
status=0
if [ -f "$runner" ]; then
  chmod u+x "$runner"
  "$runner" install --source "$package_dir" "$@" || status=$?
elif command -v python3 >/dev/null 2>&1; then
  python3 "$package_dir/renderer/setup.py" install --source "$package_dir" "$@" || status=$?
else
  printf '%s\n' 'Download the macOS installation ZIP from Releases. / 请从 Releases 下载 macOS 安装包。'
  status=1
fi
if [ "$status" -ne 0 ]; then
  printf '%s\n' 'Setup failed. Read the message above. / 安装失败，请查看上方提示。'
  read -r -p 'Press Enter to close / 按回车关闭 ' _ || true
fi
exit "$status"
