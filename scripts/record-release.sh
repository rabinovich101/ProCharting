#!/usr/bin/env bash
# Records a complete build of one commit in the registry, for infra/release-agent.
#
#   scripts/record-release.sh <namespace> <commit> <JSON object: image name -> digest>
#
# The record is `<namespace>/procharting-release:sha-<commit>`: an index of the app image whose
# annotation holds the commit and the digests.
set -euo pipefail

namespace="$1" commit="$2" images="$3"
record="$(jq --compact-output --arg sha "$commit" '
  if length > 0 and all(.[]; test("^sha256:[0-9a-f]{64}$")) then {sha: $sha, images: .}
  else error("an image has no digest") end' <<<"$images")"
app="$(jq --raw-output .images.app <<<"$record")"
docker buildx imagetools create \
  --annotation "index:io.procharts.release=$record" \
  --tag "$namespace/procharting-release:sha-$commit" \
  "$namespace/procharting-app@$app"
