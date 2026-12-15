#include "PlateLayout.hpp"

#include "ObjectOps.hpp"
#include "PlateGrid.hpp"

#include "libslic3r/Arrange.hpp"
#include "libslic3r/BuildVolume.hpp"
#include "libslic3r/Config.hpp"
#include "libslic3r/Model.hpp"
#include "libslic3r/ModelArrange.hpp"
#include "libslic3r/PrintConfig.hpp"

#include <algorithm>
#include <cstddef>
#include <string>
#include <vector>

namespace Slic3r { namespace Web {

namespace {

constexpr double EPS = 1e-3;

// Each instance as the desktop's ArrangeJob takes it (get_instance_arrange_poly()): with its brim
// width, which keeps arranged objects apart, its height and its filaments.
arrangement::ArrangePolygons arrange_items(Model& model, const DynamicPrintConfig& config, ModelInstancePtrs& instances)
{
    arrangement::ArrangePolygons items;
    instances.clear();
    for (ModelObject* object : model.objects)
        for (ModelInstance* instance : object->instances) {
            items.push_back(get_instance_arrange_poly(instance, config));
            instances.push_back(instance);
        }
    return items;
}

// As init_arrange_params() of the desktop's ArrangeJob, with its default arrange settings.
arrangement::ArrangeParams arrange_params(const DynamicPrintConfig& config, const PlateLayout& layout)
{
    arrangement::ArrangeParams params;
    params.printable_height        = float(layout.height);
    params.clearance_height_to_rod = float(config.opt_float("extruder_clearance_height_to_rod"));
    params.clearance_height_to_lid = float(config.opt_float("extruder_clearance_height_to_lid"));
    params.clearance_radius        = float(config.opt_float("extruder_clearance_radius"));
    params.nozzle_height           = float(config.opt_float("nozzle_height"));
    if (const auto* pos = config.option<ConfigOptionPoint>("best_object_pos"); pos != nullptr)
        params.align_center = pos->value;
    params.progressind = [](unsigned, std::string) {};
    return params;
}

// Whether the arranger leaves an item where it is: too small or too tall for the printer
// (ArrangeJob::check_unprintable()), or an instance not to be printed.
bool unarrangeable(const arrangement::ArrangePolygon& item, const ModelInstance& instance, const arrangement::ArrangeParams& params)
{
    return !instance.printable || item.poly.area() < 0.001 || item.height > params.printable_height + BuildVolume::SceneEpsilon;
}

} // namespace

Vec2d PlateLayout::offset(int index) const { return compute_shape_position(index, cols, width(), depth()); }

PlateLayout PlateLayout::with_count(int n) const
{
    PlateLayout out = *this;
    out.count       = std::max(1, n);
    out.cols        = compute_colum_count(out.count);
    return out;
}

PlateLayout plate_layout(const DynamicPrintConfig& config, int count)
{
    PlateLayout layout;
    if (const auto* area = config.option<ConfigOptionPoints>("printable_area"); area != nullptr)
        layout.area = area->values;
    if (layout.area.size() < 3)
        layout.area = {{0., 0.}, {200., 0.}, {200., 200.}, {0., 200.}};
    layout.box    = BoundingBoxf(layout.area);
    layout.height = config.opt_float("printable_height");
    return layout.with_count(count);
}

int plate_of(const BoundingBoxf3& box, const PlateLayout& layout)
{
    const Vec2d centre = to_2d(box.center());
    for (int i = 0; i < layout.count; ++i) {
        const Vec2d min = layout.box.min + layout.offset(i), max = layout.box.max + layout.offset(i);
        if (centre.x() >= min.x() - EPS && centre.x() <= max.x() + EPS && centre.y() >= min.y() - EPS && centre.y() <= max.y() + EPS)
            return i;
    }
    return -1;
}

int plate_of(const ModelInstance& instance, const PlateLayout& layout)
{
    return plate_of(instance.get_object()->instance_bounding_box(instance), layout);
}

bool fits(const BoundingBoxf3& box, const PlateLayout& layout, int plate)
{
    const Vec2d  offset = layout.offset(plate);
    const double eps    = BuildVolume::SceneEpsilon;
    return box.min.x() >= layout.box.min.x() + offset.x() - eps && box.max.x() <= layout.box.max.x() + offset.x() + eps &&
           box.min.y() >= layout.box.min.y() + offset.y() - eps && box.max.y() <= layout.box.max.y() + offset.y() + eps &&
           box.min.z() >= -eps && box.max.z() <= layout.height + eps;
}

PlateLayout set_plate_count(Model& model, const PlateLayout& from, int count)
{
    const PlateLayout to = from.with_count(count);
    if (to.cols == from.cols)
        return to;
    for (ModelObject* object : model.objects)
        for (size_t i = 0; i < object->instances.size(); ++i) {
            const int plate = plate_of(*object->instances[i], from);
            if (plate >= 0)
                object->translate_instance(i, to_3d(Vec2d(to.offset(plate) - from.offset(plate)), 0.));
        }
    return to;
}

int arrange_model(Model& model, const DynamicPrintConfig& config, const PlateLayout& layout, const std::set<int>& locked)
{
    ModelInstancePtrs            instances;
    arrangement::ArrangePolygons items = arrange_items(model, config, instances);
    arrangement::ArrangePolygons fixed;
    if (items.empty())
        return layout.count;

    arrangement::ArrangeParams   params = arrange_params(config, layout);
    arrangement::ArrangePolygons selected;
    std::vector<size_t>          selected_index;
    for (size_t i = 0; i < items.size(); ++i) {
        // PartPlateList::preprocess_arrange_polygon(): a locked plate's instances are left out.
        if (const int on = plate_of(*instances[i], layout); on >= 0 && locked.count(on) > 0)
            continue;
        if (!unarrangeable(items[i], *instances[i], params)) {
            selected.push_back(items[i]);
            selected_index.push_back(i);
        }
    }

    arrangement::update_arrange_items(selected, fixed, &config, params);
    const Points bed = arrangement::get_shrink_bedpts(&config, params);
    arrangement::arrange(selected, fixed, bed, params);

    // The arrangement counts the plates that are not locked (preprocess_arrange_polygon_other_locked()).
    const auto unlocked = [&locked](int bed_idx) {
        int plate = 0;
        for (;; ++plate)
            if (locked.count(plate) == 0 && bed_idx-- == 0)
                return plate;
    };
    int last = 0;
    for (arrangement::ArrangePolygon& ap : selected)
        if (ap.bed_idx >= 0) {
            ap.bed_idx = unlocked(ap.bed_idx);
            last       = std::max(last, ap.bed_idx);
        }
    // Plates are never recycled (ArrangeJob::finalize()): those left empty stay.
    const PlateLayout placed = set_plate_count(model, layout, std::max(layout.count, last + 1));
    for (size_t k = 0; k < selected.size(); ++k) {
        arrangement::ArrangePolygon& ap = selected[k];
        if (ap.bed_idx < 0)
            continue;
        const Vec2d offset = placed.offset(ap.bed_idx);
        ap.translation += Point(scaled(offset.x()), scaled(offset.y()));
        instances[selected_index[k]]->apply_arrange_result(ap.translation.cast<double>(), ap.rotation);
    }
    for (ModelObject* object : model.objects)
        object->ensure_on_bed();
    return placed.count;
}

int arrange_plate(Model& model, const DynamicPrintConfig& config, const PlateLayout& layout, int plate)
{
    // ArrangeJob::prepare_partplate(): the printable instances on the plate are arranged, the others
    // stay where they are.
    ModelInstancePtrs            instances;
    arrangement::ArrangePolygons items = arrange_items(model, config, instances);
    arrangement::ArrangeParams   params = arrange_params(config, layout);
    arrangement::ArrangePolygons selected, fixed;
    std::vector<size_t>          selected_index;
    const Vec2d                  origin = layout.offset(plate);
    for (size_t i = 0; i < items.size(); ++i)
        if (plate_of(*instances[i], layout) == plate && !unarrangeable(items[i], *instances[i], params)) {
            items[i].translation -= Point(scaled(origin.x()), scaled(origin.y()));
            selected.push_back(items[i]);
            selected_index.push_back(i);
        }
    if (selected.empty())
        return layout.count;

    arrangement::update_arrange_items(selected, fixed, &config, params);
    const Points bed = arrangement::get_shrink_bedpts(&config, params);
    arrangement::arrange(selected, fixed, bed, params);

    // Nothing placed: everything stays as it was (ArrangeJob::finalize()).
    if (std::none_of(selected.begin(), selected.end(), [](const arrangement::ArrangePolygon& ap) { return ap.is_arranged(); }))
        return layout.count;

    int count = layout.count;
    for (arrangement::ArrangePolygon& ap : selected) {
        ap.bed_idx = bed_index_for_current_plate(ap.bed_idx, plate, layout.count);
        count      = std::max(count, ap.bed_idx + 1);
    }
    const PlateLayout placed = set_plate_count(model, layout, std::min(count, MAX_PLATES));
    for (size_t k = 0; k < selected.size(); ++k) {
        arrangement::ArrangePolygon& ap = selected[k];
        if (ap.bed_idx < 0 || ap.bed_idx >= placed.count)
            continue;
        const Vec2d offset = placed.offset(ap.bed_idx);
        ap.translation += Point(scaled(offset.x()), scaled(offset.y()));
        instances[selected_index[k]]->apply_arrange_result(ap.translation.cast<double>(), ap.rotation);
    }
    return placed.count;
}

}} // namespace Slic3r::Web
