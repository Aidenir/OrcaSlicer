#pragma once

// The toolpaths of a sliced plate as orca-server sends them to the client's viewer: libvgcode's
// GCodeInputData in a little-endian binary form (webui/protocol/binary.md). Used by the server,
// which writes it, and by the WebAssembly build of libvgcode, which reads it.

#include <cstddef>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <vector>

namespace libvgcode {
struct GCodeInputData;
}

namespace Slic3r { namespace Web {

constexpr uint32_t TOOLPATH_FORMAT_VERSION = 1;

class ToolpathFormatError : public std::runtime_error
{
public:
    explicit ToolpathFormatError(const std::string& what) : std::runtime_error(what) {}
};

std::vector<uint8_t> write_toolpaths(const libvgcode::GCodeInputData& data);

// Throws ToolpathFormatError when the data is not in this format, is of a newer version, or is cut short.
libvgcode::GCodeInputData read_toolpaths(const uint8_t* bytes, size_t size);

}} // namespace Slic3r::Web
