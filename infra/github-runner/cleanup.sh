#!/usr/bin/env bash
# This VM hosts one Actions runner and no durable application containers.
set -euo pipefail

acquire_cleanup_lock() {
  exec 9>/var/lib/procharts-ci/cleanup.lock || return 1
  # Startup must wait for a timer cleanup, not start the listener alongside it.
  flock --wait 170 9
}

cleanup_runner() {
  local cleanup_mode="${1:---job-completed}"
  local containers container_id container_name volumes volume_name
  local builder_pattern='^buildx_buildkit_builder-[0-9a-f-]{36}[0-9]+$'
  local volume_pattern='^buildx_buildkit_builder-[0-9a-f-]{36}[0-9]+_state$'
  local playwright_repository=mcr.microsoft.com/playwright
  local keeper_name=procharts-ci-keep-playwright keep_label=procharts-ci.keep keep_image

  if [[ $(hostname) != procharts-ci ]]; then
    echo 'Refusing CI cleanup outside procharts-ci.' >&2
    return 1
  fi

  case "$cleanup_mode" in
    --job-completed)
      if [[ ${GITHUB_ACTIONS:-} != true || ${RUNNER_NAME:-} != procharts-ci ]]; then
        echo 'Job cleanup requires the procharts-ci Actions hook context.' >&2
        return 1
      fi
      ;;
    --idle) ;;
    *) echo "Unknown cleanup mode: $cleanup_mode" >&2; return 1 ;;
  esac

  if ! acquire_cleanup_lock; then
    echo 'Could not acquire the CI cleanup lock.' >&2
    return 1
  fi

  # The job hook is synchronous, after post-job steps and before the next job.
  # Startup/timer cleanup must also exclude an idle listener: it could accept
  # a new job between a process check and the destructive Docker commands.
  if [[ $cleanup_mode == --idle ]] &&
    { pgrep -x Runner.Worker >/dev/null || pgrep -x Runner.Listener >/dev/null; }; then
    echo 'Actions runner is running; idle cleanup deferred.'
    return 0
  fi

  # Job environment settings must never redirect pruning to a remote daemon.
  export DOCKER_HOST=unix:///var/run/docker.sock
  unset DOCKER_CONTEXT DOCKER_TLS DOCKER_TLS_VERIFY DOCKER_CERT_PATH

  echo 'Cleaning completed ProCharts CI Docker resources.'
  containers="$(docker ps --all --format '{{.ID}} {{.Names}}')"
  while read -r container_id container_name; do
    if [[ $container_name =~ $builder_pattern ]]; then
      docker rm --force --volumes "$container_id"
    fi
  done <<< "$containers"

  # Keep the newest Playwright image across jobs. Every job used to pull it again (2.7 GB,
  # about 70 s), and dockerd kept the memory that pull took for the rest of the job. A
  # created, never-started container carrying $keep_label holds the image: prune never
  # removes an image a container uses, and the label filter below spares that container.
  # Only the newest image of the repository is held, so a version bump frees the old one.
  keep_image="$(docker image ls --no-trunc --format '{{.CreatedAt}}|{{.ID}}' "$playwright_repository" |
    sort -r | awk -F '|' 'NR == 1 {print $2}')"
  if docker container inspect "$keeper_name" >/dev/null 2>&1; then
    docker container rm --force "$keeper_name" >/dev/null
  fi
  if [[ -n $keep_image ]]; then
    docker container create --name "$keeper_name" --label "$keep_label" "$keep_image" true >/dev/null
  fi

  # Removes stopped containers, unused images/networks, and the engine cache.
  # Actions' registry/GitHub cache remains available for subsequent builds.
  docker system prune --all --force --filter "label!=$keep_label"

  volumes="$(docker volume ls --filter dangling=true --format '{{.Name}}')"
  while read -r volume_name; do
    # Reclaim anonymous test volumes and disposable Buildx state only.
    # Keep other named volumes, even when Docker reports them unused.
    if [[ $volume_name =~ ^[0-9a-f]{64}$ || $volume_name =~ $volume_pattern ]]; then
      docker volume rm "$volume_name"
    fi
  done <<< "$volumes"

  df -h /
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  cleanup_runner "$@"
fi
