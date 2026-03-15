#!/usr/bin/env bash
# Simple pre-commit check: prevent committing .env files and common secrets
files=$(git diff --cached --name-only)
for f in $files; do
  if [[ "$f" == *.env* ]] || [[ "$f" == *.key ]] || [[ "$f" == *.pem ]]; then
    echo "Error: Attempt to commit sensitive file: $f"
    exit 1
  fi
  # simple secret pattern check
  if git show :"$f" | egrep -n "(PASSWORD|SECRET|JWT_SECRET|API_KEY|ENCRYPTION_KEY)" >/dev/null 2>&1; then
    echo "Error: Potential secret found in $f"
    exit 1
  fi
done
exit 0
