#!/bin/sh
# Starts the server and the UI from the code in this folder. Closing the FreeMoCap window stops both.
here=$(cd "$(dirname "$0")" && pwd)
server=http://127.0.0.1:53117

# When launched from a Linux file manager without a terminal, open a dedicated terminal window.
if [ -z "$FREEMOCAP_IN_TERMINAL" ] && [ ! -t 0 ] && [ ! -t 1 ] && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
    export FREEMOCAP_IN_TERMINAL=1
    if command -v x-terminal-emulator >/dev/null 2>&1; then
        exec x-terminal-emulator -e sh "$here/run_freemocap.sh"
    elif command -v gnome-terminal >/dev/null 2>&1; then
        exec gnome-terminal -- sh "$here/run_freemocap.sh"
    elif command -v konsole >/dev/null 2>&1; then
        exec konsole -e sh "$here/run_freemocap.sh"
    elif command -v xfce4-terminal >/dev/null 2>&1; then
        exec xfce4-terminal -x sh "$here/run_freemocap.sh"
    elif command -v kitty >/dev/null 2>&1; then
        exec kitty sh "$here/run_freemocap.sh"
    elif command -v alacritty >/dev/null 2>&1; then
        exec alacritty -e sh "$here/run_freemocap.sh"
    elif command -v wezterm >/dev/null 2>&1; then
        exec wezterm start -- sh "$here/run_freemocap.sh"
    elif command -v xterm >/dev/null 2>&1; then
        exec xterm -e sh "$here/run_freemocap.sh"
    fi
fi

# After a click on a file, the PATH may lack what only the user's own shell adds to it, such as nvm.
if [ -z "$FREEMOCAP_OWN_SHELL" ] && ! { command -v uv && command -v npm; } >/dev/null 2>&1; then
    export FREEMOCAP_OWN_SHELL=yes
    exec "${SHELL:-/bin/sh}" -lic 'sh "$0"' "$here/run_freemocap.sh"
fi

finish() {
    status=$?
    trap - EXIT
    if [ -n "$pid" ]; then
        curl --silent --output /dev/null --max-time 30 --request POST "$server/shutdown" || kill "$pid" 2>/dev/null
        wait "$pid" 2>/dev/null
    fi
    if [ "$status" -ne 0 ] && [ -t 0 ]; then
        printf 'Press Enter to close. '
        read -r _
    fi
    exit "$status"
}
pid=
trap finish EXIT
trap 'exit 0' HUP INT TERM

if pgrep -f '/freemocap-ui/node_modules/electron/' >/dev/null 2>&1; then
    echo 'FreeMoCap is already open. Close it first.'
    exit 1
fi

cd "$here" || exit 1
# A worktree has no Python environment of its own and uses that of the main checkout.
main=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null || echo "$here/.git")")
uv run --frozen --project "$main" python -m freemocap &
pid=$!

cd freemocap-ui || exit 1
installed=node_modules/.package-lock.json
if [ ! -e "$installed" ] || [ package-lock.json -nt "$installed" ]; then
    npm install || exit 1
    touch "$installed"
fi
# The UI asks for the microphones only once, when it opens.
until curl --fail --silent --output /dev/null "$server/health"; do
    if ! kill -0 "$pid" 2>/dev/null; then
        wait "$pid"
        status=$?
        pid=
        echo "FreeMoCap server exited before becoming ready (exit code $status)." >&2
        exit "${status:-1}"
    fi
    sleep 1
done
npm run dev
