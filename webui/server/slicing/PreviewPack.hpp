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

}} // namespace Slic3r::Web
