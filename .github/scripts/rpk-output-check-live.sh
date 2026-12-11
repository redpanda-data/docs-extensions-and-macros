#!/usr/bin/env bash
# Runs the rpk-docs output check on docs main's newest rpk snapshot and
# rpk-overrides.json, and checks that the corpus fixture in this repo is at
# most one release behind them.
#
# The corpus test (output-check-corpus.test.js) runs on a copy of the docs
# data. New help text reaches docs main with every rpk, rpk ai, and connect
# release, with no change in this repo, so only a scheduled run against the
# live files sees a shape the copy does not have.
#
# Exit: 0 clean, 1 a violation beyond the known list or a stale fixture,
# 2 could not run (gh missing, fetch failed).
set -euo pipefail

DOCS_REPO="${DOCS_REPO:-redpanda-data/docs}"
DOCS_REF="${DOCS_REF:-main}"

if ! command -v gh >/dev/null 2>&1; then
  echo "::error::gh is required: the docs repo is private, so the fetch goes through it." >&2
  exit 2
fi

dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT

# gh api, not curl to raw.githubusercontent: redpanda-data/docs is private.
# Fail closed: an unreachable docs repo must not read as a clean check.
if ! gh api "repos/${DOCS_REPO}/contents/docs-data?ref=${DOCS_REF}" --jq '.[].name' > "$dir/names.txt"; then
  echo "::error::Could not list docs-data in ${DOCS_REPO}@${DOCS_REF}. The token needs read access to that private repo." >&2
  exit 2
fi

snapshot="$(node -e '
  const fs = require("fs")
  const { latestSnapshotName } = require("./tools/rpk-docs/fixture-age")
  const name = latestSnapshotName(fs.readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean))
  if (!name) process.exit(1)
  console.log(name)
' "$dir/names.txt")" || { echo "::error::No rpk-v*.json snapshot in ${DOCS_REPO}@${DOCS_REF} docs-data." >&2; exit 2; }

for file in "$snapshot" rpk-overrides.json; do
  if ! gh api "repos/${DOCS_REPO}/contents/docs-data/${file}?ref=${DOCS_REF}" \
       -H 'Accept: application/vnd.github.raw' > "$dir/$file"; then
    echo "::error::Could not fetch docs-data/${file} from ${DOCS_REPO}@${DOCS_REF}." >&2
    exit 2
  fi
done

echo "Checking ${DOCS_REPO}@${DOCS_REF} docs-data/${snapshot} with rpk-overrides.json"
rc=0
RPK_LIVE_DOCS_DATA="$dir" npx jest __tests__/tools/rpk-docs/output-check-live.test.js --ci || rc=$?
if [ "$rc" -ne 0 ]; then
  echo "::error::The rpk output check found new violations on docs main, or the corpus fixture is more than one release behind. See the test output above."
  exit 1
fi
