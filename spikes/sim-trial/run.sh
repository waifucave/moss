#!/usr/bin/env bash
# Trial of idb and baguette on a GitHub-hosted Mac runner. Refuses to run anywhere else.
# Output: ROW lines in the job log (grep ROW). A failing tool prints ROW ... FAIL and the script goes on.
set -u
[ "${GITHUB_ACTIONS:-}" = "true" ] && [ "${RUNNER_ENVIRONMENT:-}" = "github-hosted" ] || { echo "refusing: not a GitHub-hosted runner"; exit 2; }
HERE="$(cd "$(dirname "$0")" && pwd)"
PY="$HERE/tools.py"
IMAGE="${1:-unknown}"
WHICH="${2:-newest}"   # newest | oldest installed iOS runtime
WORK="${RUNNER_TEMP:-/tmp}/simtrial"
mkdir -p "$WORK/bin"
export PATH="$WORK/bin:$PATH"
STREAM_SECS=10
BAGUETTE_VERSION=v0.5.9
IDB_VERSION=1.8.0

row() { echo "ROW image=$IMAGE $*"; }
log() { echo "--- $*"; }

# ---- 1. wait for the starved start (simulator services) to settle ----
load1() { sysctl -n vm.loadavg | tr -d '{}' | awk '{print $1}'; }
log "load at start: $(load1) (cores: $(sysctl -n hw.ncpu))"
START_LOAD="$(load1)"
waited=0
while [ "$waited" -lt 480 ] && awk "BEGIN{exit !($(load1) > 2.0)}"; do sleep 10; waited=$((waited+10)); done
row step=load_wait start_load="$START_LOAD" waited_s=$waited end_load="$(load1)"

ANIM_URL='data:text/html,<body style=margin:0><script>function f(t){document.body.style.background="hsl("+((t/4)%25360)+",90%25,50%25)";requestAnimationFrame(f)}f(0)</script>'
log "system"
sw_vers; xcode-select -p; xcodebuild -version
xcrun simctl list runtimes

# ---- 2. install ----
IDB_OK=0; BAG_OK=0
install_idb() {
  # the Homebrew tap lags (1.7.8) and PyPI has no 1.8.0: take both from the v1.8.0 release, companion checked against its published sha256
  local d="$WORK/idb-dl"; rm -rf "$d"; mkdir -p "$d"
  gh release download "v$IDB_VERSION" --repo meta/idb -p idb-companion.macos-arm64.tar.gz -p idb-companion.macos-arm64.tar.gz.sha256 -p "fb_idb-$IDB_VERSION-py3-none-any.whl" -D "$d" || return 1
  local want got
  want="$(awk '{print $1}' "$d/idb-companion.macos-arm64.tar.gz.sha256")"
  got="$(shasum -a 256 "$d/idb-companion.macos-arm64.tar.gz" | awk '{print $1}')"
  echo "checksum published=$want computed=$got"
  [ -n "$want" ] && [ "$want" = "$got" ] || { echo "checksum mismatch"; return 1; }
  mkdir -p "$WORK/idbc" && tar -xzf "$d/idb-companion.macos-arm64.tar.gz" -C "$WORK/idbc" || return 1
  local c; c="$(find "$WORK/idbc" -type f -name idb_companion | head -1)"
  [ -n "$c" ] || { echo "no idb_companion in the archive"; find "$WORK/idbc" -maxdepth 3 | head -30; return 1; }
  export PATH="$(dirname "$c"):$PATH"
  local py=python3
  for p in python3.13 python3.12 python3.14; do command -v "$p" >/dev/null && { py="$p"; break; }; done
  "$py" -m venv "$WORK/idbvenv" && "$WORK/idbvenv/bin/pip" install --quiet "$d/fb_idb-$IDB_VERSION-py3-none-any.whl" || return 1
  ln -sf "$WORK/idbvenv/bin/idb" "$WORK/bin/idb"
  "$WORK/idbvenv/bin/pip" show fb-idb | grep -i '^version'
}
install_baguette() {
  local d="$WORK/baguette-dl"; rm -rf "$d"; mkdir -p "$d"
  gh release download "$BAGUETTE_VERSION" --repo tddworks/baguette -p "baguette_${BAGUETTE_VERSION}_macOS_arm64.tar.gz" -p "baguette_${BAGUETTE_VERSION}_checksums.txt" -D "$d" || return 1
  local want got
  want="$(awk '/macOS_arm64.tar.gz/{print $1}' "$d/baguette_${BAGUETTE_VERSION}_checksums.txt")"
  got="$(shasum -a 256 "$d/baguette_${BAGUETTE_VERSION}_macOS_arm64.tar.gz" | awk '{print $1}')"
  echo "checksum published=$want computed=$got"
  [ -n "$want" ] && [ "$want" = "$got" ] || { echo "checksum mismatch"; return 1; }
  tar -xzf "$d/baguette_${BAGUETTE_VERSION}_macOS_arm64.tar.gz" -C "$d" || return 1
  # the archive holds Baguette (capital B) beside its resource bundle and a dylib: keep them together and put the folder on PATH (APFS is case-insensitive)
  local b; b="$(find "$d" -type f -name Baguette | head -1)"
  [ -n "$b" ] || { echo "no Baguette binary in the archive"; return 1; }
  chmod +x "$b"; export PATH="$(dirname "$b"):$PATH"
  baguette --version || true
}
log "install idb"; install_idb && IDB_OK=1 || echo "idb install failed"
log "install baguette"; install_baguette && BAG_OK=1 || echo "baguette install failed"
row step=versions idb_companion="$(idb_companion --version 2>&1 | head -1)" idb_client="$(idb --version 2>&1 | head -1)" baguette="$(baguette --version 2>&1 | head -1)" xcode="$(xcodebuild -version | tr '\n' ' ')"

