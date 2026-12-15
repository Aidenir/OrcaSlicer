#pragma once
// Where a project's plates lie and which plate an instance is on, as the desktop's PartPlateList lays
// them out (server/ported/PlateGrid.cpp), and arranging instances on them (ModelArrange).
#include "libslic3r/BoundingBox.hpp"
#include "libslic3r/Point.hpp"

#include <set>
#include <vector>

namespace Slic3r {

class DynamicPrintConfig;
class Model;
class ModelInstance;

namespace Web {

// The desktop's limit on plates (PartPlate.hpp, MAX_PLATE_COUNT).
constexpr int MAX_PLATES = 36;

// The selected printer's plate: its printable area, and where the plates of a project lie.
struct PlateLayout
{
    std::vector<Vec2d> area; // the printable area of the first plate (mm)
    BoundingBoxf       box;  // its bounding box
    double             height = 0.;
    int                count  = 1; // plates
    int                cols   = 1;

    double width() const { return box.size().x(); }
    double depth() const { return box.size().y(); }
    // The offset of plate `index` from the first.
    Vec2d offset(int index) const;
    // The centre of plate `index`'s printable box (PartPlate::get_center_origin()).
    Vec2d center(int index) const { return box.center() + offset(index); }
    // The same plates, `count` of them.
    PlateLayout with_count(int count) const;
};

PlateLayout plate_layout(const DynamicPrintConfig& config, int count);

// The plate whose area the centre of `box` lies over, or -1.
int plate_of(const BoundingBoxf3& box, const PlateLayout& layout);
int plate_of(const ModelInstance& instance, const PlateLayout& layout);

// Whether `box` lies within plate `plate`'s printable box.
bool fits(const BoundingBoxf3& box, const PlateLayout& layout, int plate);

// Changes the number of plates from `from.count` to `count`. A grid of another size puts the plates
// elsewhere, so each instance moves with its plate, as the desktop's PartPlateList moves them.
// Returns the new layout.
PlateLayout set_plate_count(Model& model, const PlateLayout& from, int count);

// Arranges every instance on the plates of `layout`, as many as they need, as the desktop's "Arrange
// all objects" does; plates are added but never removed. The instances on the plates in `locked` stay,
// and no others go there (ArrangeJob::prepare_all()). Returns the number of plates.
int arrange_model(Model& model, const DynamicPrintConfig& config, const PlateLayout& layout, const std::set<int>& locked = {});

// Arranges the instances on plate `plate` within it, as the desktop's "Arrange" of the current plate
// does; those that do not fit go to a new plate after the last. Returns the number of plates.
int arrange_plate(Model& model, const DynamicPrintConfig& config, const PlateLayout& layout, int plate);

}} // namespace Slic3r::Web
