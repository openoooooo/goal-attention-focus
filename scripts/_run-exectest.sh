#!/usr/bin/env bash
# Run the execution-model (v3) verification on one-off instances.
#
# AGENTS.md: never test in the instance in use — this script creates its own
# DSH_HOME root, gives the plugin its own profile copy linked back to this repo,
# and uses ports that are not the default verification port. It tears everything
# down on exit (instances stopped, profile copies removed; the throwaway home is
# KEPT so its storage can be inspected afterwards — pass --purge to remove it).
#
#   scripts/_run-exectest.sh [--keep] [--purge] [--setup-only] [-- script.mjs ...]
#
# Env: GG_TEST_HOME (root, default /home/zzz/dsh_env-ggtest), GG_PORT (today
# instance, default 8050), GG_OLD_PORT (yesterday instance, default 8051).
set -uo pipefail
ROOT=/home/zzz/dsh_plugin/goal-attention-focus
TEST_HOME="${GG_TEST_HOME:-/home/zzz/dsh_env-ggtest}"
TODAY_PORT="${GG_PORT:-8050}"
OLD_PORT="${GG_OLD_PORT:-8051}"
TODAY_PROFILE=goalgraph-test
OLD_PROFILE=goalgraph-test-yesterday
TODAY_LOG=/tmp/ggtest.log
OLD_LOG=/tmp/ggtest-yesterday.log
TEMPLATE=/home/zzz/dsh_env-gg/profiles/goalgraph-dev
KEEP=0
PURGE=0
SETUP_ONLY=0
SCRIPTS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --keep) KEEP=1 ;;
    --purge) PURGE=1 ;;
    --setup-only) SETUP_ONLY=1; KEEP=1 ;;
    --) shift; SCRIPTS=("$@"); break ;;
    *) SCRIPTS+=("$1") ;;
  esac
  shift
done
[ ${#SCRIPTS[@]} -gt 0 ] || SCRIPTS=(step13-execution-model.mjs step13b-carry.mjs step13c-startat.mjs)

# A profile copy of the dev one: the plugin linked back to this repo.
make_profile() {
  local name="$1"
  rm -rf "$TEST_HOME/profiles/$name"
  cp -r "$TEMPLATE" "$TEST_HOME/profiles/$name"
  local pkg
  pkg=$(sed "s/\"name\": \"dsh-profile-goalgraph-dev\"/\"name\": \"dsh-profile-$name\"/" "$TEMPLATE/package.json")
  printf '%s\n' "$pkg" > "$TEST_HOME/profiles/$name/package.json"
  ln -sfn "$ROOT" "$TEST_HOME/profiles/$name/node_modules/@local/goal-attention-focus"
}

stop_port() {
  local port="$1"
  local pids
  pids=$(ss -ltnp "sport = :$port" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u)
  for pid in $pids; do
    # Only ever stop a dsh process that listens on OUR port via our own home.
    if tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null | grep -qF -e "--profile $TODAY_PROFILE" -e "--profile $OLD_PROFILE"; then
      kill "$pid" 2>/dev/null
    fi
  done
  # A killed listener can linger a moment: wait for the port before reusing it.
  for _ in $(seq 1 40); do
    ss -ltn "sport = :$port" 2>/dev/null | grep -q LISTEN || return 0
    sleep 0.25
  done
}

cleanup() {
  if [ "$SETUP_ONLY" -eq 1 ]; then
    echo "== setup-only: instances left running (stop with _gg-stop.sh)"
    return
  fi
  stop_port "$TODAY_PORT"
  stop_port "$OLD_PORT"
  if [ "$KEEP" -eq 0 ]; then
    rm -rf "$TEST_HOME/profiles/$TODAY_PROFILE" "$TEST_HOME/profiles/$OLD_PROFILE"
  fi
  if [ "$PURGE" -eq 1 ]; then
    case "$TEST_HOME" in
      /home/zzz/dsh_env-gg|/home/zzz/dsh_env|/home/zzz/.dsh) echo "REFUSING to purge $TEST_HOME" >&2 ;;
      *) rm -rf "$TEST_HOME" ;;
    esac
  fi
}
trap cleanup EXIT

