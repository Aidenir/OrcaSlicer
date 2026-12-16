#include "PresetArchive.hpp"

#include "libslic3r/PresetBundle.hpp"
#include "libslic3r/Utils.hpp"

#include <boost/filesystem/path.hpp>
#include <boost/filesystem/operations.hpp>
#include <openssl/sha.h>
#include <cstdint>
#include <map>
#include <regex>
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
constexpr size_t max_asset = 12 * 1024 * 1024;
namespace fs = boost::filesystem;
const std::map<std::string, std::string> slots{{"bed_custom_model", "model"}, {"bed_custom_texture", "texture"}};

fs::path asset_directory() { return fs::path(data_dir()) / "bed-assets"; }

bool valid_asset(const std::string& ext, const std::string& bytes)
{
    if (bytes.empty() || bytes.size() > max_asset)
        return false;
    const auto* p = reinterpret_cast<const unsigned char*>(bytes.data());
    if (ext == "svg")
        return bytes.find("<svg") != std::string::npos && bytes.find('\0') == std::string::npos;
    if (ext == "png") {
        if (bytes.size() < 33 || bytes.compare(0, 8, "\x89PNG\r\n\x1a\n") != 0)
            return false;
        for (int i : {16, 20})
            if (p[i] || p[i + 1] || (p[i+2] * 256 + p[i+3]) > 4096 || !(p[i+2] || p[i+3]))
                return false;
        return true;
    }
    if (ext != "stl" || bytes.size() < 84)
        return false;
    const auto triangles = uint64_t(p[80]) + (uint64_t(p[81]) << 8) + (uint64_t(p[82]) << 16) + (uint64_t(p[83]) << 24);
    return (triangles && bytes.size() == 84 + 50 * triangles) ||
           (bytes.find("solid") < 16 && bytes.find("facet normal") != std::string::npos && bytes.find("endsolid") != std::string::npos);
}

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

std::string bed_asset_name(const std::string& name)
{
    static const std::regex allowed(R"([0-9a-f]{64}\.(stl|png|svg))");
    return std::regex_match(name, allowed) ? name : "";
}

std::string read_bed_asset(const std::string& name)
{
    if (bed_asset_name(name).empty())
        throw std::invalid_argument("Invalid bed asset.");
    std::string bytes;
    load_string_file(asset_directory() / name, bytes);
    return bytes;
}

std::string store_bed_asset(const std::string& extension, const std::string& bytes)
{
    if (!valid_asset(extension, bytes))
        throw std::invalid_argument("Use a PNG up to 4096 pixels per side, SVG or STL up to 12 MiB.");
    unsigned char hash[SHA256_DIGEST_LENGTH];
    if (!SHA256(reinterpret_cast<const unsigned char*>(bytes.data()), bytes.size(), hash))
        throw std::runtime_error("Cannot hash bed asset.");
    const char* digits = "0123456789abcdef";
    std::string name;
    for (auto byte : hash) {
        name += digits[byte >> 4];
        name += digits[byte & 15];
    }
    name += "." + extension;
    const auto dir = asset_directory();
    fs::create_directories(dir);
    if (!fs::exists(dir / name)) {
        const auto temp = dir / fs::unique_path();
        try {
            save_string_file(temp, bytes);
            fs::rename(temp, dir / name);
        } catch (...) {
            boost::system::error_code ec;
            fs::remove(temp, ec);
            throw;
        }
    }
    return name;
}

