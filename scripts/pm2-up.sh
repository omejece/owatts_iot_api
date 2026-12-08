#!/usr/bin/env bash
# Restart a Node app in pm2, or start it if pm2 doesn't have it (e.g. it was deleted
# from the pm2 list), then check that it is online. Used by the deploy workflow.
#
#   bash scripts/pm2-up.sh <script> [name] [--optional] [--if-down]
#
#   <script>    the app's entry file, e.g. app.js (relative to the current folder, or absolute)
#   [name]      pm2 name to use when it has to be started (default: file name without .js)
#   --optional  only restart it if pm2 already runs it; never start it
#   --if-down   leave it alone if it is already online; only restart a stopped or errored
#               app, or start a missing one (used by scripts/pm2-watchdog.sh)
#
# The process is found by its script path, not its name, so it works whatever name
# it was started under, and never starts a second copy of a running app.
set -euo pipefail

script=""; name=""; optional="no"; if_down="no"
for arg in "$@"; do
  case "$arg" in
    --optional) optional="yes" ;;
    --if-down)  if_down="yes" ;;
    *) if [ -z "$script" ]; then script="$arg"; elif [ -z "$name" ]; then name="$arg"; fi ;;
  esac
done
[ -n "$script" ] || { echo "usage: pm2-up.sh <script> [name] [--optional] [--if-down]" >&2; exit 2; }
name="${name:-$(basename "$script" .js)}"

full="$(cd "$(dirname "$script")" && pwd)/$(basename "$script")"
if [ ! -f "$full" ]; then
  echo "pm2-up: $full not found" >&2
  exit 1
fi

# Prints "<pm_id> <status>" of the pm2 process running $full, or nothing.
pm2_find() {
  pm2 jlist 2>/dev/null | node -e '
    const fs = require("fs");
    const real = (p) => { try { return fs.realpathSync(p); } catch (e) { return p; } };
    const want = real(process.argv[1]);
    let s = "";
    process.stdin.on("data", (d) => (s += d)).on("end", () => {
      let list = [];
      try { list = JSON.parse(s.slice(s.indexOf("["))); } catch (e) {}
      const p = list.find((x) => x.pm2_env && x.pm2_env.pm_exec_path && real(x.pm2_env.pm_exec_path) === want);
      if (p) process.stdout.write(p.pm_id + " " + p.pm2_env.status);
    });' "$full"
}

found="$(pm2_find)"
if [ "$if_down" = "yes" ] && [ -n "$found" ] && [ "${found#* }" = "online" ]; then
  exit 0 # already running: nothing to do
fi
if [ -n "$found" ]; then
  id="${found%% *}"
  echo "pm2-up: restarting $script (pm2 id $id, was ${found#* })"
  pm2 restart "$id" --update-env
elif [ "$optional" = "yes" ]; then
  [ "$if_down" = "yes" ] && exit 0 # watchdog: an optional app that was never in pm2 is not "down"
  echo "pm2-up: $script is not managed by pm2; skipped (restart it manually if it runs another way)"
  exit 0
else
  echo "pm2-up: $script is not in the pm2 list; starting it as \"$name\""
  pm2 start "$full" --name "$name" --cwd "$(dirname "$full")"
fi

# A crash on start shows up as "errored", or as a process that keeps restarting.
sleep "${PM2_UP_WAIT:-5}"
found="$(pm2_find)"
status="${found#* }"
id="${found%% *}"
if [ -z "$found" ] || [ "$status" != "online" ]; then
  echo "pm2-up: $script is \"${status:-missing}\" after (re)start. Last log lines:" >&2
  [ -n "$found" ] && pm2 logs "$id" --lines 30 --nostream >&2 || true
  exit 1
fi
echo "pm2-up: $script is online (pm2 id $id)"
