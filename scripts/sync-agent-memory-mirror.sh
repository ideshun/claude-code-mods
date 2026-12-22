#!/bin/sh
# Sync plugins/agent-memory/ from this repository into the local mirror repo
# (the directory marketplace used for local installs).
#
# Default mode is a read-only dry-run. Pass --apply to write to the mirror.
# The script never runs git add/commit/push/tag.
#
# Usage:
#   sh scripts/sync-agent-memory-mirror.sh [--apply] [MIRROR_DIR]
#   MIRROR_REPO_DIR=/path/to/claude-plugin-agent-memory sh scripts/sync-agent-memory-mirror.sh
#
# MIRROR_DIR defaults to the sibling directory ../claude-plugin-agent-memory
# relative to this repository root.

set -eu

usage() {
  cat <<'EOF'
Usage: sh scripts/sync-agent-memory-mirror.sh [options] [MIRROR_DIR]

Sync plugins/agent-memory/ from the dev repo into the local mirror repo.

Options:
  -n, --dry-run   Show planned changes only (default)
      --apply     Actually write changes to the mirror repo
  -h, --help      Show this help

Environment:
  MIRROR_REPO_DIR  Mirror repo path (overridden by MIRROR_DIR argument)

Mirror-only files preserved (never overwritten or deleted):
  .claude-plugin/marketplace.json
  .gitignore
  scripts/verify.sh

After syncing, the script compares the agent-memory entry's category and
keywords between the dev and mirror marketplace.json files (read-only). If
they differ, it prints a unified diff and exits non-zero.

This script does not run git add, commit, push, or tag.
EOF
}

apply=0
mirror_arg=""

while [ $# -gt 0 ]; do
  case "$1" in
    -n|--dry-run) apply=0 ;;
    --apply) apply=1 ;;
    -h|--help) usage; exit 0 ;;
    --)
      shift
      if [ $# -gt 1 ] || { [ $# -eq 1 ] && [ -n "$mirror_arg" ]; }; then
        echo "error: expected at most one MIRROR_DIR argument" >&2
        exit 2
      fi
      if [ $# -eq 1 ]; then mirror_arg=$1; fi
      break
      ;;
    -*)
      echo "error: unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
    *)
      if [ -n "$mirror_arg" ]; then
        echo "error: expected at most one MIRROR_DIR argument" >&2
        usage >&2
        exit 2
      fi
      mirror_arg=$1
      ;;
  esac
  shift
done

repo_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
src_dir="$repo_dir/plugins/agent-memory"

if [ -n "$mirror_arg" ]; then
  mirror_input=$mirror_arg
elif [ -n "${MIRROR_REPO_DIR:-}" ]; then
  mirror_input=$MIRROR_REPO_DIR
else
  mirror_input="$repo_dir/../claude-plugin-agent-memory"
fi

if [ ! -d "$src_dir" ]; then
  echo "error: source plugin directory not found: $src_dir" >&2
  exit 1
fi
if [ ! -d "$mirror_input" ]; then
  echo "error: mirror repo directory not found: $mirror_input" >&2
  echo "       pass MIRROR_DIR or set MIRROR_REPO_DIR" >&2
  exit 1
fi
mirror_dir=$(CDPATH= cd -- "$mirror_input" && pwd)

if [ ! -f "$mirror_dir/.claude-plugin/marketplace.json" ]; then
  echo "error: mirror repo has no .claude-plugin/marketplace.json: $mirror_dir" >&2
  exit 1
fi

if [ "$apply" -eq 1 ]; then
  mode="apply"
else
  mode="dry-run"
fi

echo "== agent-memory mirror sync ($mode) =="
echo "source: $src_dir"
echo "mirror: $mirror_dir"
echo "preserved: .claude-plugin/marketplace.json, .gitignore, scripts/verify.sh"

