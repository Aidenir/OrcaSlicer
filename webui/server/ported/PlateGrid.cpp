// Ported from src/slic3r/GUI/PartPlate.hpp
// Ported from src/slic3r/GUI/PartPlate.cpp
#include "project/PlateGrid.hpp"

#include <cmath>

namespace Slic3r { namespace Web {

int compute_colum_count(int count)
{
    float value = sqrt((float)count);
    float round_value = round(value);
    int cols;

    if (value > round_value)
        cols = round_value +1;
    else
        cols = round_value;

    return cols;
}

Vec2d compute_shape_position(int index, int cols, double plate_width, double plate_depth)
{
    // PartPlateList::plate_stride_x() and plate_stride_y()
    const double plate_stride_x = plate_width * (1. + LOGICAL_PART_PLATE_GAP);
    const double plate_stride_y = plate_depth * (1. + LOGICAL_PART_PLATE_GAP);

	Vec2d pos;
	int row, col;

	row = index / cols;
	col = index % cols;

	pos(0) = col * plate_stride_x;
	pos(1) = -row * plate_stride_y;

	return pos;
}

}} // namespace Slic3r::Web
