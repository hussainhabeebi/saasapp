#!/bin/sh
# STAGING site build (Dockerfile.staging only — the production Dockerfile never runs this).
# On the copied site, before tools/build-assets.sh:
#   • the production Worker address → the staging Worker
#   • https://app.leadvyne.com → the staging site's own address (logins return there)
#   • the production Authentik login app → the staging one
#   • every page: noindex, and a small "STAGING" badge so nobody mistakes it for the live app
# Fails the build if a production Worker address is left anywhere.
# POSIX sh + busybox tools (nginx:alpine). Usage: staging-build.sh <site-root>
set -eu
ROOT="${1:-/usr/share/nginx/html}"
PROD_WORKER="https://leadvyne-api-proxy.leadvyne.workers.dev"
PROD_APP="https://app.leadvyne.com"
PROD_AUTH_CLIENT="G6pEIZKDGdtLCZ57WYHrOfNMRpJPzfnItmtPTLWw"
: "${STAGING_WORKER_URL:?build arg STAGING_WORKER_URL is required}"
: "${STAGING_APP_ORIGIN:?build arg STAGING_APP_ORIGIN is required}"
: "${STAGING_AUTHENTIK_CLIENT_ID:?build arg STAGING_AUTHENTIK_CLIENT_ID is required}"
STAGING_WORKER_URL="${STAGING_WORKER_URL%/}"
STAGING_APP_ORIGIN="${STAGING_APP_ORIGIN%/}"
case "$STAGING_WORKER_URL" in "$PROD_WORKER"|*leadvyne-api-proxy.leadvyne.workers.dev*) echo "staging-build: STAGING_WORKER_URL is the production Worker" >&2; exit 1;; esac
case "$STAGING_APP_ORIGIN" in "$PROD_APP"|*app.leadvyne.com*) echo "staging-build: STAGING_APP_ORIGIN is the production site" >&2; exit 1;; esac
[ "$STAGING_AUTHENTIK_CLIENT_ID" != "$PROD_AUTH_CLIENT" ] || { echo "staging-build: STAGING_AUTHENTIK_CLIENT_ID is the production login app" >&2; exit 1; }
case "$STAGING_WORKER_URL$STAGING_APP_ORIGIN" in *'#'*|*'&'*|*'\'*) echo "staging-build: bad character in a URL" >&2; exit 1;; esac
case "$STAGING_AUTHENTIK_CLIENT_ID" in *[!A-Za-z0-9._-]*) echo "staging-build: bad STAGING_AUTHENTIK_CLIENT_ID" >&2; exit 1;; esac

cd "$ROOT"
files=$(find . -type f \( -name '*.html' -o -name '*.js' -o -name '*.json' -o -name '*.webmanifest' \) ! -path './node_modules/*' ! -path './tests/*' ! -path './tools/*')
n=0
for f in $files; do
  if grep -q -e "$PROD_WORKER" -e "$PROD_APP" -e "$PROD_AUTH_CLIENT" "$f"; then
    sed -i -e "s#$PROD_WORKER#$STAGING_WORKER_URL#g" -e "s#$PROD_APP#$STAGING_APP_ORIGIN#g" -e "s#$PROD_AUTH_CLIENT#$STAGING_AUTHENTIK_CLIENT_ID#g" "$f"
    n=$((n+1))
  fi
done
echo "staging-build: pointed $n file(s) at staging"

# Badge + noindex, once per page (first </head>, last </body> — pages hold these strings in scripts too).
BADGE='<div id="lvStagingBadge" style="position:fixed;left:8px;bottom:8px;z-index:2147483647;background:#B91C1C;color:#fff;font:700 11px/1 system-ui,sans-serif;letter-spacing:.08em;padding:5px 8px;border-radius:6px;opacity:.9;pointer-events:none">STAGING</div><script>try{if(window.top!==window)document.getElementById("lvStagingBadge").remove();document.title="[STAGING] "+document.title}catch(e){}</script>'
p=0
for page in *.html chat-page/*.html; do
  [ -f "$page" ] || continue
  awk -v badge="$BADGE" '
    { lines[NR]=$0 }
    END{
      head=0; body=0
      for(i=1;i<=NR;i++){ if(!head && index(lines[i],"</head>")) head=i; if(index(lines[i],"</body>")) body=i }
      for(i=1;i<=NR;i++){
        l=lines[i]
        if(i==head){ k=index(l,"</head>"); l=substr(l,1,k-1) "<meta name=\"robots\" content=\"noindex,nofollow\">" substr(l,k) }
        if(i==body){ k=0; s=l; while((j=index(s,"</body>"))>0){ k+=j; s=substr(s,j+1) } l=substr(l,1,k-1) badge substr(l,k) }
        print l
      }
    }' "$page" > "$page.tmp" && mv "$page.tmp" "$page"
  p=$((p+1))
done
echo "staging-build: badge + noindex on $p page(s)"

if grep -rl "$PROD_WORKER" $files 2>/dev/null; then echo "staging-build: production Worker address left in the files above" >&2; exit 1; fi
echo "staging-build: done"
