#!/bin/sh
# Before a STAGING deploy (.github/workflows/deploy-staging.yml): make sure every staging-only
# Cloudflare resource exists, then write wrangler.staging.deploy.toml — wrangler.staging.toml with
# its __…__ placeholders filled in. Production resources are never created, changed or read here:
# every name below ends in -staging.
#
# Needs: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, STAGING_APP_ORIGIN (https://staging.example.com),
#        STAGING_WORKER_URL (https://leadvyne-api-proxy-staging.<subdomain>.workers.dev).
# Usage (from cloudflare-worker/): sh tools/staging-resources.sh
set -eu
SRC="wrangler.staging.toml"
OUT="wrangler.staging.deploy.toml"
: "${STAGING_APP_ORIGIN:?set STAGING_APP_ORIGIN (GitHub repository variable)}"
: "${STAGING_WORKER_URL:?set STAGING_WORKER_URL (GitHub repository variable)}"
case "$STAGING_APP_ORIGIN$STAGING_WORKER_URL" in
  *leadvyne-api-proxy.leadvyne.workers.dev*|*app.leadvyne.com*) echo "::error::STAGING_APP_ORIGIN / STAGING_WORKER_URL point at production"; exit 1;;
esac
WR="${WRANGLER:-npx --yes wrangler@4}"   # WRANGLER: override for a dry run

# ── D1 ──
D1_NAME="leadvyne-d1-staging"
d1_id(){ $WR d1 list --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const l=JSON.parse(s);const x=(Array.isArray(l)?l:l.result||[]).find(d=>d.name===process.argv[1]);process.stdout.write(x?(x.uuid||x.database_id||""):"")}catch(e){}})' "$D1_NAME"; }
D1_ID=$(d1_id)
if [ -z "$D1_ID" ]; then $WR d1 create "$D1_NAME" >/dev/null; D1_ID=$(d1_id); echo "D1 $D1_NAME: created"; else echo "D1 $D1_NAME: exists"; fi
[ -n "$D1_ID" ] || { echo "::error::could not find or create D1 $D1_NAME"; exit 1; }

# ── KV ──
KV_TITLE="leadvyne-matri-cache-staging"
kv_id(){ $WR kv namespace list 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const l=JSON.parse(s.slice(s.indexOf("[")));const x=l.find(n=>n.title===process.argv[1]);process.stdout.write(x?x.id:"")}catch(e){}})' "$KV_TITLE"; }
KV_ID=$(kv_id)
if [ -z "$KV_ID" ]; then $WR kv namespace create "$KV_TITLE" >/dev/null; KV_ID=$(kv_id); echo "KV $KV_TITLE: created"; else echo "KV $KV_TITLE: exists"; fi
[ -n "$KV_ID" ] || { echo "::error::could not find or create KV $KV_TITLE"; exit 1; }

sed -e "s#__STAGING_D1_ID__#$D1_ID#g" -e "s#__STAGING_KV_ID__#$KV_ID#g" \
    -e "s#__STAGING_APP_ORIGIN__#$STAGING_APP_ORIGIN#g" -e "s#__STAGING_WORKER_URL__#$STAGING_WORKER_URL#g" "$SRC" > "$OUT"

# ── R2 (optional: without R2 on the account, deploy without those bindings) ──
r2_ok=1
for b in leadvyne-hospitality-media-staging leadvyne-ecom-category-media-staging leadvyne-backups-staging leadvyne-mail-staging; do
  if $WR r2 bucket info "$b" >/dev/null 2>&1; then echo "R2 $b: exists"
  elif $WR r2 bucket create "$b" >/dev/null 2>&1; then echo "R2 $b: created"
  else r2_ok=0; fi
done
if [ "$r2_ok" = 0 ]; then
  echo "::warning::R2 buckets could not be created; staging deploys without media / backup storage."
  sed -i '/^# >>> r2$/,/^# <<< r2$/d' "$OUT"
fi

# ── Vectorize (optional) ──
if $WR vectorize get leadvyne-memory-staging >/dev/null 2>&1; then echo "Vectorize leadvyne-memory-staging: exists"
elif $WR vectorize create leadvyne-memory-staging --dimensions=768 --metric=cosine >/dev/null 2>&1; then
  $WR vectorize create-metadata-index leadvyne-memory-staging --property-name=client_id --type=number >/dev/null 2>&1 || true
  $WR vectorize create-metadata-index leadvyne-memory-staging --property-name=kind --type=string >/dev/null 2>&1 || true
  echo "Vectorize leadvyne-memory-staging: created"
else
  echo "::warning::Vectorize index could not be created; staging deploys without AI memory search."
  sed -i '/^# >>> vectorize$/,/^# <<< vectorize$/d' "$OUT"
fi

# ── Queues (the consumers need them to exist) ──
for q in leadvyne-healthcare-jobs-staging leadvyne-healthcare-jobs-staging-dlq leadvyne-project-jobs-staging leadvyne-project-jobs-staging-dlq; do
  if $WR queues info "$q" >/dev/null 2>&1; then echo "Queue $q: exists"
  else $WR queues create "$q" >/dev/null && echo "Queue $q: created"; fi
done

# Last check: nothing production-named got into the deploy config.
if grep -nE '"(leadvyne-d1|leadvyne-backups|leadvyne-hospitality-media|leadvyne-ecom-category-media|leadvyne-memory|leadvyne-healthcare-jobs|leadvyne-project-jobs|leadvyne-api-proxy)"' "$OUT"; then
  echo "::error::$OUT names a production resource"; exit 1
fi
grep -q '^name = "leadvyne-api-proxy-staging"$' "$OUT" || { echo "::error::$OUT is not the staging Worker"; exit 1; }
if grep -n '__STAGING_' "$OUT"; then echo "::error::unfilled placeholder in $OUT"; exit 1; fi
grep -q '^NOCODB_BASE = "https://nocodb.staging.invalid"$' "$OUT" || { echo "::error::$OUT must keep NOCODB_BASE = https://nocodb.staging.invalid (staging data is in its own D1)"; exit 1; }
if grep -n 'whizz\.aiingo\.com' "$OUT"; then echo "::error::$OUT names the real NocoDB server"; exit 1; fi
echo "Wrote $OUT"
