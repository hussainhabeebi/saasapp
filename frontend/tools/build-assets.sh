#!/bin/sh
# Run at image build (Dockerfile) on the copied site: makes pages load faster without changing them.
#  1. Content-hash stamping: every local <script src="x.js?v=…"> / <link href="x.css?v=…"> in the
#     HTML pages becomes x.js?v=<first 10 hex of its md5>, so nginx.conf can let browsers keep
#     ?v= files for a year (Cache-Control: immutable) — any edit to a file changes its hash, so
#     nobody is ever stuck on old code, and nobody has to remember to bump ?v= by hand.
#  2. Pre-compression: page/script/style files over 1 KB get a .gz twin at gzip -9, which nginx
#     serves as-is (gzip_static) — the 1.9 MB dashboard.html goes out at about 510 KB.
# POSIX sh + busybox tools only (nginx:alpine). Usage: build-assets.sh <site-root>
set -eu
ROOT="${1:-/usr/share/nginx/html}"
cd "$ROOT"
stamped=0
for f in $(find . -type f \( -name '*.js' -o -name '*.css' \) ! -path './node_modules/*' ! -path './tests/*' | sed 's|^\./||'); do
  h=$(md5sum "$f" | cut -c1-10)
  # File names here are [A-Za-z0-9._/-] only: escaping the dots is enough for the regex below.
  case "$f" in *[!A-Za-z0-9._/-]*) continue;; esac
  esc=$(printf '%s' "$f" | sed 's/\./\\./g')
  for page in *.html chat-page/*.html; do
    [ -f "$page" ] || continue
    if grep -q "=\"$f" "$page" 2>/dev/null || grep -q "=\"\./$f" "$page" 2>/dev/null; then
      sed -i -E "s#(src|href)=\"(\./)?$esc(\?v=[^\"]*)?\"#\1=\"\2$f?v=$h\"#g" "$page"
      stamped=$((stamped+1))
    fi
  done
done
echo "build-assets: stamped $stamped reference(s)"
n=0
for f in $(find . -type f \( -name '*.html' -o -name '*.js' -o -name '*.css' -o -name '*.json' -o -name '*.svg' \) ! -path './node_modules/*' ! -path './tests/*' -size +1k); do
  gzip -9 -c "$f" > "$f.gz"
  n=$((n+1))
done
echo "build-assets: pre-compressed $n file(s)"
