#include "MeshBlob.hpp"

#include "admesh/stl.h"

#include <cstring>
#include <iomanip>
#include <sstream>

namespace Slic3r { namespace Web {

namespace {

void put_u32(std::vector<uint8_t>& out, uint32_t v)
{
    for (int i = 0; i < 4; ++i)
        out.push_back(uint8_t(v >> (8 * i)));
}

void put_f32(std::vector<uint8_t>& out, float f)
{
    uint32_t v;
    std::memcpy(&v, &f, sizeof v);
    put_u32(out, v);
}

} // namespace

std::vector<uint8_t> encode_mesh(const indexed_triangle_set& its)
{
    std::vector<uint8_t> out;
    out.reserve(16 + its.vertices.size() * 12 + its.indices.size() * 12);
    out.insert(out.end(), {'O', 'M', 'S', 'H'});
    put_u32(out, 1);
    put_u32(out, uint32_t(its.vertices.size()));
    put_u32(out, uint32_t(its.indices.size()));
    for (const stl_vertex& v : its.vertices)
        for (int i = 0; i < 3; ++i)
            put_f32(out, v[i]);
    for (const stl_triangle_vertex_indices& t : its.indices)
        for (int i = 0; i < 3; ++i)
            put_u32(out, uint32_t(t[i]));
    return out;
}

std::string content_hash(const std::vector<uint8_t>& bytes)
{
    uint64_t a = 0xcbf29ce484222325ull, b = 0x84222325cbf29ce4ull;
    for (uint8_t byte : bytes) {
        a = (a ^ byte) * 0x100000001b3ull;
        b = (b ^ uint8_t(byte + 0x5b)) * 0x100000001b3ull;
    }
    std::ostringstream s;
    s << std::hex << std::setfill('0') << std::setw(16) << a << std::setw(16) << (b ^ bytes.size());
    return s.str();
}

}} // namespace Slic3r::Web
