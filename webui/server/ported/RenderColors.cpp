// Ported from src/slic3r/GUI/3DScene.cpp
//
// adjust_color_for_rendering(), which the desktop's toolpath conversion
// (src/slic3r/GUI/LibVGCode/LibVGCodeWrapper.cpp, compiled unmodified into the server) calls to give
// each filament the colour the 3D view draws it in, with the constants it reads. 3DScene.cpp is
// OpenGL code, so the server copies these lines from it unchanged; upstream-watch.json watches them.
#include "slic3r/GUI/3DScene.hpp"

#include <algorithm>

#include "libslic3r/Color.hpp"

float FullyTransparentMaterialThreshold  = 0.1f;
float FullTransparentModdifiedToFixAlpha = 0.3f;
// Be careful changing this value because it could break thumbnail color due to rounding error!
// The color rendering on BambuLab's "send to printer" screen relies on the assumption that this color can be accurately rendered by OpenGL,
// value like 0.18f could not because in C++ (int)(0.18f * 255) == 45 however in OpenGL it renders this as 46
// which breaks the `SelectMachineDialog::record_edge_pixels_data()` function!
float FULL_BLACK_THRESHOLD = 0.2f;

Slic3r::ColorRGBA adjust_color_for_rendering(const Slic3r::ColorRGBA &colors)
{
    // a clear color keeps its hue, at the least opacity that still shows it
    const float alpha = std::max(colors.a(), FullyTransparentMaterialThreshold);
    if (colors.r() < FULL_BLACK_THRESHOLD && colors.g() < FULL_BLACK_THRESHOLD && colors.b() < FULL_BLACK_THRESHOLD) {
        // black, lifted so that the shading shows, the more the more translucent: a dark translucent
        // surface shows nothing through itself
        const float grey = FULL_BLACK_THRESHOLD + 0.3f * (1.0f - alpha);
        return {grey, grey, grey, alpha};
    }
    return {colors.r(), colors.g(), colors.b(), alpha};
}
