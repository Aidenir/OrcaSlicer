# Fixtures

- `20mm_cube.toolpaths.gz`: the toolpaths (webui/protocol/binary.md) of `tests/data/20mm_cube.obj`,
  sliced with the default settings, gzipped:
  `build-webui/webui/tools/toolpath_dump/toolpath_dump tests/data/20mm_cube.obj cube.ovgc && gzip -9 cube.ovgc`.
  The cube stands at (100, 100) mm, 100 layers of 0.2 mm, with a skirt.