# Sync plugin files; mirror-only paths are excluded so --delete leaves them alone.
# In dry-run mode, print itemized changes without writing anything.
if [ "$apply" -eq 1 ]; then
  rsync -ai --delete \
    --exclude=/.git \
    --exclude=/.claude-plugin/types \
    --exclude=/.claude-plugin/marketplace.json \
    --exclude=/.gitignore \
    --exclude=/scripts/ \
    "$src_dir/" "$mirror_dir/"
else
  echo "-- planned rsync changes (dry-run) --"
  rsync -ain --delete \
    --exclude=/.git \
    --exclude=/.claude-plugin/types \
    --exclude=/.claude-plugin/marketplace.json \
    --exclude=/.gitignore \
    --exclude=/scripts/ \
    "$src_dir/" "$mirror_dir/"
  echo "-- end of planned rsync changes --"
fi

# Read-only check: compare category and keywords of the agent-memory entry
# in both marketplace.json files.
extract_agent_memory_meta() {
  awk '
    function opens(s,   t) { t = s; return gsub(/\{/, "{", t) }
    function closes(s,   t) { t = s; return gsub(/\}/, "}", t) }
    { lines[NR] = $0 }
    /"name"[ \t]*:[ \t]*"agent-memory"/ { hit = NR }
    END {
      if (!hit) exit 2
      start = hit
      for (i = hit; i >= 1; i--) {
        if (lines[i] ~ /^[ \t]*\{[ \t]*$/) { start = i; break }
      }
      depth = 0
      in_kw = 0
      for (i = start; i <= NR; i++) {
        s = lines[i]
        depth += opens(s) - closes(s)
        if (s ~ /"category"[ \t]*:/) {
          v = s
          sub(/^.*"category"[ \t]*:[ \t]*"/, "", v)
          sub(/".*$/, "", v)
          print "category=" v
        }
        if (s ~ /"keywords"[ \t]*:/) in_kw = 1
        if (in_kw) {
          rest = s
          sub(/^[ \t]*"keywords"[ \t]*:[ \t]*\[/, "", rest)
          while (match(rest, /"[^"]*"/)) {
            print "keyword=" substr(rest, RSTART + 1, RLENGTH - 2)
            rest = substr(rest, RSTART + RLENGTH)
          }
          if (s ~ /\]/) in_kw = 0
        }
        if (i > start && depth <= 0) break
      }
    }
  ' "$1"
}

check_marketplaces() {
  tmpdir=$(mktemp -d) || return 1
  trap 'rm -rf "$tmpdir"' EXIT HUP INT TERM

  dev_market="$repo_dir/.claude-plugin/marketplace.json"
  mirror_market="$mirror_dir/.claude-plugin/marketplace.json"

  if ! extract_agent_memory_meta "$dev_market" > "$tmpdir/dev.meta"; then
    echo "check: agent-memory entry not found in $dev_market" >&2
    rm -rf "$tmpdir"
    trap - EXIT HUP INT TERM
    return 1
  fi
  if ! extract_agent_memory_meta "$mirror_market" > "$tmpdir/mirror.meta"; then
    echo "check: agent-memory entry not found in $mirror_market" >&2
    rm -rf "$tmpdir"
    trap - EXIT HUP INT TERM
    return 1
  fi

  echo "== marketplace entry check (category + keywords) =="
  if diff -u --label "dev: $dev_market" --label "mirror: $mirror_market" \
      "$tmpdir/dev.meta" "$tmpdir/mirror.meta"; then
    echo "check: OK (category and keywords match)"
    rm -rf "$tmpdir"
    trap - EXIT HUP INT TERM
  else
    echo "check: MISMATCH (agent-memory entry category/keywords differ)" >&2
    rm -rf "$tmpdir"
    trap - EXIT HUP INT TERM
    return 1
  fi
}

if ! check_marketplaces; then
  echo "result: marketplace.json category/keywords check failed" >&2
  exit 1
fi

if [ "$apply" -eq 1 ]; then
  echo "result: mirror synced (review and commit in mirror repo manually)"
else
  echo "result: dry-run only, no files written"
fi
