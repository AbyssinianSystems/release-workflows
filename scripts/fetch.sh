#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Checks out the calling project, for the release workflows.
#
#   scripts/fetch.sh commit <sha> <folder>    one commit, for a build
#   scripts/fetch.sh history <folder>         every branch and tag, at $GITHUB_SHA
#
# Not actions/checkout: it cannot fetch a repository that uses SHA-256
# (actions/checkout#1843), and it keeps its credentials in the checkout. This
# keeps none. Needs TOKEN and GITHUB_REPOSITORY. FETCH_URL is for the tests.
set -euo pipefail

url=${FETCH_URL:-https://x-access-token:${TOKEN:-}@github.com/$GITHUB_REPOSITORY}
case "$1" in
  commit) sha=$2 folder=$3 ;;
  history) sha=$GITHUB_SHA folder=$2 ;;
  *) echo "fetch.sh commit|history" >&2; exit 2 ;;
esac
# A name could be read as an option or as another ref.
[[ $sha =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]] || { echo "::error::Not a full commit: $sha"; exit 1; }
format=sha1
if [[ ${#sha} == 64 ]]; then format=sha256; fi

git init -q --object-format="$format" "$folder"
cd "$folder"
if [[ $1 == commit ]]; then
  git fetch -q --no-tags --depth=1 "$url" "$sha"
else
  git fetch -q --tags "$url" "+refs/heads/*:refs/remotes/origin/*" "$sha"
fi
git checkout -q --detach "$sha"
