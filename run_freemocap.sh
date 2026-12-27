#!/bin/sh
# Starts the server and the UI from the code in this folder. Closing the FreeMoCap window stops both.
here=$(cd "$(dirname "$0")" && pwd)
server=http://127.0.0.1:53117

# After a click on a file, the PATH may lack what only the user's own shell adds to it, such as nvm.
if [ -z "$FREEMOCAP_OWN_SHELL" ] && ! { command -v uv && command -v npm; } >/dev/null; then
    export FREEMOCAP_OWN_SHELL=yes
    exec "${SHELL:-/bin/sh}" -lic 'sh "$0"' "$here/run_freemocap.sh"
fi

finish() {
    status=$?
    trap - EXIT
    if [ -n "$pid" ]; then
        curl --silent --output /dev/null --max-time 30 --request POST "$server/shutdown" || kill "$pid" 2>/dev/null
        wait "$pid"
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

if pgrep -f '/freemocap-ui/node_modules/electron/' >/dev/null; then
    echo 'FreeMoCap is already open. Close it first.'
    exit 1
fi

cd "$here" || exit 1
# A worktree has no Python environment of its own and uses that of the main checkout.
main=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null || echo "$here/.git")")
uv run --project "$main" python -m freemocap &
pid=$!

cd freemocap-ui || exit 1
installed=node_modules/.package-lock.json
if [ ! -e "$installed" ] || [ package-lock.json -nt "$installed" ]; then
    npm install || exit 1
    touch "$installed"
fi
# The UI asks for the microphones only once, when it opens.
until curl --silent --output /dev/null "$server/health"; do
    kill -0 "$pid" 2>/dev/null || exit 1
    sleep 1
done
npm run dev
