#!/usr/bin/env bash
# Run by procharts-ci-scanner-dispatch.service every five minutes and by
# procharts-ci-daily-tail-dispatch.service at 21:30 UTC on weekdays. GitHub creates the scheduled
# runs of both workflows hours late or not at all; it does not shed workflow_dispatch events that way.
#
#   scanner-dispatch.sh [scanner-availability.yml | market-data-daily-tail.yml]
set -euo pipefail

dispatch_workflow() {
  local workflow="${1:-scanner-availability.yml}"
  local token_file="${CREDENTIALS_DIRECTORY:-}/github-token" token

  # The token can dispatch any workflow, so this names the two it is installed for.
  case "$workflow" in
    scanner-availability.yml | market-data-daily-tail.yml) ;;
    *)
      echo "Refusing to dispatch $workflow: only scanner-availability.yml and market-data-daily-tail.yml." >&2
      return 1
      ;;
  esac
  if [[ -z ${CREDENTIALS_DIRECTORY:-} || ! -s $token_file ]]; then
    echo 'The github-token credential is missing; run this through its systemd service.' >&2
    return 1
  fi
  token="$(<"$token_file")"
  # A fine-grained token is github_pat_ plus [A-Za-z0-9_]. Anything else would corrupt the header.
  if [[ ! $token =~ ^[A-Za-z0-9_]+$ ]]; then
    echo 'The github-token credential is not a single GitHub token.' >&2
    return 1
  fi

  # The header comes from stdin, so the token never appears in a process's arguments.
  printf 'Authorization: Bearer %s\n' "$token" |
    curl --silent --show-error --fail-with-body --max-time 30 --proto =https \
      --header @- \
      --header 'Accept: application/vnd.github+json' \
      --header 'X-GitHub-Api-Version: 2022-11-28' \
      --header 'Content-Type: application/json' \
      --data '{"ref":"main"}' \
      "https://api.github.com/repos/rabinovich101/ProCharting/actions/workflows/$workflow/dispatches" ||
    return
  echo "Dispatched $workflow on main."
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  dispatch_workflow "$@"
fi
