#!/usr/bin/env bash
# Lists each doc that names a source file this branch changed, when the branch leaves that doc as it
# was. In CI it prints GitHub warnings, so the check never blocks a pull request.
set -euo pipefail
base="${1:-origin/main}"
changed="$(git diff --name-only "$(git merge-base "$base" HEAD)" -- 'apps/*' 'packages/*' 'ee/*'; git diff --name-only -- 'apps/*' 'packages/*' 'ee/*')"
docs_changed="$(git diff --name-only "$(git merge-base "$base" HEAD)" -- docs; git diff --name-only -- docs)"
for file in $(printf '%s\n' "$changed" | grep -E '\.(tsx?|js)$' | grep -vE '\.(test|spec)\.tsx?$' | sort -u); do
  for doc in $(grep -lF -e "\`$file\`" -e "\`$(basename "$file")\`" docs/*.md || true); do
    printf '%s\n' "$docs_changed" | grep -qxF "$doc" && continue
    if [ -n "${GITHUB_ACTIONS:-}" ]; then
      echo "::warning file=$doc::$doc names $(basename "$file"), which this pull request changes. Check that the doc still holds."
    else
      echo "$doc names $(basename "$file"), which this branch changes. Check that the doc still holds."
    fi
  done
done
