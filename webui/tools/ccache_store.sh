#!/usr/bin/env bash
# Keeps local_build.sh's ccache between machines as the asset of a GitHub release, so that the first
# build in a new session reuses the objects of an earlier one instead of compiling all of libslic3r.
#
#   webui/tools/ccache_store.sh pull   # fetch the stored cache into ccache's directory (a setup script's step)
#   webui/tools/ccache_store.sh push   # store this machine's cache, replacing the stored one
#
# pull needs curl and zstd and works without signing in (a public repository); push needs gh,
# signed in with write access, and uploads.github.com. Push after a full build on a new upstream
# merge or deps/ version: objects compiled from older sources only cost space.
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
repo=${ORCA_WEBUI_REPO:-$(git remote get-url origin | sed -E 's#.*[:/]([^/]+/[^/]+)$#\1#; s#\.git$##')}
tag=webui-ccache-linux
asset=ccache-linux-x64.tar.zst
dir=$(ccache -k cache_dir)

case ${1:-} in
pull)
    url=https://github.com/$repo/releases/download/$tag/$asset
    mkdir -p "$dir"
    if curl -fsSL "$url" | tar -C "$dir" -I zstd -xf -; then
        ccache -s | grep -iE "cache size" || true
    else
        echo "No stored cache at $url: the first build compiles everything." >&2
    fi
    ;;
push)
    ccache -c >/dev/null # drop what is over the size limit
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    tar -C "$dir" -cf - . | zstd -T0 -10 -o "$tmp/$asset"
    ls -l "$tmp/$asset"
    id=$(gh api "repos/$repo/releases/tags/$tag" --jq .id 2>/dev/null) ||
        id=$(gh api -X POST "repos/$repo/releases" -f tag_name="$tag" -f target_commitish="$(git rev-parse HEAD)" \
            -f name="Web UI: Linux x64 compiler cache" -F prerelease=true \
            -f body="ccache of webui/tools/local_build.sh, stored by webui/tools/ccache_store.sh push." --jq .id)
    for old in $(gh api "repos/$repo/releases/$id/assets" --jq ".[] | select(.name == \"$asset\") | .id"); do
        gh api -X DELETE "repos/$repo/releases/assets/$old"
    done
    gh api -X POST "https://uploads.github.com/repos/$repo/releases/$id/assets?name=$asset" \
        -H "Content-Type: application/zstd" --input "$tmp/$asset" --jq .browser_download_url
    ;;
*)
    sed -n '2,11p' "$0"
    exit 2
    ;;
esac
