#!/usr/bin/env bash
# Restart the goalgraph verification DSH (port 8040) detached, and print the URL.
# Verification profile lives in its own DSH_HOME so it never touches ~/.dsh.
set -uo pipefail
PROFILE="${GG_PROFILE:-goalgraph-dev}"
HOME_DIR="${GG_HOME:-/home/zzz/dsh_env-gg}"
PORT="${GG_PORT:-8040}"
LOG="${GG_LOG:-/tmp/gg-dsh.log}"

pkill -f "profile ${PROFILE}" >/dev/null 2>&1
sleep 2
cd /home/zzz || exit 1
DSH_HOME="$HOME_DIR" setsid nohup dsh --profile "$PROFILE" ${GG_EXTRA_ARGS:-} --no-open --port "$PORT" > "$LOG" 2>&1 &
for _ in $(seq 1 60); do
  grep -q "dsh web: http" "$LOG" 2>/dev/null && break
  sleep 0.5
done
sleep 1
grep -v "^$" "$LOG" | grep -v "^\s*at " | head -20
