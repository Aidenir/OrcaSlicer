#include "BambuService.hpp"
#include "slic3r/Utils/bambu_networking.hpp"

#include <map>
#include <set>

namespace Slic3r { namespace Web {

// Use the same ABI whitelist as BBLNetworkPlugin. File presence alone never
// implies that a binary is trusted, loadable or licensed for use.
nlohmann::json bambu_plugin_inventory(const std::filesystem::path& plugins)
{
    namespace fs = std::filesystem;
    using nlohmann::json;
#ifdef _WIN32
    const std::string prefix = BAMBU_NETWORK_LIBRARY "_", suffix = ".dll";
#elif defined(__APPLE__)
    const std::string prefix = "lib" BAMBU_NETWORK_LIBRARY "_", suffix = ".dylib";
#else
    const std::string prefix = "lib" BAMBU_NETWORK_LIBRARY "_", suffix = ".so";
#endif
    std::map<std::string, std::set<std::string>> files;
    std::error_code ec;
    for (fs::directory_iterator it(plugins, ec), end; !ec && it != end; it.increment(ec)) {
        const auto& path = it->path();
        const auto name = path.stem().u8string();
        if (path.extension() != suffix || name.compare(0, prefix.size(), prefix) != 0 || !it->is_regular_file(ec))
            continue;
        const auto version = name.substr(prefix.size());
        const auto index = find_network_version_index(version);
        if (index == AVAILABLE_NETWORK_VERSIONS_COUNT)
            continue;
        const std::string base = AVAILABLE_NETWORK_VERSIONS[index].version;
        if (version == base || (version.size() == base.size() + 3 && version[base.size()] == '.' &&
                                version.find_first_not_of("0123456789", base.size() + 1) == std::string::npos))
            files[base].insert(version);
    }
    json versions = json::array();
    for (const auto& entry : AVAILABLE_NETWORK_VERSIONS)
        versions.push_back({{"series", entry.version}, {"latest", entry.is_latest}, {"files", files[entry.version]}});
    return versions;
}

}} // namespace Slic3r::Web
