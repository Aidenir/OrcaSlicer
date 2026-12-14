#!/usr/bin/env bash
# Merges an upstream OrcaSlicer ref into the current branch and checks that the web UI still holds:
#   1. merge the ref (stops on a conflict, listing the files);
#   2. build orca-server and the tools, and regenerate everything taken from the desktop: the
#      settings schema, the tab layout, the catalogs, the theme and the icons;
#   3. check the ported files against upstream (upstream_watch.py);
#   4. run the server's tests;
#   5. lint, type-check and test the client, end to end included.
# Steps 2 to 5 all run even when one fails, so one run lists everything to fix; the exit status is
# non-zero when any failed. The merge is left uncommitted when anything fails, for review.
#
# Usage: webui/tools/sync-upstream.sh [--remote URL] [--ref REF] [--build-dir DIR] [--no-merge]
#                                     [--no-build] [--no-client]
#   --remote     upstream repository (default https://github.com/OrcaSlicer/OrcaSlicer.git)
#   --ref        tag or branch to merge (default main)
#   --build-dir  a build tree configured with -DORCA_BUILD_WEBUI=ON -DORCA_BUILD_WEBUI_TESTS=ON
#                (default build); see webui/README.md
#   --no-merge   check the tree as it is
#   --no-build   skip building and the server's tests
#   --no-client  skip the client
set -uo pipefail

remote=https://github.com/OrcaSlicer/OrcaSlicer.git
ref=main
build_dir=build
merge=1
build=1
client=1
config=${CMAKE_BUILD_CONFIG:-Release}

while [ $# -gt 0 ]; do
    case "$1" in
        --remote) remote=$2; shift 2 ;;
        --ref) ref=$2; shift 2 ;;
        --build-dir) build_dir=$2; shift 2 ;;
        --no-merge) merge=0; shift ;;
        --no-build) build=0; shift ;;
        --no-client) client=0; shift ;;
        -h|--help) sed -n '2,/^set /p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
        *) echo "sync-upstream: unknown option $1" >&2; exit 2 ;;
    esac
done

root=$(git rev-parse --show-toplevel) || exit 2
cd "$root" || exit 2
out="$build_dir/webui/sync"
failed=()

step() { echo; echo "== $*"; }
run() {
    # run NAME COMMAND...: runs the command, and records NAME when it fails.
    local name=$1; shift
    if ! "$@"; then
        echo "sync-upstream: $name failed" >&2
        failed+=("$name")
    fi
}

if [ "$merge" = 1 ]; then
    step "Merging $ref from $remote"
    if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
        echo "sync-upstream: the working tree has changes; commit or stash them first" >&2
        exit 2
    fi
    git fetch --no-tags "$remote" "$ref" || exit 2
    if ! git merge --no-commit --no-ff FETCH_HEAD; then
        echo "sync-upstream: the merge has conflicts in:" >&2
        git diff --name-only --diff-filter=U >&2
        echo "Resolve them and run again with --no-merge, or git merge --abort." >&2
        exit 1
    fi
fi

mkdir -p "$out"

if [ "$build" = 1 ]; then
    step "Building orca-server and the tools in $build_dir"
    run build cmake --build "$build_dir" --config "$config" --target orca-server webui_schema_dump \
        webui_config_schema webui_server_tests webui_schema_tests webui_toolpaths_tests
fi

step "Regenerating what the web UI takes from the desktop (into $out)"
run "tab layout" python3 webui/tools/tab_layout_extract.py --output "$out/tab-layout.json"
run catalogs python3 webui/tools/po2json.py --output "$out/locales"
run theme python3 webui/tools/theme_extract.py --output "$out/tokens.gen.css"
run icons python3 webui/tools/icons_build.py --icons "$out/icons" --module "$out/icons.gen.ts"

step "Checking the ported files against upstream"
run "upstream watch" python3 webui/tools/upstream_watch.py check

step "Testing the tools"
run "tool tests" python3 -m unittest discover -s webui/tools/tests

if [ "$build" = 1 ]; then
    step "Testing the server"
    run "server tests" ctest --test-dir "$build_dir/webui" -C "$config" --output-on-failure
fi

if [ "$client" = 1 ]; then
    step "Testing the client"
    (
        cd webui/client || exit 1
        run install npm ci
        run "client generate" npm run generate
        run "client lint" npm run lint
        run "client types" npm run typecheck
        run "client unit tests" npm test
        run "client end-to-end tests" npm run e2e
        [ ${#failed[@]} -eq 0 ]
    ) || failed+=("client")
fi

echo
if [ ${#failed[@]} -gt 0 ]; then
    printf 'sync-upstream: failed: %s\n' "${failed[@]}" >&2
    [ "$merge" = 1 ] && echo "The merge is left uncommitted for review." >&2
    exit 1
fi
if [ "$merge" = 1 ] && git rev-parse -q --verify MERGE_HEAD >/dev/null; then
    git commit --no-edit -m "Merge $ref from upstream" || exit 1
fi
echo "sync-upstream: done"
