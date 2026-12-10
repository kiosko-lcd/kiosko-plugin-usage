#!/usr/bin/env bash
# End to end with your real Claude Code transcripts, read only: this plugin
# linked into a sandboxed Kiosko (docs/sandbox.md of Kiosko), a virtual
# 1920×462 bar with the usage rail and the 5-hour blocks. Two phases on the
# same sandbox folder, Kiosko restarted in between:
#
#   1. cold     the first read of the history, then [minutes] (default 6) with the widgets;
#   2. warm     after a restart: the state picked up from the data folder, 3 min.
#
# Every 2 s it looks for ccusage processes (there must be none: the source
# counts by itself). It saves frames, the sources' state, the plugin's state
# size and the CPU and memory of Kiosko in $E2E_OUT (or the sandbox's out/).
# They show your real usage: keep them private.
#
#   scripts/e2e-sandbox.sh <kiosko checkout> <port> [minutes, default 6] [claude dirs…]
#
# Run it under a memory cap:
#   systemd-run --user --scope -q -p MemoryMax=6G -p MemorySwapMax=0 scripts/e2e-sandbox.sh …
set -euo pipefail
[ $# -ge 2 ] || { sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
kiosko="$(cd "$1" && pwd)"; port="$2"; minutes="${3:-6}"; shift 2; [ $# -gt 0 ] && shift
plugin="$(cd "$(dirname "$0")/.." && pwd)"
dirs=("$@"); [ ${#dirs[@]} -gt 0 ] || dirs=("$HOME/.claude")
dirsjson="$(printf '"%s",' "${dirs[@]}")"; dirsjson="[${dirsjson%,}]"
dir="$(mktemp -d "${TMPDIR:-/tmp}/usage-e2e-XXXXXX")"
out="${E2E_OUT:-$dir/out}"; mkdir -p "$out"
cli=(node --conditions=source "$kiosko/packages/server/src/cli.ts")

cat > "$dir/config.json" <<JSON
{
  "version": 1, "locale": "es", "theme": "midnight",
  "sources": { "usage/ccusage": { "mode": "max", "claudeDirs": $dirsjson, "bin": "/nonexistent/ccusage" } },
  "screens": [{
    "id": "bar", "name": "Bar", "enabled": true, "width": 1920, "height": 462, "device": { "driver": "virtual" }, "maxFps": 2,
    "pixelShift": { "enabled": false, "amplitude": 0, "periodMs": 480000 },
    "pages": [{ "id": "usage", "name": "Usage", "enabled": true, "grid": { "cols": 2, "rows": 1, "gap": 8, "padding": 8 }, "tiles": [
      { "id": "t1", "x": 0, "y": 0, "w": 1, "h": 1, "chrome": "card", "widgets": [{ "id": "rail", "type": "usage/rail", "options": {} }] },
      { "id": "t2", "x": 1, "y": 0, "w": 1, "h": 1, "chrome": "card", "widgets": [{ "id": "blocks", "type": "usage/blocks", "options": { "blocks": 24 } }] }
    ] }]
  }]
}
JSON

tree() { local p; echo "$1"; for p in $(pgrep -P "$1" || true); do tree "$p"; done; }
cputicks() { local t=0 p; for p in $(tree "$1"); do t=$((t + $(awk '{ print $14 + $15 }' "/proc/$p/stat" 2>/dev/null || echo 0))); done; echo "$t"; }
rsskb() { local p; for p in $(tree "$1"); do printf '%s %s KB peak %s KB %s\n' "$p" "$(awk '/^VmRSS/ { print $2 }' "/proc/$p/status" 2>/dev/null || echo 0)" "$(awk '/^VmHWM/ { print $2 }' "/proc/$p/status" 2>/dev/null || echo 0)" "$(tr '\0' ' ' < "/proc/$p/cmdline" 2>/dev/null | cut -c1-80)"; done; }

KIOSKO_SANDBOX="$dir" "${cli[@]}" plugins link "$plugin" >/dev/null

phase() { # $1 name, $2 minutes
  /datos/tmp/kiosko-sandbox.sh "$kiosko" "$port" "$dir" -- --config "$dir/config.json" > "$dir/kiosko-$1.log" 2>&1 &
  local pid=$! ccusage=0 n=0
  for _ in $(seq 90); do curl -fsS "http://127.0.0.1:$port/api/version" >/dev/null 2>&1 && break; sleep 1; done
  echo "$1: sandbox $dir (Kiosko pid $pid)"
  local t0 c0 t1 c1 end
  t0=$(date +%s.%N); c0=$(cputicks "$pid")
  end=$(( $(date +%s) + $2 * 60 ))
  while [ "$(date +%s)" -lt "$end" ]; do
    n=$((n + 1))
    if pgrep -x ccusage >/dev/null || pgrep -f 'ccusage-linux|/ccusage ' >/dev/null; then ccusage=$((ccusage + 1)); fi
    [ $((n % 30)) -eq 1 ] && { curl -fsS "http://127.0.0.1:$port/api/screens/bar/frame.png" -o "$out/$1-$n.png" || true; rsskb "$pid" > "$out/$1-rss-$n.txt"; }
    sleep 2
  done
  t1=$(date +%s.%N); c1=$(cputicks "$pid")
  echo "$1: $(echo "($c1 - $c0) / $(getconf CLK_TCK) / ($t1 - $t0) * 100" | bc -l | xargs printf '%.2f')% of one core over $(echo "$t1 - $t0" | bc | xargs printf '%.0f') s; ccusage seen in $ccusage of $n looks" | tee -a "$out/summary.txt"
  rsskb "$pid" | tee "$out/$1-rss.txt"
  curl -fsS "http://127.0.0.1:$port/api/screens/bar/frame.png" -o "$out/$1-last.png" || true
  curl -fsS "http://127.0.0.1:$port/api/state" -o "$out/$1-state.json" || true
  find "$dir" -name 'claude-*.json' -path '*usage*' -exec du -b {} + > "$out/$1-statefiles.txt" 2>/dev/null || true
  find "$dir" -name '*.bin' -path '*usage*' | wc -l >> "$out/$1-statefiles.txt"
  kill "$pid"; wait "$pid" 2>/dev/null || true
  sleep 3
}

phase cold "$minutes"
phase warm 3
grep -iE "usage" "$dir"/kiosko-*.log | tail -40 > "$out/log.txt" || true
echo "frames, state and measures in $out; the sandbox folder $dir (rm -rf it when done)"
