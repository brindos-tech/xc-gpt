#!/usr/bin/env bash
# Start the forecast or NOTAM build when its published file is overdue. Run from the TFR workflow, which an outside
# timer starts every 15 minutes: GitHub's own schedules are best-effort and have gone 9 to 14 hours without running,
# and a failed build would otherwise wait that long for its next try.
# A build is started only when nothing of that workflow is running or queued and the last one began long enough ago,
# so a build that keeps failing (an outage) is retried at a steady pace instead of every 15 minutes.
# Needs GH_TOKEN (actions: write) and the wx-data branch fetched into FETCH_HEAD.
set -u
now=$(date -u +%s)

# usage: start_if_overdue <workflow file> <file on wx-data> <time field> <max age s> <min gap between starts s>
start_if_overdue() {
  local wf="$1" file="$2" field="$3" max_age="$4" min_gap="$5"
  local built age last status created
  built="$(git show "FETCH_HEAD:wx/$file" 2>/dev/null | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{console.log(JSON.parse(s)['$field']||'')}catch{console.log('')}})")"
  if [ -n "$built" ]; then age=$(( now - $(date -u -d "$built" +%s) )); else age=999999; fi
  if [ "$age" -lt "$max_age" ]; then echo "$file: $((age / 60)) min old, fine"; return; fi
  last="$(gh run list --workflow "$wf" --limit 1 --json status,createdAt --jq '.[0] | "\(.status) \(.createdAt)"' 2>/dev/null)"
  status="${last%% *}"; created="${last#* }"
  if [ "$status" = "in_progress" ] || [ "$status" = "queued" ] || [ "$status" = "waiting" ] || [ "$status" = "pending" ]; then
    echo "$file: $((age / 3600)) h old; $wf is already $status"; return
  fi
  if [ -n "$created" ] && [ "$created" != "null" ] && [ $(( now - $(date -u -d "$created" +%s) )) -lt "$min_gap" ]; then
    echo "$file: $((age / 3600)) h old; $wf last started $created, waiting before another try"; return
  fi
  echo "$file: $((age / 3600)) h old; starting $wf"
  gh workflow run "$wf" --ref "${DEFAULT_BRANCH:-main}" || echo "::warning::could not start $wf"
}

start_if_overdue refresh-wx.yml index.json generatedAt 32400 3600       # forecast: 9 h old; at most one try an hour
start_if_overdue refresh-notams.yml notams.json builtAt 86400 7200      # NOTAMs: a day old (one bulk pull a day); a try every 2 h
