#pragma once
#include <filesystem>
#include <mutex>
#include <nlohmann/json.hpp>
#include <string>

namespace Slic3r { namespace Web {

// One index for this installation. Keep immutable sliced plates outside the project cache.
class PrintLibrary
{
    using Json = nlohmann::json;
    using Path = std::filesystem::path;
    Path root;
    std::mutex mutex;
    Json rows;
    void save(const Json& next);
    Path file(const std::string& key) const;

public:
    explicit PrintLibrary(const Path& data);
    Json list(const std::string& device);
    Json find(const std::string& device, const std::string& key);
    Json retain(const std::string& device, const Path& source, Json plan, const std::string& sent = {});
    Json import_file(const std::string& device, const std::string& model, const std::string& name, const std::string& bytes);
    void move(const std::string& device, const std::string& key, const std::string& before);
    void remove(const std::string& device, const std::string& key);
    void sent(const Json& row, const std::string& name);
    void observe(const std::string& device, const Json& state);
    std::string image(const Json& row, const std::string& kind) const;
    Path archive(const Json& row) const;
};

}} // namespace Slic3r::Web
