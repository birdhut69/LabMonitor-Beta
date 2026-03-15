#!/usr/bin/env bash
# Simple helper to expose local backend via ngrok for temporary remote testing
# Usage: ./ngrok.sh 4000
PORT=${1:-4000}
if ! command -v ngrok >/dev/null 2>&1; then
  echo "ngrok not found. Install from https://ngrok.com/ and ensure it's on PATH"
  exit 1
fi
echo "Starting ngrok http $PORT..."
ngrok http ${PORT}
