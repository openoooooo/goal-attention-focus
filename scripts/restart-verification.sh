#!/usr/bin/env bash
# Restart the goalgraph verification DSH instance this script run uses, and print
# its URL. The instance lives in its own DSH_HOME and profile (AGENTS.md), so it
# never touches ~/.dsh or the instance in use.
#
# The environment picks the instance (all default to the original dev setup):
#   GG_HOME / GG_PROFILE / GG_PORT / GG_LOG / GG_NODE_PRELOAD
# The stop is by port + exact profile name, the start goes through _gg-start.sh
# (which detaches with `setsid -f` and waits for the boot banner).
set -uo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export GG_TEST_HOME="${GG_TEST_HOME:-${GG_HOME:-/home/zzz/dsh_env-gg}}"
export GG_PROFILE="${GG_PROFILE:-goalgraph-dev}"
export GG_PORT="${GG_PORT:-8040}"
export GG_LOG="${GG_LOG:-/tmp/gg-dsh.log}"

for pid in $(ss -ltnp "sport = :$GG_PORT" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u); do
  if tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null | grep -qF -- "--profile $GG_PROFILE "; then
    kill "$pid" 2>/dev/null
  fi
done
for _ in $(seq 1 40); do
  ss -ltn "sport = :$GG_PORT" 2>/dev/null | grep -q LISTEN || break
  sleep 0.25
done
bash "$DIR/_gg-start.sh" || exit 1
sleep 1
grep -v "^$" "$GG_LOG" | grep -v "^\s*at " | head -5
