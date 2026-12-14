#!/usr/bin/env bash
# Keeps local_build.sh's ccache between machines on the branch webui/ccache, so that the first build
# in a new session reuses the objects of an earlier one instead of compiling all of libslic3r
# (20 minutes on 4 cores; with the cache, under a minute).
#
#   webui/tools/ccache_store.sh pull   # fetch the stored cache into ccache's directory (a setup script's step)
#   webui/tools/ccache_store.sh push   # store this machine's cache as a new commit on webui/ccache
#
# The branch holds one compressed tar of ccache's directory, split under GitHub's 100 MB file limit.
# Each push adds a commit (about 190 MB), so push only after a full build compiled much that is new: an
# upstream merge or a deps/ change. pull needs only curl and zstd (a public repository); push needs
# git push access. Nothing else clones the branch: CI and webui/main checkouts fetch one branch.
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
repo=${ORCA_WEBUI_REPO:-$(git remote get-url origin | sed -E 's#.*[:/]([^/]+/[^/]+)$#\1#; s#\.git$##')}
branch=webui/ccache
dir=$(ccache -k cache_dir)

case ${1:-} in
pull)
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    if ! curl -fsSL "https://codeload.github.com/$repo/tar.gz/refs/heads/$branch" | tar -C "$tmp" -xzf -; then
        echo "No stored cache on $branch: the first build compiles everything." >&2
        exit 0
    fi
    mkdir -p "$dir"
    cat "$tmp"/*/ccache.tar.zst.* | tar -C "$dir" -I zstd -xf -
    ccache -s | grep -iE "cache size" || true
    ;;
push)
    ccache -c >/dev/null # drop what is over the size limit
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    tar -C "$dir" -cf - . | zstd -T0 -10 -q -o "$tmp/ccache.tar.zst"
    (cd "$tmp" && split -b 90M -d ccache.tar.zst ccache.tar.zst. && rm ccache.tar.zst)
    export GIT_INDEX_FILE="$tmp/index"
    for part in "$tmp"/ccache.tar.zst.*; do
        git update-index --add --cacheinfo "100644,$(git hash-object -w "$part"),$(basename "$part")"
    done
    printf '%s\n' "The ccache of webui/tools/local_build.sh: webui/tools/ccache_store.sh pull restores it." \
        "Stored from $(git rev-parse --short HEAD) of $(git rev-parse --abbrev-ref HEAD)." >"$tmp/README"
    git update-index --add --cacheinfo "100644,$(git hash-object -w "$tmp/README"),README"
    tree=$(git write-tree)
    unset GIT_INDEX_FILE
    parent=()
    if git fetch -q --depth=1 origin "$branch" 2>/dev/null; then parent=(-p FETCH_HEAD); fi
    commit=$(git commit-tree "$tree" "${parent[@]}" -m "Store the compiler cache of $(git rev-parse --short HEAD)")
    git push origin "$commit:refs/heads/$branch"
    ;;
*)
    sed -n '2,12p' "$0"
    exit 2
    ;;
esac
