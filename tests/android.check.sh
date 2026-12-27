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

reach() { # scroll down until an element is well on the screen, then tap it
  local box
  for _ in $(seq 12); do
    box=$(screen | grep -oE "<node[^>]*(text|content-desc)=\"$1[^>]*" | head -1 | grep -oE 'bounds="[^"]*"' | grep -oE '[0-9]+' | xargs)
    if [ -n "$box" ]; then
      set -- "$1" $box
      if [ $(($5 - $3)) -gt 30 ] && [ "$5" -lt $((height - 150)) ]; then adb shell input tap $((($2 + $4) / 2)) $((($3 + $5) / 2)); return 0; fi
    fi
    adb shell input swipe $((width / 2)) $((height * 7 / 10)) $((width / 2)) $((height * 4 / 10)) 400; sleep 1
  done
  adb exec-out screencap -p > "$out/android-failed.png"; echo "cannot reach: $1"; return 1
}
size=$(adb shell wm size | grep -oE '[0-9]+x[0-9]+' | tail -1); width=${size%x*}; height=${size#*x}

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
# the screenshot from above, chosen in the phone's own file picker, is read as a board
adb push "$out/android.png" /sdcard/Download/board-shot.png
adb shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Download/board-shot.png > /dev/null
reach "read picture"
find_text "read a board picture"
reach "Choose File" || reach "screenshot"
find_text "board-shot"
tap "board-shot"
find_text "board found"
find_text "16 on the board"
adb exec-out screencap -p > "$out/android-picture.png"
reach "analyse"
find_text "winning chances"
adb exec-out screencap -p > "$out/android-picture-after.png"
echo "android app: ok"
