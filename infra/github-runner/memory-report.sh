#!/usr/bin/env bash
# Usage: memory-report.sh <cidfile> docker run --cidfile <cidfile> ...
#    or: memory-report.sh <cidfile> docker buildx build ...  (cidfile written beforehand
#        with the BuildKit container's id)
#
# Runs the command and, when it ends, prints how close the runner guest came to an OOM:
# the lowest MemAvailable, dockerd's largest RSS, the container's largest anonymous memory
# with the processes holding it, and the OOM kills during the command. Sampling happens
# outside the container, so the report survives the kernel killing anything inside it.
# Exits with the command's status.
set -uo pipefail

cidfile="$1"
shift
interval="${MEMORY_REPORT_INTERVAL:-2}"
summary_file="$(mktemp)"
timeline_file="$(mktemp)"

# The guest-wide counter, not the container's memory.events: a kill during `next build` ends
# the container, and `--rm` removes its cgroup, often before the next sample could read it.
# The runner runs one job at a time, so a kill on the guest during the step is this step's.
guest_oom_kills() {
  awk '$1 == "oom_kill" {print $2}' /proc/vmstat
}

# dockerd's Go heap from its /debug/vars (served on the API socket whatever the debug
# setting): the MiB in use, and the MiB freed but not yet returned to the kernel. The
# second part is RSS that a pull leaves behind until Go's scavenger gives it back.
dockerd_heap() {
  curl --silent --max-time 2 --unix-socket /var/run/docker.sock http://localhost/debug/vars 2>/dev/null |
    python3 -c 'import json, sys; m = json.load(sys.stdin)["memstats"]; print(m["HeapInuse"] >> 20, (m["HeapIdle"] - m["HeapReleased"]) >> 20)' 2>/dev/null
}

sample_memory() {
  local started="$SECONDS" elapsed samples=0 container_id='' cgroup_directory=''
  local available_kib dockerd_kib heap heap_text anon_bytes anon_kib top_processes
  local min_available_kib='' max_dockerd_kib=0 max_dockerd_heap='' max_anon_kib=0 max_anon_processes='' max_anon_at=0

  while :; do
    elapsed="$((SECONDS - started))"
    available_kib="$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)"
    dockerd_kib="$(ps -o rss= -C dockerd | awk '{total += $1} END {print total + 0}')"
    heap="$(dockerd_heap)"
    heap_text="${heap:+heap $(cut -d ' ' -f 1 <<<"$heap") in use, $(cut -d ' ' -f 2 <<<"$heap") free}"
    if [[ -z $cgroup_directory && -s $cidfile ]]; then
      container_id="$(<"$cidfile")"
      cgroup_directory="$(find /sys/fs/cgroup -maxdepth 4 -type d -name "*${container_id}*" -print -quit 2>/dev/null)"
    fi
    anon_kib=0
    top_processes=''
    # The cgroup disappears when the container exits; a failed read counts as nothing.
    # memory.stat already counts child cgroups; cgroup.procs does not, and a BuildKit container
    # runs each build step in a child cgroup, so the processes are collected from the subtree.
    if [[ -n $cgroup_directory ]]; then
      anon_bytes="$(awk '$1 == "anon" {print $2}' "$cgroup_directory/memory.stat" 2>/dev/null)"
      [[ $anon_bytes =~ ^[0-9]+$ ]] && anon_kib="$((anon_bytes / 1024))"
      top_processes="$(find "$cgroup_directory" -name cgroup.procs -exec cat {} + 2>/dev/null | tr '\n' ',' | sed 's/,$//' |
        xargs -r ps -o rss=,comm= -p 2>/dev/null |
        sort -rn | head -4 | awk '{printf "%s%s %d MiB", (NR > 1 ? ", " : ""), $2, $1 / 1024}')"
    fi

    if [[ -z $min_available_kib ]] || ((available_kib < min_available_kib)); then
      min_available_kib="$available_kib"
    fi
    if ((dockerd_kib > max_dockerd_kib)); then
      max_dockerd_kib="$dockerd_kib"
      max_dockerd_heap="$heap_text"
    fi
    if ((anon_kib > max_anon_kib)); then
      max_anon_kib="$anon_kib"
      max_anon_processes="$top_processes"
      max_anon_at="$elapsed"
    fi
    if ((samples % 5 == 0)); then
      printf '  %4ds  available %5d MiB  dockerd %4d MiB (%s)  container %5d MiB  %s\n' \
        "$elapsed" "$((available_kib / 1024))" "$((dockerd_kib / 1024))" "${heap_text:-heap unknown}" \
        "$((anon_kib / 1024))" "$top_processes" >>"$timeline_file"
    fi
    printf '%s\n' \
      "Lowest MemAvailable on the runner: $((min_available_kib / 1024)) MiB" \
      "Largest dockerd RSS: $((max_dockerd_kib / 1024)) MiB (${max_dockerd_heap:-heap unknown})" \
      "Largest container anonymous memory: $((max_anon_kib / 1024)) MiB at ${max_anon_at}s (${max_anon_processes:-no processes})" \
      >"$summary_file.next"
    # Renamed into place so the kill below never leaves a half-written summary.
    mv -f "$summary_file.next" "$summary_file"

    samples="$((samples + 1))"
    sleep "$interval"
  done
}

oom_kills_before="$(guest_oom_kills)"
sample_memory &
sampler_pid=$!

"$@"
status=$?

kill "$sampler_pid" 2>/dev/null
wait "$sampler_pid" 2>/dev/null
oom_kills_after="$(guest_oom_kills)"
echo "::group::Memory during this step (sampled every ${interval}s from outside the container, one row per $((interval * 5))s)"
cat "$timeline_file"
echo '::endgroup::'
cat "$summary_file"
echo "OOM kills on the runner during this step: $((oom_kills_after - oom_kills_before))"
echo "(Lowest and largest are over the ${interval}s samples, so a brief spike between two samples is not in them.)"
rm -f "$summary_file" "$summary_file.next" "$timeline_file"
exit "$status"
