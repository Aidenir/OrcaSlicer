#include "PrintLibrary.hpp"
#include <boost/filesystem/operations.hpp>
#include <boost/property_tree/ptree.hpp>
#include <boost/property_tree/xml_parser.hpp>
#include <miniz/miniz.h>
#include <algorithm>
#include <chrono>
#include <fstream>
#include <memory>
#include <sstream>
#include <stdexcept>
#include <utility>

namespace Slic3r { namespace Web {
namespace fs = std::filesystem;
using nlohmann::json;
namespace {
auto now() { return std::chrono::system_clock::to_time_t(std::chrono::system_clock::now()); }
std::string key() { return boost::filesystem::unique_path("%%%%%%%%%%%%%%%%%%%%%%%%").string(); }

std::string member(const fs::path& path, const std::string& name, bool optional = false)
{
    mz_zip_archive zip{};
    if (!mz_zip_reader_init_file(&zip, path.u8string().c_str(), 0))
        throw std::invalid_argument("Cannot open the sliced 3MF.");
    std::unique_ptr<mz_zip_archive, decltype(&mz_zip_reader_end)> close(&zip, mz_zip_reader_end);
    int index = mz_zip_reader_locate_file(&zip, name.c_str(), nullptr, MZ_ZIP_FLAG_CASE_SENSITIVE);
    if (index < 0 && optional)
        return {};
    mz_zip_archive_file_stat stat{};
    if (index < 0 || !mz_zip_reader_file_stat(&zip, index, &stat) || !stat.m_uncomp_size)
        throw std::invalid_argument("Missing plate data. Select a sliced 3MF.");
    if (name.substr(name.size() - 6) == ".gcode")
        return {};
    if (stat.m_uncomp_size > 4 * 1024 * 1024)
        throw std::invalid_argument("Plate metadata is too large.");
    std::string out(stat.m_uncomp_size, '\0');
    if (!mz_zip_reader_extract_to_mem(&zip, index, out.data(), out.size(), 0))
        throw std::invalid_argument("Damaged plate data.");
    return out;
}

json describe(const fs::path& path, int plate, json& item, const std::string& model)
{
    using namespace boost::property_tree;
    ptree tree;
    std::istringstream input(member(path, "Metadata/slice_info.config"));
    read_xml(input, tree, xml_parser::no_comments);
    for (const auto& node : tree.get_child("config")) {
        if (node.first != "plate")
            continue;
        json meta, objects = json::object(), materials = json::array();
        for (const auto& child : node.second) {
            if (child.first != "metadata" && child.first != "object" && child.first != "filament")
                continue;
            const auto& attrs = child.second.get_child("<xmlattr>");
            if (child.first == "metadata")
                meta[attrs.get<std::string>("key")] = attrs.get<std::string>("value");
            if (child.first == "object")
                objects[attrs.get<std::string>("identify_id")] = attrs.get("name", "Object");
            if (child.first == "filament") {
                int id = attrs.get<int>("id");
                if (id < 1 || id > 256)
                    throw std::invalid_argument("Invalid filament index.");
                materials.push_back({{"filament", id - 1},
                                     {"type", attrs.get<std::string>("type")},
                                     {"color", attrs.get("color", "#808080")},
                                     {"grams", attrs.get("used_g", 0.)}});
            }
        }
        if (meta["index"] != std::to_string(plate + 1))
            continue;
        auto prefix = "Metadata/plate_" + std::to_string(plate + 1);
        member(path, prefix + ".gcode");
        if (item.is_null()) {
            if (meta["printer_model_id"] != model || materials.empty())
                throw std::invalid_argument("The archive does not match this printer or lacks material information.");
            auto nozzle     = meta.at("nozzle_diameters").get<std::string>();
            size_t end      = 0;
            double diameter = std::stod(nozzle, &end);
            if (end != nozzle.size() || !(diameter > 0 && diameter < 2))
                throw std::invalid_argument("Expected one nozzle.");
            auto bounds = json::parse(member(path, prefix + ".json"));
            if (!bounds.at("bed_type").is_string() || bounds.at("bed_type").get_ref<const std::string&>().size() > 80)
                throw std::invalid_argument("Invalid plate type.");
            item = {{"plate", plate},
                    {"bed_type", bounds.at("bed_type")},
                    {"nozzle_diameters", {diameter}},
                    {"time", std::stod(meta.value("prediction", "0"))},
                    {"weight_g", std::stod(meta.value("weight", "0"))},
                    {"materials", materials}};
        }
        if (meta["label_object_enabled"] != "true")
            objects.clear();
        return objects;
    }
    throw std::invalid_argument("The selected plate has no slice information.");
}
} // namespace

PrintLibrary::PrintLibrary(const Path& data) : root(data / "print-library"), rows(Json::array())
{
    fs::create_directories(root);
#ifndef _WIN32
    fs::permissions(root, fs::perms::owner_all);
#endif
    if (fs::exists(root / "index.json"))
        rows = Json::parse(std::ifstream(root / "index.json"));
    if (!rows.is_array())
        throw std::runtime_error("Invalid print library.");
}
void PrintLibrary::save(const Json& next)
{
    auto temp = root / "index.tmp";
    std::ofstream out(temp, std::ios::binary);
    out.exceptions(std::ios::failbit | std::ios::badbit);
    out << next;
    out.close();
    fs::rename(temp, root / "index.json");
    rows = next;
}
fs::path PrintLibrary::file(const std::string& id) const
{
    if (id.size() != 24 || id.find_first_not_of("0123456789abcdef") != std::string::npos)
        throw std::invalid_argument("Invalid print identifier.");
    return root / (id + ".3mf");
}
fs::path PrintLibrary::archive(const Json& row) const { return file(row.at("archive")); }
json PrintLibrary::list(const std::string& device)
{
    std::lock_guard lock(mutex);
    auto result = Json::array();
    for (const auto& row : rows)
        if (row.at("device") == device)
            result.push_back(row);
    return result;
}
json PrintLibrary::find(const std::string& device, const std::string& id)
{
    std::lock_guard lock(mutex);
    for (const auto& row : rows)
        if (row.at("device") == device && row.at("id") == id)
            return row;
    throw std::invalid_argument("This job has been removed. Refresh the list.");
}
json PrintLibrary::retain(const std::string& device, const Path& source, Json plan, const std::string& sent)
{
    auto id   = key();
    auto path = file(id);
    try {
        fs::copy_file(source, path);
        auto& item          = plan["items"][0];
        const bool imported = item.is_null();
        auto objects        = describe(path, plan.at("plate"), item, plan.at("model_id"));
        if (!item.contains("name"))
            item["name"] = plan.at("printer");
        Json row{{"device", device}, {"id", id},          {"archive", id},
                 {"plan", plan},     {"created", now()},  {"status", sent.empty() ? "queued" : "requested"},
                 {"name", sent},     {"objects", objects}};
        if (imported)
            row["storage"] = plan.at("printer");
        std::lock_guard lock(mutex);
        auto next = rows;
        next.push_back(row);
        save(next);
        return row;
    } catch (...) {
        fs::remove(path);
        throw;
    }
}
json PrintLibrary::import_file(const std::string& device, const std::string& model, const std::string& name, const std::string& bytes)
{
    auto temp = root / (key() + ".part");
    try {
        std::ofstream out(temp, std::ios::binary);
        out.exceptions(std::ios::failbit | std::ios::badbit);
        out.write(bytes.data(), bytes.size());
        out.close();
        Json plan{{"model_id", model}, {"printer", name}, {"queue", ""}, {"revision", 0}, {"items", Json::array({nullptr})}};
        int index = 0;
        for (int i = 1; i <= 36; ++i) {
            try {
                member(temp, "Metadata/plate_" + std::to_string(i) + ".gcode");
            } catch (const std::invalid_argument&) {
                continue;
            }
            if (index)
                throw std::invalid_argument("Choose a single-plate sliced archive.");
            index = i;
        }
        if (!index)
            throw std::invalid_argument("This file has no sliced plate.");
        plan["plate"] = index - 1;
        auto result   = retain(device, temp, plan);
        fs::remove(temp);
        return result;
    } catch (...) {
        fs::remove(temp);
        throw;
    }
}
void PrintLibrary::move(const std::string& device, const std::string& id, const std::string& before)
{
    std::lock_guard lock(mutex);
    auto next   = rows;
    auto locate = [&](const std::string& target) {
        auto it = std::find_if(next.begin(), next.end(),
                               [&](const Json& r) { return r["device"] == device && r["id"] == target && r["status"] == "queued"; });
        if (it == next.end())
            throw std::invalid_argument("Queue changed. Refresh and retry.");
        return it;
    };
    auto it  = locate(id);
    auto row = *it;
    next.erase(it);
    next.insert(before.empty() ? next.end() : locate(before), row);
    save(next);
}
void PrintLibrary::remove(const std::string& device, const std::string& id)
{
    std::lock_guard lock(mutex);
    auto next = rows;
    for (auto it = next.begin(); it != next.end(); ++it) {
        if ((*it)["device"] != device || (*it)["id"] != id)
            continue;
        if ((*it)["status"] == "running")
            throw std::invalid_argument("Wait for the print to finish.");
        const auto path = archive(*it);
        next.erase(it);
        save(next);
        if (std::none_of(rows.begin(), rows.end(), [&](const Json& r) { return archive(r) == path; }))
            fs::remove(path);
        return;
    }
}
void PrintLibrary::sent(const Json& row, const std::string& name)
{
    std::lock_guard lock(mutex);
    auto next = rows;
    Json record{{"id", key()},
                {"archive", row.at("archive")},
                {"device", row.at("device")},
                {"objects", row.at("objects")},
                {"plan", row.at("plan")},
                {"name", name},
                {"created", now()},
                {"status", "requested"}};
    if (row.contains("storage"))
        record["storage"] = row.at("storage");
    for (size_t i = 0; i < next.size(); ++i)
        if (next[i].at("id") == row.at("id")) {
            auto& r = next[i];
            if (r["status"] == "queued")
                r = record;
            else
                next.push_back(record);
            save(next);
            return;
        }
    throw std::invalid_argument("Job removed.");
}
void PrintLibrary::observe(const std::string& device, const Json& state)
{
    const auto name = state.value("uploaded_name", "");
    if (name.empty())
        return;
    const auto status = state.value("gcode_state", "");
    std::lock_guard lock(mutex);
    for (size_t i = rows.size(); i-- > 0;) {
        const auto& row = rows[i];
        if (row.at("device") != device || row.at("name") != name || (row.at("status") != "requested" && row.at("status") != "running"))
            continue;
        auto next = row;
        if (row.at("status") == "requested" && (status == "RUNNING" || status == "PREPARE" || status == "PAUSE")) {
            next["status"]  = "running";
            next["started"] = now();
        } else if (row.at("status") == "running" && (status == "FINISH" || status == "FAILED" || status == "IDLE")) {
            next["status"] = status == "FINISH" ? "finished" : status == "FAILED" ? "failed" : "unknown";
            next["ended"]  = now();
        } else
            return;
        auto updated = rows;
        updated[i]   = next;
        save(updated);
        return;
    }
}
std::string PrintLibrary::image(const Json& row, const std::string& kind) const
{
    if (kind != "plate" && kind != "top" && kind != "pick")
        throw std::invalid_argument("Invalid image.");
    auto data = member(archive(row), "Metadata/" + kind + "_" + std::to_string(row.at("plan").at("plate").get<int>() + 1) + ".png");
    if (data.compare(0, 8, "\x89PNG\r\n\x1a\n") != 0)
        throw std::invalid_argument("Invalid thumbnail.");
    return data;
}
}} // namespace Slic3r::Web