stop_port "$TODAY_PORT"
stop_port "$OLD_PORT"
for port in "$TODAY_PORT" "$OLD_PORT"; do
  if ss -ltn "sport = :$port" 2>/dev/null | grep -q LISTEN; then
    echo "port $port is busy — pick another with GG_PORT / GG_OLD_PORT" >&2
    exit 2
  fi
done

mkdir -p "$TEST_HOME/profiles"
# The execution store is per run (AGENTS.md: a clean start each time). If an
# earlier run copied a pre-v3 `maingraph_focus` here, drop it with the reset
# script so the fresh store begins empty (and exercises that script too).
if [ -d "$TEST_HOME/storages" ]; then
  node "$ROOT/scripts/reset-focus-store.mjs" "$TEST_HOME" >/dev/null 2>&1 || true
fi
# A one-off home boots like a real profile: the credentials come along, nothing else.
cp -f /home/zzz/dsh_env-gg/.credentials.yaml "$TEST_HOME/" 2>/dev/null || true
cp -f /home/zzz/dsh_env-gg/.anonymous-user-id "$TEST_HOME/" 2>/dev/null || true
make_profile "$TODAY_PROFILE"
make_profile "$OLD_PROFILE"
# The headless composition step8 uses for one real (mocked) model turn.
if [ -d /home/zzz/dsh_env-gg/profiles/gg-headless ]; then
  rm -rf "$TEST_HOME/profiles/gg-headless"
  cp -r /home/zzz/dsh_env-gg/profiles/gg-headless "$TEST_HOME/profiles/gg-headless"
  rm -f "$TEST_HOME/profiles/gg-headless/node_modules"
fi

# The "yesterday" instance runs one day behind (scripts/_fake-yesterday.cjs, a
# `node --require` preload): its "today" is our yesterday, so rows it leaves
# unfinished are real carry material for the today instance.
echo "== today instance:  $TODAY_PROFILE on :$TODAY_PORT   (home $TEST_HOME)"
echo "== yesterday one:   $OLD_PROFILE on :$OLD_PORT   (node fake preload: today = yesterday)"
GG_TEST_HOME="$TEST_HOME" GG_PROFILE="$TODAY_PROFILE" GG_PORT="$TODAY_PORT" GG_LOG="$TODAY_LOG" \
  bash "$ROOT/scripts/_gg-start.sh" || exit 3
GG_TEST_HOME="$TEST_HOME" GG_PROFILE="$OLD_PROFILE" GG_PORT="$OLD_PORT" GG_LOG="$OLD_LOG" \
  GG_NODE_PRELOAD="$ROOT/scripts/_fake-yesterday.cjs" \
  bash "$ROOT/scripts/_gg-start.sh" || exit 3

# step6/9 read the session logs of the instance's own home; step8 creates its
# session with a headless composition. Give a first-time home one session first
# (same helper, mocked model), so a fresh run does not depend on leftovers.
if [ ! -d "$TEST_HOME/sessions" ]; then
  GG_HOME="$TEST_HOME" node "$ROOT/scripts/seed-sessions.mjs" >/dev/null 2>&1 || true
fi

[ "$SETUP_ONLY" -eq 1 ] && exit 0

status=0
for script in "${SCRIPTS[@]}"; do
  echo "== $script"
  GG_PORT="$TODAY_PORT" GG_LOG="$TODAY_LOG" GG_OLD_PORT="$OLD_PORT" GG_OLD_PROFILE="$OLD_PROFILE" \
  GG_TEST_HOME="$TEST_HOME" GG_OLD_LOG="$OLD_LOG" \
    node "$ROOT/scripts/$script" || status=1
done
echo "== exit $status"
exit $status
