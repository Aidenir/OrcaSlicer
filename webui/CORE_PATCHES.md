# Changes outside `webui/`

The web UI keeps upstream merges routine by changing as little as possible outside this folder
(bucket C in [ROADMAP.md](ROADMAP.md) §3). Every such change is listed here with its reason. Keep
the list short; prefer a change that could be sent upstream as a PR of its own.

| File | Change | Why |
|---|---|---|
| `CMakeLists.txt` | `option(ORCA_BUILD_WEBUI … OFF)` and `add_subdirectory(webui)` when it is on, after the `tests/` block | The only way into the build. Off by default, so the desktop build is unchanged. Placed after `tests/` so the web UI's tests reuse its Catch2 target when `BUILD_TESTS` is on. |
| `.github/workflows/webui.yml` | New workflow (a new file, no upstream file edited) | Builds `orca-server` and runs its tests on Linux, builds libvgcode for WebAssembly and tests the client, when started by hand (a push runs only the extractors' tests); builds a Docker image of the server and client and publishes it from `webui/main`. |
| `.github/workflows/webui-deps.yml` | New workflow (a new file, no upstream file edited) | Publishes the Linux dependencies as a release asset once per `deps/` version, for `webui/tools/local_build.sh`. |
| `.github/workflows/webui-sync.yml` | New workflow (a new file) | Weekly, or on demand: merges upstream into `webui/main` with `webui/tools/sync-upstream.sh` checking the result, and pushes the merge to `webui/sync/<date>`. GitHub runs a scheduled workflow, and offers to start one by hand, only once the file is on the repository's default branch. |