# ---- 3. pick runtimes: newest and oldest iOS runtime installed ----
RUNTIMES="$(xcrun simctl list runtimes -j | python3 -I -c '
import json,sys
rs=[r for r in json.load(sys.stdin)["runtimes"] if r.get("isAvailable") and r["identifier"].startswith("com.apple.CoreSimulator.SimRuntime.iOS")]
rs.sort(key=lambda r:[int(x) for x in r["version"].split(".")])
if rs:
    r = rs[0] if sys.argv[1]=="oldest" else rs[-1]
    print(r["identifier"]+"|"+r["version"])
' "$WHICH")"
echo "runtimes under test: $RUNTIMES"
[ -n "$RUNTIMES" ] || { row step=runtimes FAIL reason="no iOS runtime"; exit 1; }

pick_device() { # $1 runtime id -> "udid|name"
  xcrun simctl list devices available -j | python3 -I -c '
import json,sys
rt=sys.argv[1]
ds=json.load(sys.stdin)["devices"].get(rt,[])
ph=[d for d in ds if d["name"].startswith("iPhone")]
pick=[d for d in ph if d["name"] in ("iPhone 17","iPhone 16")] or [d for d in ph if "Pro" in d["name"] and "Max" not in d["name"]] or ph
if pick: print(pick[0]["udid"]+"|"+pick[0]["name"])
' "$1"
}

shot() { xcrun simctl io "$1" screenshot --type=png "$2" >/dev/null 2>&1; }
hash_of() { shasum -a 256 "$1" | awk '{print $1}'; }

# ---- per-tool primitives ----
T_UDID=""; T_W=0; T_H=0
t_describe() { # out file
  case "$TOOL" in
    idb) python3 "$PY" run 20 idb ui describe-all --udid "$T_UDID" --json > "$1" 2>"$1.err" || python3 "$PY" run 20 idb ui describe-all --udid "$T_UDID" > "$1" 2>>"$1.err" ;;
    baguette) python3 "$PY" run 20 baguette describe-ui --udid "$T_UDID" > "$1" 2>"$1.err" ;;
  esac
}
t_tap() {
  case "$TOOL" in
    idb) python3 "$PY" run 30 idb ui tap "$1" "$2" --udid "$T_UDID" ;;
    baguette) python3 "$PY" run 30 baguette tap --udid "$T_UDID" --x "$1" --y "$2" --width "$T_W" --height "$T_H" ;;
  esac
}
t_text() {
  case "$TOOL" in
    idb) python3 "$PY" run 30 idb ui text "$1" --udid "$T_UDID" ;;
    baguette) python3 "$PY" run 30 baguette type --udid "$T_UDID" --text "$1" ;;
  esac
}
t_stream_cmd() { # $1 format -> prints argv for tools.py
  case "$TOOL" in
    idb) echo "idb video-stream --udid $T_UDID --format $1" ;;
    baguette) echo "baguette stream --udid $T_UDID --format $1 --fps 60" ;;
  esac
}

