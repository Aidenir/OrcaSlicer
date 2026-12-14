# Ports of upstream logic

When the logic the server needs lives in upstream code that also depends on wxWidgets, its logic is
copied here instead of the file being changed (bucket B in [ROADMAP.md](../../ROADMAP.md) §3). A
port keeps the upstream structure and names, so that bringing it in line after an upstream change is
mechanical.

Each port:

- names every upstream file it was taken from in its header, one line each:
  `// Ported from src/slic3r/GUI/ConfigManipulation.cpp`;
- is listed in [upstream-watch.json](../../upstream-watch.json) with a hash of each of those files,
  written by `webui/tools/upstream_watch.py record <port> <upstream file>...`. A port of a few lines
  of a large file hashes just those lines, so that the rest of the file can change without the
  check failing: `--region <upstream file> <text of the first line> <the last line>`, repeated for each part;
- has its upstream files among the push paths of `.github/workflows/webui.yml`.

`upstream_watch.py check` runs in CI and fails when an upstream file no longer matches its hash. To
re-sync, read what upstream changed (the check prints the `git diff` to run), apply it to the port,
then `upstream_watch.py record <port>` records the new hashes.
