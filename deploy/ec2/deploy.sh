#!/usr/bin/env bash
# Run on the EC2 instance from the project folder to ship the latest code:  bash deploy/ec2/deploy.sh
set -euo pipefail
cd "$(dirname "$0")/../.."

[ -f .env.local ] || { echo "Missing .env.local (copy .env.example and fill it in)"; exit 1; }
grep -q '^DATABASE_URL=' .env.local || { echo ".env.local has no DATABASE_URL"; exit 1; }

git pull --ff-only
npm ci
npm run build
sudo systemctl restart sustain-agro
sleep 3
systemctl is-active --quiet sustain-agro && echo "Deployed. Logs: journalctl -u sustain-agro -f" || { journalctl -u sustain-agro -n 30 --no-pager; exit 1; }