launch_settings() { xcrun simctl terminate "$T_UDID" com.apple.Preferences >/dev/null 2>&1; xcrun simctl launch "$T_UDID" com.apple.Preferences >/dev/null 2>&1; sleep 3; }

# tap the AX element named $1; sets TAP_SRC=ax|none
tap_label() {
  local f="$WORK/ax-$TOOL.json" xy; TAP_XY=""
  local label="$1" try
  for try in 1 2 3; do
    t_describe "$f"
    if xy="$(python3 "$PY" find "$f" "$label" 2>/dev/null)"; then
      TAP_XY="$xy"; set -- $xy; t_tap "$1" "$2"; return 0
    fi
    sleep 5
  done
  set -- "$label"
  echo "no element '$1' found in $TOOL's tree; first 600 bytes of it and of its stderr:"; head -c 600 "$f"; echo; head -c 400 "$f.err"; echo
  return 1
}

run_tool() { # $1 tool, $2 runtime id|version
  TOOL="$1"; local rt="${2%%|*}" ver="${2##*|}" os="iOS-${2##*|}" dv name
  dv="$(pick_device "$rt")"; T_UDID="${dv%%|*}"; name="${dv##*|}"
  local base="tool=$TOOL os=$os device=\"$name\""
  [ -n "$T_UDID" ] || { row $base FAIL reason="no iPhone simulator for this runtime"; return; }
  xcrun simctl shutdown "$T_UDID" >/dev/null 2>&1; [ "$TOOL" = idb ] && xcrun simctl erase "$T_UDID" >/dev/null 2>&1
  local t0=$SECONDS
  xcrun simctl boot "$T_UDID" && python3 "$PY" run 240 xcrun simctl bootstatus "$T_UDID" -b >/dev/null 2>&1 \
    || { row $base FAIL reason="boot failed"; return; }
  row $base step=boot boot_s=$((SECONDS-t0))
  row $base step=device_hub_key value="$(xcrun simctl spawn "$T_UDID" notifyutil -g com.apple.coredevice.dtuhidd.active 2>&1 | tr '\n' ' ')"
  xcrun simctl status_bar "$T_UDID" override --time 9:41 >/dev/null 2>&1
  launch_settings
  shot "$T_UDID" "$WORK/s0.png" || { row $base FAIL reason="simctl screenshot failed"; return; }
  local px py; read px py < <(python3 "$PY" pngsize "$WORK/s0.png")
  T_W=$((px/3)); T_H=$((py/3))   # iPhone 17 class screens are 3x
  row $base step=screen px="${px}x${py}" points="${T_W}x${T_H}"
  [ "$TOOL" = idb ] && { idb_companion --udid "$T_UDID" --grpc-port 10880 >"$WORK/companion.log" 2>&1 & COMP=$!; sleep 4; idb connect localhost 10880 >/dev/null 2>&1 || echo "idb connect failed"; }

  # streams, with the screen kept moving (appearance toggled every second) so a change-driven stream has something to send
  local fmts; [ "$TOOL" = idb ] && fmts="mjpeg h264" || fmts="mjpeg avcc"
  local f cmdline res
  for f in $fmts; do
    xcrun simctl openurl "$T_UDID" "$ANIM_URL" >/dev/null 2>&1; sleep 4
    local TOG=0
    local pf=$f; [ "$f" = avcc ] && pf=avcc
    cmdline="$(t_stream_cmd "$f")"
    res="$(python3 "$PY" stream "$pf" $STREAM_SECS "$WORK/stream.err" $cmdline 2>&1 | tail -1)"
    row $base stream_format=$f activity=safari_raf_color_page $res
    if [ "$TOOL" = baguette ]; then
      case "$res" in frames_10s=0*)
        python3 "$PY" run 30 baguette screenshot --udid "$T_UDID" --output "$WORK/bshot.jpg" >/dev/null 2>&1; row $base step=baguette_screenshot_diag ok=$([ -s "$WORK/bshot.jpg" ] && echo true || echo false)
        res="$(python3 "$PY" stream $f 5 "$WORK/stream2.err" baguette stream --udid "$T_UDID" --format $f --fps 30 --scale 2 2>&1 | tail -1)"; row $base stream_format=$f variant=fps30_scale2 $res;;
      esac
    fi
    case "$res" in frames_10s=0*) echo "stream stderr:"; head -c 600 "$WORK/stream.err"; echo;; esac
    xcrun simctl terminate "$T_UDID" com.apple.mobilesafari >/dev/null 2>&1
    sleep 1
  done

  # text: focus Settings' search field, type, compare
  launch_settings
  if tap_label Search >/dev/null 2>&1; then
    sleep 2; shot "$T_UDID" "$WORK/before.png"; t_text "hello" >/dev/null 2>&1; sleep 2; shot "$T_UDID" "$WORK/after.png"
    c=false; [ "$(hash_of "$WORK/before.png")" != "$(hash_of "$WORK/after.png")" ] && c=true
    row $base step=text text_changed=$c
  else
    row $base step=text text_changed=n/a reason="search field not found in the tool's tree"
  fi

  # tap
  launch_settings
  shot "$T_UDID" "$WORK/before.png"; local h0; h0="$(hash_of "$WORK/before.png")"
  local tapped=ax
  if tap_label General; then :; else
    tapped=none
  fi
  sleep 2; shot "$T_UDID" "$WORK/after.png"; local h1; h1="$(hash_of "$WORK/after.png")"
  local changed=false; [ "$h0" != "$h1" ] && changed=true
  row $base step=tap target=General target_src=$tapped xy="${TAP_XY:-none}" tap_changed=$changed

  # a sweep when the AX route found nothing or did nothing, so a dead input path is told from a failed lookup
  if [ "$changed" = false ]; then
    launch_settings; shot "$T_UDID" "$WORK/before.png"; h0="$(hash_of "$WORK/before.png")"
    local yy sc=false
    for yy in 28 36 44 52; do
      t_tap "$((T_W/2))" "$((T_H*yy/100))" >/dev/null 2>&1; sleep 2
      shot "$T_UDID" "$WORK/after.png"; [ "$(hash_of "$WORK/after.png")" != "$h0" ] && { sc=true; break; }
    done
    row $base step=tap_sweep tap_changed=$sc
    if [ "$sc" = false ] && [ "$TOOL" = baguette ]; then
      python3 "$PY" run 60 baguette heal --udid "$T_UDID" >/dev/null 2>&1
      launch_settings; shot "$T_UDID" "$WORK/before.png"; h0="$(hash_of "$WORK/before.png")"
      tap_label General >/dev/null 2>&1; sleep 2; shot "$T_UDID" "$WORK/after.png"
      c=false; [ "$(hash_of "$WORK/after.png")" != "$h0" ] && c=true
      row $base step=tap_after_heal tap_changed=$c
    fi
  fi

  [ "$TOOL" = idb ] && { kill "$COMP" 2>/dev/null; wait "$COMP" 2>/dev/null; }
  xcrun simctl shutdown "$T_UDID" >/dev/null 2>&1
}

for rtv in $RUNTIMES; do
  if [ "$IDB_OK" = 1 ]; then run_tool idb "$rtv"; else row tool=idb os="iOS-${rtv##*|}" FAIL reason="install failed"; fi
  if [ "$BAG_OK" = 1 ]; then run_tool baguette "$rtv"; else row tool=baguette os="iOS-${rtv##*|}" FAIL reason="install failed"; fi
done
echo "done"