std::string export_presets(const PresetBundle& bundle)
{
    Archive writer;
    if (!mz_zip_writer_init_heap(&writer.zip, 0, 0))
        throw std::runtime_error("Cannot create the preset archive.");
    size_t count = 0, bytes = 0;
    json assets = json::object();
    auto write = [&](const std::string& entry, const std::string& text) {
        bytes += text.size();
        if (++count > max_entries || bytes > max_bytes ||
            !mz_zip_writer_add_mem(&writer.zip, entry.c_str(), text.data(), text.size(), MZ_DEFAULT_COMPRESSION))
            throw std::runtime_error("Cannot add the preset to the archive.");
    };
    auto add = [&](const PresetCollection& presets, const std::string& folder) {
        for (const Preset& preset : presets.get_presets()) {
            if (!preset.is_user() || preset.is_project_embedded || preset.is_external || preset.file.empty())
                continue;
            const boost::filesystem::path path(preset.file);
            std::string text;
            load_string_file(path, text);
            auto data = profile(text);
            const auto entry = folder + "/" + (preset.inherits().empty() ? "base/" : "") + path.filename().string();
            if (folder == "machine") {
                const auto directory = "bed/" + std::to_string(assets.size()) + "/";
                for (const auto& [key, stem] : slots) {
                    const auto name = bed_asset_name(data.value(key, ""));
                    if (name.empty()) continue;
                    const auto asset = directory + stem + name.substr(64);
                    write(asset, read_bed_asset(name));
                    assets[entry][key] = asset;
                    data[key] = "";
                }
            }
            write(entry, data.dump(2));
        }
    };
    add(bundle.printers, "machine");
    add(bundle.filaments, "filament");
    add(bundle.prints, "process");
    if (!assets.empty())
        write("bundle_structure.json", json{{"printer_asset", assets}}.dump());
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
    auto extract = [&](mz_uint i) {
        mz_zip_archive_file_stat stat{};
        if (!mz_zip_reader_file_stat(&reader.zip, i, &stat) || stat.m_uncomp_size > max_bytes - total)
            throw std::runtime_error("The expanded presets exceed 32 MiB.");
        total += stat.m_uncomp_size;
        std::string text(stat.m_uncomp_size, '\0');
        if (!mz_zip_reader_extract_to_mem(&reader.zip, i, text.data(), text.size(), 0))
            throw std::runtime_error("Cannot read an archive entry.");
        return text;
    };
    json assets = json::object();
    const int manifest = mz_zip_reader_locate_file(&reader.zip, "bundle_structure.json", nullptr, MZ_ZIP_FLAG_CASE_SENSITIVE);
    if (manifest >= 0) {
        auto metadata = json::parse(extract(manifest), nullptr, false);
        if (metadata.is_object() && metadata["printer_asset"].is_object())
            assets = std::move(metadata["printer_asset"]);
    }
    for (mz_uint i = 0; i < mz_zip_reader_get_num_files(&reader.zip); ++i) {
        mz_zip_archive_file_stat stat{};
        if (!mz_zip_reader_file_stat(&reader.zip, i, &stat))
            throw std::runtime_error("Cannot read the preset archive.");
        const std::string file = stat.m_filename;
        if (file.size() < 5 || file.substr(file.size() - 5) != ".json" || file == "bundle_structure.json")
            continue;
        auto data = profile(extract(i));
        if (data.contains("printer_settings_id") && assets.contains(file)) {
            for (const auto& [key, stem] : slots) {
                if (!assets.at(file).contains(key)) continue;
                const auto name = assets.at(file).at(key).get<std::string>();
                static const std::regex allowed(R"(bed/[0-9]+/(model\.stl|texture\.(png|svg)))", std::regex::icase);
                if (!std::regex_match(name, allowed) || name.find("/" + stem + ".") == std::string::npos)
                    throw std::invalid_argument("Invalid bed asset path.");
                const int item = mz_zip_reader_locate_file(&reader.zip, name.c_str(), nullptr, MZ_ZIP_FLAG_CASE_SENSITIVE);
                if (item < 0)
                    throw std::invalid_argument("Missing bed asset.");
                auto extension = name.substr(name.size()-3);
                for (auto& c : extension) if (c >= 'A' && c <= 'Z') c += 'a' - 'A';
                data[key] = store_bed_asset(extension, extract(item));
            }
        }
        (data.contains("inherits") && data["inherits"] != "" ? children : base).push_back(data.dump());
    }
    if (base.empty() && children.empty())
        throw std::runtime_error("No presets found in the archive.");
    base.insert(base.end(), children.begin(), children.end());
    return base;
}
} // namespace Slic3r::Web
