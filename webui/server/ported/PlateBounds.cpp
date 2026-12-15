// Ported from src/slic3r/GUI/Plater.cpp
#include "slicing/SlicedArchive.hpp"

#include "libslic3r/GCode/GCodeProcessor.hpp"
#include "libslic3r/GCode/ThumbnailData.hpp"
#include "libslic3r/Print.hpp"

namespace Slic3r { namespace Web {

// Plater::priv::generate_first_layer_bbox, for the plate-local model used by the server.
PlateBBoxData first_layer_bounds(Print& print, const GCodeProcessorResult& processed)
{
    PlateBBoxData out;
    out.is_seq_print = print.config().print_sequence.value == PrintSequence::ByObject;
    out.first_extruder = print.get_tool_ordering().first_extruder();
    out.bed_type = bed_type_to_gcode_string(print.config().curr_bed_type.value);
    out.first_layer_time = processed.initial_layer_time;
    out.nozzle_diameter = float(print.config().nozzle_diameter.get_at(out.first_extruder));

    BoundingBoxf all;
    auto add = [&](BBoxData& item, const BoundingBox& scaled) {
        const auto box = unscaled(scaled);
        all.merge(box);
        item.bbox = {box.min.x(), box.min.y(), box.max.x(), box.max.y()};
        out.bbox_objs.push_back(item);
    };
    for (auto* object : print.objects()) {
        BBoxData item{};
        const auto box = object->get_first_layer_bbox(item.area, item.layer_height, item.name);
        item.area *= SCALING_FACTOR * SCALING_FACTOR;
        item.id = object->id().id;
        add(item, box);
    }
    if (print.has_wipe_tower()) {
        const auto corners = print.first_layer_wipe_tower_corners();
        if (corners.size() >= 3) {
            BBoxData tower{};
            tower.id = print.get_plate_index() + 1000;
            tower.name = "wipe_tower";
            add(tower, BoundingBox(corners[0], corners[2]));
        }
    }
    if (const auto& bounds = processed.first_layer_print_bbox) {
        out.first_layer_print_min = {bounds->min.x(), bounds->min.y()};
        out.first_layer_print_max = {bounds->max.x(), bounds->max.y()};
    }
    out.bbox_all = {all.min.x(), all.min.y(), all.max.x(), all.max.y()};
    return out;
}

}} // namespace Slic3r::Web
