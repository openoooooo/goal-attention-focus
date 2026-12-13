#!/usr/bin/env bash
# Start one one-off verification DSH instance (see AGENTS.md): its own DSH_HOME
# root, its own profile copy and port, the plugin linked back to this repo.
# Every value comes from the caller's environment; nothing here touches the
# instance that is in use or its DSH_HOME.
#   GG_TEST_HOME  root of the throwaway DSH_HOME        (required)
#   GG_PROFILE    profile name under $GG_TEST_HOME/profiles (required)
#   GG_PORT       port to listen on                      (required)
#   GG_LOG        boot log to wait on                    (required)
#   GG_NODE_PRELOAD  optional file loaded with `node --require` before the CLI
#                    (step13b uses _fake-yesterday.cjs to run one day behind)
set -uo pipefail
: "${GG_TEST_HOME:?}" "${GG_PROFILE:?}" "${GG_PORT:?}" "${GG_LOG:?}"
cd /home/zzz || exit 1
# The CLI file is the launcher `dsh` symlinks to; loading the preload in front of
# it keeps every flag identical to a normal start.
CLI=$(readlink -f "$(command -v dsh)")
# Detach without assuming `setsid` forks: it only forks when the caller is a
# process-group leader, otherwise it runs the command in the foreground and this
# script would block on it. A subshell in a new session via `setsid -f`-like
# semantics is done by backgrounding the subshell and disowning it.
# `setsid -f` always forks (unlike plain `setsid`, which may exec in place).
(
  env -u DSH_SESSION_ID -u DSH_SHELL -u DSH_PROFILE -u DSH_PROFILE_DIR -u DSH_WEB_URL \
    DSH_HOME="$GG_TEST_HOME" \
    setsid -f node ${GG_NODE_PRELOAD:+--require "$GG_NODE_PRELOAD"} "$CLI" \
    --profile "$GG_PROFILE" --no-open --port "$GG_PORT"
) > "$GG_LOG" 2>&1 < /dev/null &
disown 2>/dev/null || true
for _ in $(seq 1 120); do
  grep -q "dsh web: http" "$GG_LOG" 2>/dev/null && exit 0
  sleep 0.5
done
echo "did not boot: see $GG_LOG" >&2
tail -5 "$GG_LOG" >&2
exit 1
