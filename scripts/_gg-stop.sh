#!/usr/bin/env bash
# Stop one-off verification instances (by port) and remove their profile copies.
# Only a dsh process running one of the verification profiles is stopped.
#   GG_TEST_HOME (default /home/zzz/dsh_env-ggtest), GG_PORT (8050), GG_OLD_PORT (8051)
#   --purge also deletes GG_TEST_HOME (never an in-use home).
set -uo pipefail
TEST_HOME="${GG_TEST_HOME:-/home/zzz/dsh_env-ggtest}"
PURGE=0
[ "${1:-}" = "--purge" ] && PURGE=1
for port in "${GG_PORT:-8050}" "${GG_OLD_PORT:-8051}"; do
  for pid in $(ss -ltnp "sport = :$port" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u); do
    if tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null | grep -qF -e "--profile goalgraph-test " -e "--profile goalgraph-test-yesterday "; then
      kill "$pid" 2>/dev/null && echo "stopped pid $pid (: $port)"
    fi
  done
done
sleep 1
rm -rf "$TEST_HOME/profiles/goalgraph-test" "$TEST_HOME/profiles/goalgraph-test-yesterday"
if [ "$PURGE" -eq 1 ]; then
  case "$TEST_HOME" in
    /home/zzz/dsh_env-gg|/home/zzz/dsh_env|/home/zzz/.dsh) echo "REFUSING to purge $TEST_HOME" >&2; exit 2 ;;
  esac
  rm -rf "$TEST_HOME"
  echo "removed $TEST_HOME"
fi
