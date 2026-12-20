#!/usr/bin/env bash
# Verify CHANGELOG.md is in the right state for the current git ref.
#
#   tag push (refs/tags/vX.Y.Z):  require a "## [X.Y.Z]" section — hard gate.
#   any other ref:                warn when "[Unreleased]" has no entries.
#
# Usage: bash scripts/check-changelog.sh [git-ref]
set -euo pipefail

ref="${1:-${GITHUB_REF:-}}"

if [[ "$ref" == refs/tags/v* ]]; then
  version="${ref#refs/tags/v}"
  if ! grep -qE "^## \\[${version}\\]" CHANGELOG.md; then
    echo "::error::CHANGELOG.md has no '## [${version}]' section. Add the release notes and retag." >&2
    exit 1
  fi
  echo "CHANGELOG.md has '## [${version}]' — release ready."
  exit 0
fi

# Non-tag: keep [Unreleased] populated as release-gate preparation (warning only).
entries="$(awk '/^## \[Unreleased\]/{f=1;next} /^## /{if(f)exit} f && /^[-*] /{print}' CHANGELOG.md)"
if [[ -z "${entries}" ]]; then
  echo "::warning::CHANGELOG.md '[Unreleased]' is empty — add an entry before the next release."
else
  echo "CHANGELOG.md '[Unreleased]' has entries."
fi
