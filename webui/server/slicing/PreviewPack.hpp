#pragma once

#include <miniz/miniz.h>

#include <cstddef>
#include <string>

namespace Slic3r { namespace Web {

// Toolpath vertices are 76 bytes of mostly slowly changing fields. Storing byte 0 of every vertex, then
// byte 1 and so on, makes the deflate stream about a third smaller than packing the vertices as they are.
// The result is plain binary data, not a Content-Encoding, so a proxy in between (Home Assistant's ingress
// inflates such bodies and forwards them unpacked) cannot undo it. Layout: the byte planes of the whole
// vertices, then the bytes left over, as one zlib stream.
inline constexpr size_t PREVIEW_VERTEX_BYTES = 76;

// Packs `bytes`, or leaves it alone and returns false if packing does not make it smaller.
inline bool pack_preview(std::string& bytes)
{
    const size_t rows = bytes.size() / PREVIEW_VERTEX_BYTES;
    if (rows == 0)
        return false;
    std::string planes(bytes.size(), '\0');
    for (size_t c = 0; c < PREVIEW_VERTEX_BYTES; ++c)
        for (size_t r = 0; r < rows; ++r)
            planes[c * rows + r] = bytes[r * PREVIEW_VERTEX_BYTES + c];
    planes.replace(rows * PREVIEW_VERTEX_BYTES, std::string::npos, bytes, rows * PREVIEW_VERTEX_BYTES, std::string::npos);

    mz_ulong size = mz_compressBound(planes.size());
    std::string packed(size, '\0');
    if (mz_compress2(reinterpret_cast<unsigned char*>(packed.data()), &size,
                     reinterpret_cast<const unsigned char*>(planes.data()), planes.size(), 6) != MZ_OK ||
        size >= bytes.size())
        return false;
    packed.resize(size);
    bytes.swap(packed);
    return true;
}

/// The query of a toolpath chunk request: `deflate=1` compresses it for HTTP, `pack=1` packs it, and
/// `count=N` (1 to 16, only with `pack=1`) sends the N chunks from the requested one in one body. The
/// pairs may come in any order; others are ignored. When both `pack` and `deflate` are given, `pack` wins, and a
/// chunk that packing does not shrink is sent as it is (compressed for HTTP if `deflate` was asked).
struct PreviewQuery
{
    bool   valid    = true;
    bool   compress = false;
    bool   pack     = false;
    size_t count    = 1;
};

inline PreviewQuery parse_preview_query(const std::string& query)
{
    PreviewQuery out;
    bool has_count = false;
    for (size_t at = 0; at <= query.size();) {
        size_t end = query.find('&', at);
        if (end == std::string::npos)
            end = query.size();
        const std::string pair = query.substr(at, end - at);
        const size_t equals = pair.find('=');
        const std::string key = pair.substr(0, equals);
        const std::string value = equals == std::string::npos ? std::string() : pair.substr(equals + 1);
        if (key == "pack")
            out.pack = value == "1";
        else if (key == "deflate")
            out.compress = value == "1";
        else if (key == "count") {
            has_count = true;
            if (value.empty() || value.size() > 2 || value.find_first_not_of("0123456789") != std::string::npos)
                out.valid = false;
            else
                out.count = std::stoul(value);
        }
        at = end + 1;
    }
    if (has_count && !out.pack)
        out.valid = false;
    if (out.count < 1 || out.count > 16)
        out.valid = false;
    return out;
}

}} // namespace Slic3r::Web
