# Desktop visual references

Captured with the desktop MCP server on Linux in a fresh Generic Klipper
workspace. These are native 1598 × 873 screenshots of OrcaSlicer 2.6.0-dev
(AppImage SHA-256 `75eae305ce11c880c042420284f6cba807dd2625f73c352efc8b7e1068102ece`).

[Home](home.png) · [Prepare](prepare.png) · [Preview](preview.png) ·
[Device](device.png) · [Project](project.png)

To repeat, launch with `tools/mcp/orca_mcp.py launch --xvfb` and capture
Home. Use `view_set` to select Prepare, add a torus with inner diameter 34
and tube diameter 12 using `object_add_primitive`, then fit the camera to
the objects. Run `plate_slice` with `--wait` before selecting Preview.
Capture each tab with `screenshot` after the view has rendered. Leave
Device disconnected and Project without metadata for their empty states.
