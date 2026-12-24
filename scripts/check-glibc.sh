#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Fails when a Linux program in a folder needs a newer glibc than allowed.
#
#   scripts/check-glibc.sh <folder> <newest allowed, such as 2.39>
set -euo pipefail

folder=$1 limit=$2 seen=0 status=0
[[ $limit =~ ^2\.[0-9]+$ ]] || { echo "::error::Not a glibc version: $limit"; exit 1; }
while IFS= read -r -d '' file; do
  [[ $(head -c 4 "$file" | od -An -tx1 | tr -d ' \n') == 7f454c46 ]] || continue
  seen=1
  # A program can need none at all.
  need=$(objdump -T "$file" | { grep -o 'GLIBC_[0-9.]*' || true; } | sed 's/GLIBC_//' | sort -uV | tail -n 1)
  echo "${file#"$folder"/} needs glibc ${need:-none}"
  if [[ -n $need && $(printf '%s\n' "$need" "$limit" | sort -V | tail -n 1) != "$limit" ]]; then
    echo "::error::${file#"$folder"/} needs glibc $need, and the limit is $limit"
    status=1
  fi
done < <(find "$folder" -type f -print0)
[[ $seen == 1 ]] || { echo "::error::No Linux program in $folder"; exit 1; }
exit $status
