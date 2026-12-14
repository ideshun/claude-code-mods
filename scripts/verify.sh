#!/bin/sh
set -eu

repo_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
claude_bin=${CLAUDE_BIN:-claude}
tsc_bin=${TSC_BIN:-tsc}

"$claude_bin" --version
"$claude_bin" plugin validate "$repo_dir"

for name in turn-timing agent-memory; do
  plugin_dir="$repo_dir/plugins/$name"
  echo "=== Verifying $name ==="
  "$claude_bin" plugin validate --strict --profile directory "$plugin_dir"
  "$claude_bin" plugin test "$plugin_dir"
  "$tsc_bin" --project "$plugin_dir/tsconfig.json"
done
