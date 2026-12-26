#!/bin/bash
# Installs the release APK on a running emulator or phone and uses it: bash tests/android.check.sh APP.apk
set -eu
app=io.github.sankilsudrik.chesspredictor
out=${SHOTS:-.}

screen() { adb exec-out uiautomator dump /dev/tty 2>/dev/null || true; }
find_text() { # wait until a text is on the screen
  for _ in $(seq 40); do screen | grep -q -- "$1" && return 0; sleep 1; done
  adb exec-out screencap -p > "$out/android-failed.png"; adb logcat -d | grep -iE "chromium|chesspredictor|AndroidRuntime" | tail -40
  echo "not on the screen: $1"; return 1
}
tap() { # tap the middle of the first element whose description starts with $1
  local box
  box=$(screen | grep -oE "<node[^>]*(text|content-desc)=\"$1[^>]*" | head -1 | grep -oE 'bounds="[^"]*"' | grep -oE '[0-9]+' | xargs)
  [ -n "$box" ] || { echo "cannot tap: $1"; return 1; }
  set -- $box; adb shell input tap $((($1 + $3) / 2)) $((($2 + $4) / 2))
}

adb install -r "$1"
adb shell am start -W -n $app/.MainActivity
find_text "active: EloSight"
for m in e2,e4 e7,e5 g1,f3 b8,c6 f1,b5 a7,a6 b5,a4 g8,f6; do tap "${m%,*}, "; sleep 1; tap "${m#*,}, "; sleep 1; done
find_text "play d3"
adb exec-out screencap -p > "$out/android.png"
# closed completely and opened again: the game is still there
adb shell am force-stop $app
adb shell am start -W -n $app/.MainActivity
find_text "play d3"
echo "android app: ok"
