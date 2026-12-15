#include "PresetArchive.hpp"

#include "libslic3r/PresetBundle.hpp"
#include "libslic3r/Utils.hpp"

#include <boost/filesystem/path.hpp>
#include <miniz/miniz.h>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <memory>
#include <stdexcept>
#include <utility>

namespace Slic3r::Web {
namespace {
using nlohmann::json;

struct Archive {
    mz_zip_archive zip{};
    ~Archive() { mz_zip_end(&zip); }
};

constexpr size_t max_bytes = 32 * 1024 * 1024;
constexpr size_t max_entries = 1024;

json profile(const std::string& text)
{
    auto data = json::parse(text, nullptr, false);
    if (!data.is_object() || !data.contains("name") || !data["name"].is_string() ||
        (!data.contains("printer_settings_id") && !data.contains("print_settings_id") && !data.contains("filament_settings_id")))
        throw std::runtime_error("Expected an OrcaSlicer user preset.");
    const auto name = data["name"].get<std::string>();
    if (name.empty() || name.find_first_of("/\\") != std::string::npos || name.find('\0') != std::string::npos)
        throw std::runtime_error("Invalid preset name.");
    for (auto key : {"print_host", "print_host_webui", "printhost_apikey", "printhost_cafile", "printhost_user",
                     "printhost_password", "printhost_port", "setting_id", "user_id", "sync_info"})
        data.erase(key);
    return data;
}
} // namespace

std::string export_presets(const PresetBundle& bundle)
{
    Archive writer;
    if (!mz_zip_writer_init_heap(&writer.zip, 0, 0))
        throw std::runtime_error("Cannot create the preset archive.");
    size_t count = 0, bytes = 0;
    auto add = [&](const PresetCollection& presets, const std::string& folder) {
        for (const Preset& preset : presets.get_presets()) {
            if (!preset.is_user() || preset.is_project_embedded || preset.is_external || preset.file.empty())
                continue;
            const boost::filesystem::path path(preset.file);
            std::string text;
            load_string_file(path, text);
            text = profile(text).dump(2);
            const auto entry = folder + "/" + (preset.inherits().empty() ? "base/" : "") + path.filename().string();
            bytes += text.size();
            if (++count > max_entries || bytes > max_bytes ||
                !mz_zip_writer_add_mem(&writer.zip, entry.c_str(), text.data(), text.size(), MZ_DEFAULT_COMPRESSION))
                throw std::runtime_error("Cannot add the preset to the archive.");
        }
    };
    add(bundle.printers, "machine");
    add(bundle.filaments, "filament");
    add(bundle.prints, "process");
    if (!count)
        throw std::runtime_error("There are no saved user presets.");
    void* buffer = nullptr;
    size_t size = 0;
    if (!mz_zip_writer_finalize_heap_archive(&writer.zip, &buffer, &size))
        throw std::runtime_error("Cannot finish the preset archive.");
    std::unique_ptr<void, decltype(&mz_free)> data(buffer, mz_free);
    return {static_cast<const char*>(data.get()), size};
}

std::vector<std::string> read_presets(const std::string& bytes)
{
    if (bytes.empty() || bytes.size() > max_bytes)
        throw std::runtime_error("Expected a preset or ZIP up to 32 MiB.");
    if (bytes.compare(0, 2, "PK") != 0)
        return {profile(bytes).dump()};
    Archive reader;
    if (!mz_zip_reader_init_mem(&reader.zip, bytes.data(), bytes.size(), 0) || mz_zip_reader_get_num_files(&reader.zip) > max_entries)
        throw std::runtime_error("Invalid or oversized preset archive.");
    std::vector<std::string> base, children;
    size_t total = 0;
    for (mz_uint i = 0; i < mz_zip_reader_get_num_files(&reader.zip); ++i) {
        mz_zip_archive_file_stat stat{};
        if (!mz_zip_reader_file_stat(&reader.zip, i, &stat))
            throw std::runtime_error("Cannot read the preset archive.");
        const std::string file = stat.m_filename;
        if (file.size() < 5 || file.substr(file.size() - 5) != ".json" || file == "bundle_structure.json")
            continue;
        if (stat.m_uncomp_size > max_bytes - total)
            throw std::runtime_error("The expanded presets exceed 32 MiB.");
        total += stat.m_uncomp_size;
        std::string text(stat.m_uncomp_size, '\0');
        if (!mz_zip_reader_extract_to_mem(&reader.zip, i, text.data(), text.size(), 0))
            throw std::runtime_error("Cannot read a preset.");
        auto data = profile(text);
        (data.contains("inherits") && data["inherits"] != "" ? children : base).push_back(data.dump());
    }
    if (base.empty() && children.empty())
        throw std::runtime_error("No presets found in the archive.");
    base.insert(base.end(), children.begin(), children.end());
    return base;
}
} // namespace Slic3r::Web
