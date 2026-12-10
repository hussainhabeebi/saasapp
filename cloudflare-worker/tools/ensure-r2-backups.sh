#!/bin/sh
# Before a deploy: make sure the private R2 bucket for lead backups exists (backups.js). If it can't
# be found or created (the API token has no R2 permission, R2 not enabled on the account), the
# BACKUPS binding is taken out of the config being deployed, so the deploy never fails because of
# it — the Worker then runs without backups and Admin → Tools → Backups says storage isn't set up.
# Usage (from cloudflare-worker/): sh tools/ensure-r2-backups.sh <wrangler config file>
set -u
CONFIG="${1:-wrangler.toml}"
BUCKET="leadvyne-backups"
if npx wrangler r2 bucket info "$BUCKET" >/dev/null 2>&1; then
  echo "R2 bucket $BUCKET: exists"
elif npx wrangler r2 bucket create "$BUCKET"; then
  echo "R2 bucket $BUCKET: created"
else
  echo "::warning::R2 bucket $BUCKET could not be found or created; deploying without lead backups (BACKUPS binding removed from $CONFIG for this deploy)."
  sed -i '/^# >>> backups$/,/^# <<< backups$/d' "$CONFIG"
fi
exit 0
