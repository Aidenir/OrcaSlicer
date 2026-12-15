#!/bin/bash
# Syntax-checks web UI server and test sources against the system's Boost, Eigen and TBB headers,
# for machines that cannot build OrcaSlicer's dependencies. It compiles nothing and links nothing:
# CI is still the real build. Needs clang++ and, on Debian/Ubuntu:
#   apt-get install -y libboost-all-dev libeigen3-dev libtbb-dev
# Usage: webui/tools/syntax_check.sh webui/server/presets/PresetService.cpp [more files...]
set -u
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
GEN=$(mktemp -d)
trap 'rm -rf "$GEN"' EXIT

# What CMake would generate.
mkdir -p "$GEN/catch2"
: > "$GEN/catch2/catch_user_config.hpp"
cat > "$GEN/libslic3r_version.h" <<'EOF'
#pragma once
#define SLIC3R_APP_NAME "OrcaSlicer"
#define SLIC3R_APP_KEY "OrcaSlicer"
#define SLIC3R_VERSION "0.0.0.0"
#define SoftFever_VERSION "0.0.0-dev"
#define SLIC3R_BUILD_ID "x"
#define BBL_INTERNAL_TESTING 0
#define ORCA_CHECK_GCODE_PLACEHOLDERS 0
EOF
printf '#pragma once\n#define ORCA_WEB_COMMIT "x"\n' > "$GEN/WebCommit.h"

status=0
for f in "$@"; do
  if ! out=$(clang++ -std=gnu++17 -fsyntax-only -Wall -Wno-unused-function -Wno-deprecated-declarations -Wno-unknown-pragmas \
    -DSLIC3R_GUI=0 -DUSE_TBB -DTBB_USE_CAPTURED_EXCEPTION=0 -DBOOST_LOG_DYN_LINK \
    -DORCA_SOURCE_RESOURCES_DIR=\"/x\" -DORCA_TEST_DATA_DIR=\"/x\" \
    -I"$GEN" -isystem "$ROOT/tests/catch2/src" \
    -I"$ROOT/webui/tests/server" -I"$ROOT/webui/server" -I"$ROOT/webui/common/toolpaths" \
    -I"$ROOT/webui/server/toolpaths" -I"$ROOT/src/libvgcode/include" \
    -isystem "$ROOT/src" -isystem "$ROOT/src/libslic3r" -isystem "$ROOT/deps_src" \
    -isystem "$ROOT/deps_src/admesh" -isystem "$ROOT/deps_src/libigl" \
    -isystem "$ROOT/deps_src/libnest2d/include" -isystem "$ROOT/deps_src/miniz" \
    -isystem /usr/include/eigen3 "$f" 2>&1); then
    echo "$out" | grep -E 'error|warning: ' | head -20
    echo "FAIL $f"
    status=1
  else
    echo "ok $f"
  fi
done
exit $status
