#!/usr/bin/env bash
# Copy a profile's configuration into a throwaway DSH_HOME, loading THIS repo.
#
# Reproducing a first-run problem (no graphs yet, no session list yet) needs a
# profile that loads the code under test and has no storage of its own — exactly
# what AGENTS.md asks for, without touching the instance in use. The copy is cheap
# and safe: sessions and workspace registry live in the DSH_HOME, which is new.
#
#   GG_TEST_HOME  throwaway DSH_HOME root (required; never the in-use one)
#   GG_SRC_HOME   DSH_HOME whose profile is copied (required)
#   GG_SRC_NAME   profile to copy under GG_SRC_HOME (required)
#   GG_PROFILE    name of the copy (default goalgraph-copy)
#
# The copied profile keeps the source's bundles and patch layer, because a bug
# may depend on them (another panel's layer swallowing the page, a profile that
# skips a bundle), but every `@local/goal-attention-focus` link points at this
# repository, and the copy gets its own `node_modules`.
set -uo pipefail
: "${GG_TEST_HOME:?}" "${GG_SRC_HOME:?}" "${GG_SRC_NAME:?}" "${GG_PROFILE:=goalgraph-copy}"
REPO=/home/zzz/dsh_plugin/goal-attention-focus
case "$GG_TEST_HOME" in
  /home/zzz/dsh_env|/home/zzz/dsh_env-gg|/home/zzz/.dsh)
    echo "REFUSING to write the in-use home $GG_TEST_HOME" >&2; exit 2 ;;
esac
SRC="$GG_SRC_HOME/profiles/$GG_SRC_NAME"
DEST="$GG_TEST_HOME/profiles/$GG_PROFILE"
[ -f "$SRC/package.json" ] || { echo "no profile $GG_SRC_NAME in $GG_SRC_HOME" >&2; exit 1; }
[ -e "$DEST" ] && { echo "profile $GG_PROFILE already exists in $GG_TEST_HOME" >&2; exit 1; }
mkdir -p "$DEST"
python3 - "$SRC/package.json" "$DEST/package.json" "$GG_PROFILE" "$REPO" <<'PY'
import json, sys
src, dest, name, repo = sys.argv[1:5]
with open(src) as fh:
    pkg = json.load(fh)
pkg['name'] = f'dsh-profile-{name}'
deps = pkg.setdefault('dependencies', {})
deps['@local/goal-attention-focus'] = f'link:{repo}'
with open(dest, 'w') as fh:
    json.dump(pkg, fh, indent=2, ensure_ascii=False)
    fh.write('\n')
PY
# The patch layer and the workspace file carry the profile's own wiring.
for file in cordis.yml cordis.patch.yml pnpm-workspace.yaml; do
  [ -f "$SRC/$file" ] && cp "$SRC/$file" "$DEST/$file"
done
(cd "$DEST" && pnpm install --silent >/dev/null 2>&1) || {
  echo "pnpm install failed in $DEST" >&2; exit 1; }
echo "created $DEST (loads $REPO)"
