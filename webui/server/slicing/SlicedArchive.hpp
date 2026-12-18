#pragma once

#include <memory>
#include <string>

namespace Slic3r {
class DynamicPrintConfig;
class Model;
class Print;
struct GCodeProcessorResult;
struct PlateBBoxData;
namespace Web {
class JobContext;
struct ArchiveMetadata;
PlateBBoxData first_layer_bounds(Print& print, const GCodeProcessorResult& processed);

// Retain the writer's metadata, without retaining the slice's mesh or moves.
std::shared_ptr<ArchiveMetadata> archive_metadata(Print& print, GCodeProcessorResult& processed, const std::string& rgba);
std::string review_thumbnail(const Model& model, const DynamicPrintConfig& config, JobContext& ctx);
void write_sliced_archive(const std::string& path, const std::string& gcode, int plate, const ArchiveMetadata& metadata,
                          Model& model, DynamicPrintConfig& config, const DynamicPrintConfig& overrides,
                          const std::string& printer, JobContext& ctx, bool report_progress = true);
}}
