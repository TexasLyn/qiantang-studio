#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
if ! command -v node >/dev/null || ! node -e "require('node:sqlite')" 2>/dev/null; then
  echo '请使用支持 node:sqlite 的 Node.js 22.14+ 或 24。'
  exit 1
fi
if [[ ! -f node_modules/pdfjs-dist/build/pdf.min.mjs || ! -f node_modules/fflate/esm/browser.js || ! -f node_modules/qrcode-generator/dist/qrcode.mjs ]]; then
  echo "请在 $PWD 按说明执行 npm ci --omit=optional --ignore-scripts"
  exit 1
fi
export PORT="${PORT:-8260}"
url="http://127.0.0.1:$PORT"
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null; then
  pid=$(lsof -nP -tiTCP:"$PORT" -sTCP:LISTEN | head -1)
  if ! lsof -a -p "$pid" -d cwd -Fn | grep -Fxq "n$PWD" || ! curl -fsS "$url/login" | grep -q '管理员登录 · 钱塘化韵'; then
    echo "端口 $PORT 已被其他服务使用。请指定空闲 PORT 再试。"
    exit 1
  fi
  open "$url/admin"
  exit 0
fi
(
  for n in {1..50}; do
    if curl -fsS "$url/login" 2>/dev/null | grep -q '管理员登录 · 钱塘化韵'; then
      open "$url/admin"
      break
    fi
    sleep 0.2
  done
) &
exec node server.js
