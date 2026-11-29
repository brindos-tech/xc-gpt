#!/usr/bin/env bash
# Replace the orphan `wx-data` branch with a directory of files (the forecast run), carrying over named files this run
# did not produce (NOTAMs, and TFRs if this run's fetch failed) from the branch as it is at that moment.
# The push only replaces the branch if it is still the commit we copied from (--force-with-lease); if another job
# published meanwhile, we read the branch again, so its newer files are carried over rather than overwritten.
# (An overwritten NOTAM file would make the next NOTAM run think a day had passed and pull again, beyond the FAA's
# one bulk pull a day.)
# usage: scripts/publish-wx-dir.sh <dir> <commit message> <carried file>... (remote: $REMOTE, default origin)
set -u
dir="$1"; msg="$2"; shift 2
remote="${REMOTE:-origin}"
src="$(mktemp -d)"; cp -r "$dir"/. "$src"/
git config user.name "xc-gpt-bot"
git config user.email "actions@users.noreply.github.com"
for attempt in 1 2 3 4 5; do
  git checkout -q --detach 2>/dev/null || true
  git branch -D wx-data-tmp >/dev/null 2>&1 || true
  stage="$(mktemp -d)"; cp -r "$src"/. "$stage"/
  if git fetch -q --depth=1 "$remote" wx-data 2>/dev/null; then
    base="$(git rev-parse FETCH_HEAD)"; lease="--force-with-lease=wx-data:$base"
    for f in "$@"; do
      # carry the published copy only when this run made none; drop an empty file left by a failed `git show`
      if [ ! -f "$stage/$f" ] && git show "$base:wx/$f" > "$stage/$f" 2>/dev/null; then echo "kept the published $f"; fi
      if [ -f "$stage/$f" ] && [ ! -s "$stage/$f" ]; then rm -f -- "${stage:?}/$f"; fi
    done
  else
    lease=""
  fi
  git checkout -q --orphan wx-data-tmp
  git rm -rfq --cached . >/dev/null 2>&1 || true
  rm -rf wx && mkdir wx && cp -r "$stage"/. wx/
  git add -f wx
  git commit -q -m "$msg"
  if git push -q $lease "$remote" HEAD:wx-data; then echo "published wx/ ($(du -sh wx | cut -f1), attempt $attempt)"; exit 0; fi
  echo "the branch changed while publishing (another job); reading it again ($attempt)"; sleep $((attempt * 3))
done
echo "could not publish wx/" >&2
exit 1
