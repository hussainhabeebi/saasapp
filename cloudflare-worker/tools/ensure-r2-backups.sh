#!/bin/sh
# Before a deploy: make sure the private R2 buckets for lead backups (backups.js) and the Email Inbox
# (mail-inbox.js) exist. If one can't be found or created (the API token has no R2 permission, R2 not
# enabled on the account), its binding is taken out of the config being deployed, so the deploy never
# fails because of it — the Worker then runs without it and the screen concerned says storage isn't
# set up (Admin → Tools → Backups; Email Inbox: emails are kept as text, without attachments).
# Usage (from cloudflare-worker/): sh tools/ensure-r2-backups.sh <wrangler config file>
set -u
CONFIG="${1:-wrangler.toml}"
ensure(){ # <bucket> <name of the "# >>> name" block in the config>
  if npx wrangler r2 bucket info "$1" >/dev/null 2>&1; then
    echo "R2 bucket $1: exists"
  elif npx wrangler r2 bucket create "$1"; then
    echo "R2 bucket $1: created"
  else
    echo "::warning::R2 bucket $1 could not be found or created; deploying without it ($2 binding removed from $CONFIG for this deploy)."
    sed -i "/^# >>> $2\$/,/^# <<< $2\$/d" "$CONFIG"
  fi
}
ensure leadvyne-backups backups
ensure leadvyne-mail mail
exit 0
