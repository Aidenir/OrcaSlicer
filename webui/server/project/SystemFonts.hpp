#pragma once

#include <cstdlib>
#include <filesystem>
#include <map>
#include <string>
#include <system_error>
#include <vector>

namespace Slic3r::Web {

// Match only files found in trusted font directories. A project may supply a
// display name, never a path for the embossing engine to open.
inline const std::map<std::string, std::string>& system_fonts()
{
    static const auto fonts = [] {
        namespace fs = std::filesystem;
        std::map<std::string, std::string> result;
#ifdef _WIN32
        std::vector<fs::path> roots;
        if (const auto* windows = std::getenv("WINDIR"))
            roots.push_back(fs::path(windows) / "Fonts");
#elif defined(__APPLE__)
        std::vector<fs::path> roots{"/Library/Fonts", "/System/Library/Fonts"};
#else
        std::vector<fs::path> roots{"/usr/share/fonts", "/usr/local/share/fonts"};
#endif
        for (const auto& root : roots) {
            std::error_code ec;
            fs::recursive_directory_iterator it(root, fs::directory_options::skip_permission_denied, ec), end;
            for (; !ec && it != end && result.size() < 2048; it.increment(ec)) {
                const auto& file = it->path();
                if (it->is_symlink(ec) || !it->is_regular_file(ec))
                    continue;
                if (file.extension() == ".ttf" || file.extension() == ".otf" || file.extension() == ".TTF")
                    result.emplace(file.stem().u8string(), file.u8string());
            }
        }
        return result;
    }();
    return fonts;
}

} // namespace Slic3r::Web
