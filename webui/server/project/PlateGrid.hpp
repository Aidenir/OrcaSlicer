#pragma once
// Where the desktop lays its plates out: a square-ish grid, left to right then towards the front, each
// plate a fifth of its size apart from the next (PartPlateList::compute_shape_position()). The rest of
// PartPlate is OpenGL and wxWidgets code, so server/ported/PlateGrid.cpp copies these lines from it.
#include "libslic3r/Point.hpp"

namespace Slic3r { namespace Web {

// The gap between two plates, as a fraction of a plate's size (PartPlate.cpp).
constexpr double LOGICAL_PART_PLATE_GAP = 1. / 5.;

// compute_colum_count() of PartPlate.hpp: the columns of the grid that holds `count` plates.
int compute_colum_count(int count);

// PartPlateList::compute_shape_position(): the offset of plate `index` from the first plate's position,
// in a grid of `cols` columns of plates `plate_width` × `plate_depth` mm.
Vec2d compute_shape_position(int index, int cols, double plate_width, double plate_depth);

}} // namespace Slic3r::Web
