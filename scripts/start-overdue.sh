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

# The forecast reaches the site only when the site deploys. If a build published but its deploy failed (a flaky test),
# the branch is fresh and the site is not: redeploy (at most once every 45 minutes, never while one is running).
site="${SITE_URL:-https://xcscanner.com}"
site_gen="$(curl -fsS --max-time 20 "$site/data/generated/wx/index.json?t=$now" 2>/dev/null | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{console.log(JSON.parse(s).generatedAt||'')}catch{console.log('')}})")"
pub_gen="$(git show FETCH_HEAD:wx/index.json 2>/dev/null | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{console.log(JSON.parse(s).generatedAt||'')}catch{console.log('')}})")"
if [ -n "$site_gen" ] && [ -n "$pub_gen" ] && [ $(( $(date -u -d "$pub_gen" +%s) - $(date -u -d "$site_gen" +%s) )) -gt 1800 ]; then
  echo "site forecast $site_gen is behind the published $pub_gen"
  start_if_overdue_deploy() {
    local last status created
    last="$(gh run list --workflow deploy-pages.yml --limit 1 --json status,createdAt --jq '.[0] | "\(.status) \(.createdAt)"' 2>/dev/null)"
    status="${last%% *}"; created="${last#* }"
    case "$status" in in_progress|queued|waiting|pending) echo "a deploy is already $status"; return;; esac
    if [ -n "$created" ] && [ "$created" != "null" ] && [ $(( now - $(date -u -d "$created" +%s) )) -lt 2700 ]; then echo "last deploy started $created, waiting"; return; fi
    echo "starting deploy-pages.yml"
    gh workflow run deploy-pages.yml --ref "${DEFAULT_BRANCH:-main}" || echo "::warning::could not start the deploy"
  }
  start_if_overdue_deploy
else
  echo "site forecast: ${site_gen:-unreadable} (published ${pub_gen:-none})"
fi

# Tell the owner when data stays old despite the retries above: one open GitHub issue (GitHub e-mails about it), named
# for what is stale, closed again when everything is fresh. The limits match the site's stale-data banner.
alert_age() { # <file on wx-data> <field> -> hours old, or 999
  local t; t="$(git show "FETCH_HEAD:wx/$1" 2>/dev/null | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{console.log(JSON.parse(s)['$2']||'')}catch{console.log('')}})")"
  if [ -n "$t" ]; then echo $(( (now - $(date -u -d "$t" +%s)) / 3600 )); else echo 999; fi
}
stale=""
fc_h=$(alert_age index.json generatedAt); [ "$fc_h" -ge 18 ] && stale="$stale forecast ${fc_h}h,"
nt_h=$(alert_age notams.json builtAt); [ "$nt_h" -ge 30 ] && stale="$stale NOTAMs ${nt_h}h,"
tf_h=$(alert_age tfr.json builtAt); [ "$tf_h" -ge 4 ] && stale="$stale TFRs ${tf_h}h,"
if [ -n "$site_gen" ]; then st_h=$(( (now - $(date -u -d "$site_gen" +%s)) / 3600 )); [ "$st_h" -ge 18 ] && stale="$stale site forecast ${st_h}h,"; fi
open_issue="$(gh issue list --label stale-data --state open --limit 1 --json number --jq '.[0].number' 2>/dev/null)"
if [ -n "$stale" ]; then
  stale="${stale%,}"
  echo "stale:$stale"
  if [ -z "$open_issue" ]; then
    gh label create stale-data --color d93f0b --description "A data file stopped refreshing" >/dev/null 2>&1 || true
    gh issue create --label stale-data --title "Stale data on the site:$stale" --body "The automatic refresh has not caught up:$stale old (limits: forecast 18 h, NOTAMs 30 h, TFRs 4 h).

The jobs keep retrying on their own (forecast once an hour, NOTAMs every 2 hours). Check the latest runs of **Refresh weather**, **Refresh NOTAMs** and **Refresh TFRs** in the Actions tab for the error. This issue closes itself once everything is fresh again." >/dev/null && echo "opened a stale-data issue" || echo "::warning::could not open the stale-data issue"
  fi
elif [ -n "$open_issue" ]; then
  gh issue close "$open_issue" --comment "Everything is fresh again." >/dev/null && echo "closed stale-data issue #$open_issue"
fi
