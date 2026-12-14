#!/usr/bin/env bash
# Builds orca-server and its tests on a Linux machine that cannot build OrcaSlicer's dependencies
# itself (no access to every dependency's download site), with the dependencies CI publishes as a
# GitHub release (webui-deps.yml). Later runs are incremental.
#
#   webui/tools/local_build.sh            # fetch the dependencies once, configure, build, test
#   webui/tools/local_build.sh --no-test  # build only
#   webui/tools/local_build.sh <targets>  # build only these targets (then runs no tests)
#   webui/tools/local_build.sh --deps-only  # only fetch the dependencies (a setup script's step)
#
# Needs curl, python3, zstd, clang, ninja and CMake 4 (Ubuntu 24.04's 3.28 does not find the
# dependencies' Boost: pip install "cmake~=4.3.0"); the system packages build_linux.sh -u installs.
# gh, signed in, is used instead of curl when the repository is private.
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
repo=${ORCA_WEBUI_REPO:-$(git remote get-url origin | sed -E 's#.*[:/]([^/]+/[^/]+)$#\1#; s#\.git$##')}
build=${ORCA_WEBUI_BUILD_DIR:-build-webui}

run_tests=1
deps_only=0
targets=()
for arg in "$@"; do
    case $arg in
    --no-test) run_tests=0 ;;
    --deps-only) deps_only=1 ;;
    *) targets+=("$arg"); run_tests=0 ;;
    esac
done
if [ ${#targets[@]} -eq 0 ]; then
    targets=(orca-server webui_schema_dump webui_toolpath_dump
        webui_server_tests webui_schema_tests webui_toolpaths_tests webui_toolpath_export_tests
        webui_presets_tests webui_project_tests)
fi

# The newest published dependencies. CI tags them by a hash of deps/, which only GitHub computes, so
# a deps/ change shows as an older release here: rebuild after CI has published the new one.
if [ ! -d deps/build/OrcaSlicer_dep ]; then
    # The GitHub REST API: through gh when it is signed in, else anonymously (a public repository).
    github() {
        if gh auth token >/dev/null 2>&1; then gh api "$@"; else curl -fsSL "https://api.github.com/${@: -1}"; fi
    }
    read -r tag url < <(github "repos/$repo/releases?per_page=100" | python3 -c '
import json, sys
releases = [r for r in json.load(sys.stdin) if r["tag_name"].startswith("webui-deps-linux-")]
for r in sorted(releases, key=lambda r: r["created_at"])[-1:]:
    for a in r["assets"]:
        if a["name"] == "OrcaSlicer_dep-linux-x64.tar.zst":
            print(r["tag_name"], a["url"])
') || true
    if [ -z "${tag:-}" ]; then
        echo "No webui-deps-linux-* release in $repo yet: webui-deps.yml publishes one." >&2
        exit 1
    fi
    echo "Fetching the dependencies of $tag"
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    if gh auth token >/dev/null 2>&1; then
        gh api -H "Accept: application/octet-stream" "${url#https://api.github.com/}" > "$tmp/OrcaSlicer_dep-linux-x64.tar.zst"
    else
        curl -fsSL -H "Accept: application/octet-stream" "$url" -o "$tmp/OrcaSlicer_dep-linux-x64.tar.zst"
    fi
    mkdir -p deps/build
    tar -C deps/build -I zstd -xf "$tmp/OrcaSlicer_dep-linux-x64.tar.zst"
    # Their CMake and pkg-config files name the checkout CI built them in.
    ci=/home/runner/work/OrcaSlicer/OrcaSlicer
    grep -rlIF "$ci" deps/build/OrcaSlicer_dep | xargs -r sed -i "s#$ci#$root#g"
fi
[ $deps_only = 1 ] && exit 0

# ccache, when installed, so that a build in a new checkout (a new session) reuses the objects of an
# earlier one: paths relative to the checkout, and the precompiled headers' timestamps ignored.
launcher=()
if command -v ccache >/dev/null; then
    export CCACHE_BASEDIR="$root" CCACHE_NOHASHDIR=1 CCACHE_COMPILERCHECK=content
    export CCACHE_SLOPPINESS=pch_defines,time_macros,include_file_mtime,include_file_ctime
    export CCACHE_MAXSIZE=${CCACHE_MAXSIZE:-5G}
    launcher=(-DCMAKE_C_COMPILER_LAUNCHER=ccache -DCMAKE_CXX_COMPILER_LAUNCHER=ccache)
fi

if [ ! -f "$build/build.ninja" ]; then
    cmake -S . -B "$build" -G Ninja -DCMAKE_BUILD_TYPE=Release "${launcher[@]}" \
        -DCMAKE_C_COMPILER=clang -DCMAKE_CXX_COMPILER=clang++ \
        -DSLIC3R_GUI=OFF -DSLIC3R_PCH=ON -DDEP_BUILD_DIR="$root/deps/build" \
        -DORCA_BUILD_WEBUI=ON -DORCA_BUILD_WEBUI_TESTS=ON
fi

cmake --build "$build" --target "${targets[@]}"

if [ $run_tests = 1 ]; then
    ctest --test-dir "$build/webui" --output-on-failure
fi
