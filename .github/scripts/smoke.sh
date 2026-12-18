#!/usr/bin/env bash
# Run from the repository root. An optional absolute executable replaces the source CLI.
set -euo pipefail

if (($# == 0)); then
  set -- bun "$PWD/src/cli.js"
fi
version=$(bun -p 'require("./package.json").version')
tmp=$(cd "$(mktemp -d)" && pwd -P)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/workspace"
cd "$tmp/workspace"
export LAZYNOTE_ROOT="$PWD"
unset OPENAI_API_KEY OPENAI_BASE_URL OPENAI_MODEL

test "$("$@" -v)" = "$version"
"$@" init
"$@" link
mkdir -p drafts
printf '# Keep this draft\n' > drafts/untouched.md
printf '%s\n' '---' 'created: 2025-12-31' 'private: true' 'ai: false' '---' '# Private' > notes/private.md
"$@" tag notes/private.md
"$@" archive
test -f notes/2025/12/private.md
test ! -e notes/private.md

printf '%s\n' '---' 'created: 2026-01-01' 'ai: false' '---' '# Public' > notes/public.md
"$@" sync
test -f notes/2026/01/public.md
test ! -e notes/public.md
printf '# Keep this draft\n' | cmp - drafts/untouched.md
"$@" check

git init -q "$tmp/preview"
preview=$("$@" publish "$tmp/preview" --preview)
[[ $preview == *notes/2026/01/public.md* ]]
test ! -e "$tmp/preview/site"
