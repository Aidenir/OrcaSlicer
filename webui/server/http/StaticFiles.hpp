#pragma once

#include <filesystem>
#include <optional>
#include <string>
#include <string_view>

namespace Slic3r { namespace Web {

// Maps request targets onto files under one root directory: the built web client.
class StaticFiles
{
public:
    explicit StaticFiles(std::filesystem::path root);

    const std::filesystem::path& root() const { return m_root; }

    // The file a request target names, or nothing when the target is malformed or escapes the root.
    // "/" and directories give their index.html. A path that names no file and has no extension
    // gives the root index.html, so the client's own routes (/prepare, /device/…) load the app.
    std::optional<std::filesystem::path> resolve(std::string_view target) const;

private:
    std::filesystem::path m_root;
};

// Decodes %XX escapes. Nothing when an escape is malformed or decodes to NUL.
std::optional<std::string> percent_decode(std::string_view text);

// The Content-Type for a file name, by extension; application/octet-stream when unknown.
std::string_view mime_type(const std::filesystem::path& file);

}} // namespace Slic3r::Web
