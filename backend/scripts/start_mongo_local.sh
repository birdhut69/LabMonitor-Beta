#!/usr/bin/env bash
# Lightweight helper to start a local mongod instance (non-root) for development
set -euo pipefail

DBPATH="$HOME/labmonitor-mongo-data"
LOGFILE="$HOME/labmonitor-mongo.log"
PIDFILE="$HOME/labmonitor-mongo.pid"

mkdir -p "$DBPATH"

if ! command -v mongod >/dev/null 2>&1; then
  echo "mongod not found in PATH. Install via Homebrew: brew tap mongodb/brew && brew install mongodb-community@6.0"
  exit 2
fi

if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" >/dev/null 2>&1; then
  echo "mongod appears to be running (pid=$(cat "$PIDFILE")), skipping start. Tail log with: tail -f $LOGFILE"
  exit 0
fi

echo "Starting mongod with dbpath=$DBPATH"
mongod --dbpath "$DBPATH" --bind_ip 127.0.0.1 --port 27017 --logpath "$LOGFILE" --pidfilepath "$PIDFILE" --fork

echo "mongod started (pid=$(cat "$PIDFILE")), log: $LOGFILE"
echo "Verify with: mongosh \"mongodb://127.0.0.1:27017\" --eval 'db.adminCommand({ping:1})'"
