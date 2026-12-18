#!/usr/bin/env bash
# Smoke test for the Zimbra AI Reply backend.
# Usage:
#   ./scripts/test-backend.sh [base-url]
#   AI_TOKEN=xxxx INSECURE=1 ./scripts/test-backend.sh https://mail.example.com:8099
set -euo pipefail

BASE="${1:-https://mail.example.com:8099}"
CURL=(curl -sS)
if [ "${INSECURE:-0}" = "1" ]; then
  CURL+=(-k)
fi

pretty() {
  if command -v python3 >/dev/null 2>&1; then
    python3 -m json.tool
  else
    cat
  fi
}

echo "== GET $BASE/health"
"${CURL[@]}" "$BASE/health" | pretty
echo

echo "== GET $BASE/api/config"
"${CURL[@]}" "$BASE/api/config" | pretty
echo

echo "== POST $BASE/api/draft"
PAYLOAD='{"subject":"Quarterly report","body_html":"<p>Hello! Could you please tell me when the quarterly report will be ready? We need to present it to the board on Friday.</p>"}'

if [ -n "${AI_TOKEN:-}" ]; then
  "${CURL[@]}" -X POST "$BASE/api/draft" \
    -H 'Content-Type: application/json' \
    -H "X-AI-Token: $AI_TOKEN" \
    -d "$PAYLOAD" | pretty
else
  "${CURL[@]}" -X POST "$BASE/api/draft" \
    -H 'Content-Type: application/json' \
    -d "$PAYLOAD" | pretty
fi
echo
