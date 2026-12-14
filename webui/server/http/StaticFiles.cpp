#include "StaticFiles.hpp"

#include <algorithm>
#include <array>
#include <cctype>
#include <system_error>
#include <utility>

namespace Slic3r { namespace Web {

namespace fs = std::filesystem;

namespace {

int hex_value(char c)
{
    if (c >= '0' && c <= '9')
        return c - '0';
    if (c >= 'a' && c <= 'f')
        return c - 'a' + 10;
    if (c >= 'A' && c <= 'F')
        return c - 'A' + 10;
    return -1;
}

bool is_file(const fs::path& path)
{
    std::error_code ec;
    return fs::is_regular_file(path, ec);
}

} // namespace

std::optional<std::string> percent_decode(std::string_view text)
{
    std::string out;
    out.reserve(text.size());
    for (size_t i = 0; i < text.size(); ++i) {
        char c = text[i];
        if (c == '%') {
            if (i + 2 >= text.size())
                return std::nullopt;
            const int hi = hex_value(text[i + 1]);
            const int lo = hex_value(text[i + 2]);
            if (hi < 0 || lo < 0)
                return std::nullopt;
            c = char(hi * 16 + lo);
            i += 2;
        }
        if (c == '\0')
            return std::nullopt;
        out.push_back(c);
    }
    return out;
}

StaticFiles::StaticFiles(fs::path root) : m_root(std::move(root)) {}

std::optional<fs::path> StaticFiles::resolve(std::string_view target) const
{
    // The query and fragment play no part in which file is served.
    target = target.substr(0, target.find_first_of("?#"));
    if (target.empty() || target.front() != '/')
        return std::nullopt;

    const std::optional<std::string> decoded = percent_decode(target);
    if (!decoded)
        return std::nullopt;

    // Build the relative path one segment at a time and refuse anything that could leave the root:
    // "..", a backslash (a separator on Windows) or a drive / root name in any segment.
    fs::path relative;
    size_t   start = 1;
    while (start <= decoded->size()) {
        const size_t      end     = std::min(decoded->find('/', start), decoded->size());
        const std::string segment = decoded->substr(start, end - start);
        start                     = end + 1;
        if (segment.empty() || segment == ".")
            continue;
        if (segment == ".." || segment.find('\\') != std::string::npos || segment.find(':') != std::string::npos)
            return std::nullopt;
        relative /= fs::u8path(segment);
    }

    const fs::path index = m_root / "index.html";
    if (relative.empty())
        return is_file(index) ? std::optional<fs::path>(index) : std::nullopt;

    const fs::path candidate = m_root / relative;
    std::error_code ec;
    if (fs::is_directory(candidate, ec)) {
        const fs::path dir_index = candidate / "index.html";
        return is_file(dir_index) ? std::optional<fs::path>(dir_index) : std::nullopt;
    }
    if (is_file(candidate))
        return candidate;
    // A client-side route, not a missing asset: assets always have an extension.
    if (!relative.has_extension() && is_file(index))
        return index;
    return std::nullopt;
}

std::string_view mime_type(const fs::path& file)
{
    static constexpr std::array<std::pair<std::string_view, std::string_view>, 18> types{{
        {".html", "text/html; charset=utf-8"},
        {".htm", "text/html; charset=utf-8"},
        {".css", "text/css; charset=utf-8"},
        {".js", "text/javascript; charset=utf-8"},
        {".mjs", "text/javascript; charset=utf-8"},
        {".json", "application/json"},
        {".map", "application/json"},
        {".wasm", "application/wasm"},
        {".svg", "image/svg+xml"},
        {".png", "image/png"},
        {".jpg", "image/jpeg"},
        {".jpeg", "image/jpeg"},
        {".gif", "image/gif"},
        {".webp", "image/webp"},
        {".ico", "image/x-icon"},
        {".woff2", "font/woff2"},
        {".woff", "font/woff"},
        {".txt", "text/plain; charset=utf-8"},
    }};
    std::string ext = file.extension().string();
    std::transform(ext.begin(), ext.end(), ext.begin(), [](unsigned char c) { return char(std::tolower(c)); });
    for (const auto& [e, type] : types)
        if (e == ext)
            return type;
    return "application/octet-stream";
}

}} // namespace Slic3r::Web
