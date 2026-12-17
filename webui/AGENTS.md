# Working on the web UI

The plan and the work packages are in [ROADMAP.md](ROADMAP.md); how the parts fit together is in
[README.md](README.md). The root [AGENTS.md](../AGENTS.md) applies too. This file covers how to build,
test and check a change.

## Keep the roadmap current

- Before starting, read the relevant [work packages](ROADMAP.md#6-milestones-and-work-packages)
  and compare their status with the code and tests on `webui/main`.
- Update affected rows in the same commit as the change. Preserve IDs, dependencies and acceptance
  criteria. Add a stable ID for new scope. Use ✅ Done only when the task and its acceptance checks
  are satisfied. For 🟡 Partial, name what works and the remaining work or verification. Reopen
  rows when a regression or revert removes functionality.
- Distinguish simulations, local queues, storage uploads and physical printer tests. Record the
  actual verification in the commit or PR. Keep [README.md](README.md) in sync with user-visible changes.
- Before pushing, reconcile concurrent roadmap edits with the latest branch and review the diff
  for stale status, duplicate IDs and broken Markdown tables.

## Branch, commits and CI

- Work lands on `webui/main`. Commit titles start with the work package id (`[M2-3] …`).
- GitHub Actions minutes are paid for, so CI is not where the server gets built or verified. A push
  runs only the extractors' tests. The client, wasm and server jobs of `.github/workflows/webui.yml`
  run only when the workflow is started by hand. Don't push just to see CI, and don't wait on it.
  Build and test locally as below, then follow the delivery rules.
- `.github/workflows/webui-deps.yml` publishes the prebuilt Linux dependencies as the pre-release
  `webui-deps-linux-<hash>`, once per version of `deps/`.

## Delivering a Web UI change

- Commit after local verification and follow the [author rules](../AGENTS.md#finishing-work).
  Only verified `Aidenir` changes go directly to `origin/webui/main`. For other or unverified
  authors, publish a feature branch and open or update a PR targeting `Aidenir/OrcaSlicer:webui/main`.
  Leave live instances untouched until the PR merges.
- Once application changes land on `webui/main`, verify the remote revision and redeploy every
  live instance of this Web UI. Check existing launch settings, including the `orca-web` container
  when present.
- Build the Release server and production client from that revision. Smoke-test the candidate
  with isolated data. Preserve the previous image, network, ports, flags, volumes and credentials.
- Check for running jobs and unsaved projects before restarting. Back up persistent data and
  record open workspaces and sliced plates. Keep printer controls idle during verification.
- Check health, the served client and the changed behavior through each live endpoint. Verify
  saved workspaces and restore any lost slice previews when possible. Leave first-run password
  setup to the owner. Roll back a failed deployment and report what happened.

## Server (C++)

```bash
webui/tools/local_build.sh              # first time: fetch the dependencies, configure, build, run the tests
webui/tools/local_build.sh --no-test    # build only
webui/tools/local_build.sh webui_project_tests   # one target
ctest --test-dir build-webui/webui --output-on-failure -R "<test name>"
```

- The script fetches the newest dependency release into `deps/build/`, configures `build-webui/`
  (Ninja, clang, Release, precompiled headers, ccache when installed) and builds orca-server and the
  test programs. Later runs are incremental: changing a `.cpp` under `webui/`, rebuilding and running
  all the tests takes about a minute.
- It needs CMake 4 (`pip install "cmake~=4.3.0"`; Ubuntu 24.04's 3.28 cannot find the dependencies'
  Boost), clang, lld, ninja, zstd, ccache and the dev packages `build_linux.sh -u` installs. The
  `orcaslicer` cloud environment's setup script installs all of these, fetches the dependencies and
  pulls the compiler cache, so in a session on that environment you can go straight to `local_build.sh`.
- **Compiler cache.** The branch `webui/ccache` holds local_build.sh's ccache, and
  `webui/tools/ccache_store.sh pull` restores it. With it, a new session's first build takes under a
  minute (configure, build and all tests: 49 s); without it, compiling libslic3r takes about 20
  minutes on 4 cores. After a full build that compiled much that is new (an upstream merge, a `deps/`
  change), run `webui/tools/ccache_store.sh push`. It adds a commit of about 190 MB to that branch,
  so push only then. These sessions may not create or change GitHub releases, which is why the cache
  is kept on a branch.
- For a quick check without building: `webui/tools/syntax_check.sh <files>`.
- These containers cannot build the dependencies themselves, because some of their download sites
  are blocked.

## Client

```bash
cd webui/client && npm ci
npm run lint && npm run typecheck && npm test && npx playwright test --trace off
```

- `npm run typecheck` regenerates the generated files (`npm run generate`), including `public/icons`.
  Restart a running vite afterwards, or it serves HTML in place of the icons.
- The Playwright config uses port 5180. Other agents may be running vite there, so when several work at
  once, run with a copy of the config on a spare port.
- The Preview's WebAssembly viewer is checked in (`client/src/preview/vgcode/`). When a unit test says
  it no longer matches its sources (libvgcode or `wasm/vgcode` changed, an upstream merge included),
  install emsdk 7.0.5 (`git clone https://github.com/emscripten-core/emsdk.git && ./emsdk install 7.0.5 &&
  ./emsdk activate 7.0.5`; it downloads from github.com and storage.googleapis.com), `source
  emsdk_env.sh`, run `npm run build:vgcode` in `client/` and commit the result
  ([wasm/vgcode/README.md](wasm/vgcode/README.md)).

## Screenshots

The user wants screenshots of UI changes. Either:

- run vite on a spare port and drive it with Playwright against mocked `/api/v1` routes (as
  `client/e2e/*.spec.ts` do), using real meshes from `tests/data/*.obj`; or
- run the real thing: `cd webui/client && npm run build`, then start
  `build-webui/webui/server/orca-server --listen 127.0.0.1:18081 --datadir <tmp> --www webui/client/dist`,
  or the Docker image below.

Take them at `deviceScaleFactor: 2`.

## Docker image

The workflow's "Build the Docker image" step shows how the image is staged: the stripped orca-server,
the client build as `bin/www` and `resources/`, built with `webui/docker/Dockerfile`. To check it
locally:

1. Start `dockerd` yourself (it is installed but not running).
2. Build the image from that stage.
3. Run the smoke test from the workflow: `/api/v1/health` must return `"status": "ok"`, and `/` must
   serve the client.

When orca-server gains a shared-library dependency, run `ldd` on it and add the package to the
Dockerfile.

## Pitfalls seen here

- A JSON value built from a C++ integer literal is _signed_, while a parsed `0` is unsigned. Check
  indices with `is_number_integer()` and `>= 0`, not `is_number_unsigned()`.
- `gh release download` and other gh porcelain use GraphQL, which these sessions block. Use `gh api`
  (REST).
- A new data directory selects MyKlipper 0.4 nozzle and its default process (`FIRST_START_PRINTER`
  in `PresetService.cpp`). In a test, change a setting to a value the preset doesn't already have.
