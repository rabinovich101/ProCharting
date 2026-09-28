#!/usr/bin/env bash
# Usage: memory-report.sh <cidfile> docker run --cidfile <cidfile> ...
#
# Runs the command and, when it ends, prints how close the runner guest came to an OOM:
# the lowest MemAvailable, dockerd's largest RSS, and the container's largest anonymous
# memory with the processes holding it. Sampling happens outside the container, so the
# report survives the kernel killing anything inside it. Exits with the command's status.
set -uo pipefail

cidfile="$1"
shift
interval="${MEMORY_REPORT_INTERVAL:-2}"
summary_file="$(mktemp)"
timeline_file="$(mktemp)"

sample_memory() {
  local container_id='' cgroup_directory='' samples=0
  local available_kib dockerd_kib anon_kib oom_kills=0 top_processes=''
  local min_available_kib='' max_dockerd_kib=0 max_anon_kib=0 max_anon_processes='' max_anon_at=0

  while :; do
    available_kib="$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)"
    dockerd_kib="$(ps -o rss= -C dockerd | awk '{total += $1} END {print total + 0}')"
    if [[ -z $cgroup_directory && -s $cidfile ]]; then
      container_id="$(<"$cidfile")"
      cgroup_directory="$(find /sys/fs/cgroup -maxdepth 4 -type d -name "*${container_id}*" -print -quit 2>/dev/null)"
    fi
    anon_kib=0
    top_processes=''
    # `--rm` deletes the cgroup when the container exits; keep the last values read.
    if [[ -n $cgroup_directory && -r $cgroup_directory/memory.stat ]]; then
      anon_kib="$(awk '$1 == "anon" {print int($2 / 1024)}' "$cgroup_directory/memory.stat")"
      oom_kills="$(awk '$1 == "oom_kill" {print $2}' "$cgroup_directory/memory.events")"
      top_processes="$(tr '\n' ',' <"$cgroup_directory/cgroup.procs" | sed 's/,$//' |
        xargs -r ps -o rss=,comm= -p 2>/dev/null |
        sort -rn | head -4 | awk '{printf "%s%s %d MiB", (NR > 1 ? ", " : ""), $2, $1 / 1024}')"
    fi

    if [[ -z $min_available_kib ]] || ((available_kib < min_available_kib)); then
      min_available_kib="$available_kib"
    fi
    ((dockerd_kib > max_dockerd_kib)) && max_dockerd_kib="$dockerd_kib"
    if ((anon_kib > max_anon_kib)); then
      max_anon_kib="$anon_kib"
      max_anon_processes="$top_processes"
      max_anon_at="$((samples * interval))"
    fi
    if ((samples % 5 == 0)); then
      printf '  %4ds  available %5d MiB  dockerd %4d MiB  container %5d MiB  %s\n' \
        "$((samples * interval))" "$((available_kib / 1024))" "$((dockerd_kib / 1024))" \
        "$((anon_kib / 1024))" "$top_processes" >>"$timeline_file"
    fi
    printf '%s\n' \
      "Lowest MemAvailable on the runner: $((min_available_kib / 1024)) MiB" \
      "Largest dockerd RSS: $((max_dockerd_kib / 1024)) MiB" \
      "Largest container anonymous memory: $((max_anon_kib / 1024)) MiB at ${max_anon_at}s (${max_anon_processes:-no processes})" \
      "Processes the kernel OOM-killed in the container: $oom_kills" >"$summary_file.next"
    # Renamed into place so the kill below never leaves a half-written summary.
    mv -f "$summary_file.next" "$summary_file"

    samples="$((samples + 1))"
    sleep "$interval"
  done
}

sample_memory &
sampler_pid=$!

"$@"
status=$?

kill "$sampler_pid" 2>/dev/null
wait "$sampler_pid" 2>/dev/null
echo "::group::Memory during this step (every ${interval}s, from outside the container)"
cat "$timeline_file"
echo '::endgroup::'
cat "$summary_file"
rm -f "$summary_file" "$summary_file.next" "$timeline_file"
exit "$status"
