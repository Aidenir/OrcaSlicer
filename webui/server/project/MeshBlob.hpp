#pragma once
// A volume's mesh in the mesh wire format (webui/protocol/binary.md, "Meshes"), and the content hash
// blobs are named by.
#include <cstdint>
#include <string>
#include <vector>

struct indexed_triangle_set;

namespace Slic3r { namespace Web {

std::vector<uint8_t> encode_mesh(const indexed_triangle_set& its);

// 32 hex digits naming `bytes`: two independent 64-bit FNV-1a hashes. Not cryptographic: blobs are
// the server's own data, named so that the browser can cache them for good.
std::string content_hash(const std::vector<uint8_t>& bytes);

}} // namespace Slic3r::Web
