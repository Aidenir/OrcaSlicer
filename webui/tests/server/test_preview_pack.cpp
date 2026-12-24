#include "slicing/PreviewPack.hpp"

#include <catch2/catch_test_macros.hpp>

#include <cstdint>
#include <string>

using namespace Slic3r::Web;

namespace {

std::string inflate(const std::string& packed, size_t size)
{
    std::string out(size, '\0');
    mz_ulong length = out.size();
    REQUIRE(mz_uncompress(reinterpret_cast<unsigned char*>(out.data()), &length,
                          reinterpret_cast<const unsigned char*>(packed.data()), packed.size()) == MZ_OK);
    REQUIRE(length == size);
    return out;
}

// Vertices whose fields change slowly, as a toolpath's do.
std::string vertices(size_t count, size_t extra = 0)
{
    std::string bytes(count * PREVIEW_VERTEX_BYTES + extra, '\0');
    for (size_t i = 0; i < bytes.size(); ++i)
        bytes[i] = static_cast<char>((i % PREVIEW_VERTEX_BYTES) * 3 + (i / PREVIEW_VERTEX_BYTES) / 50);
    return bytes;
}

} // namespace

TEST_CASE("A packed preview chunk holds the byte planes of its vertices, then the leftover bytes", "[preview-pack]")
{
    const size_t rows = 400, extra = 31; // a chunk need not end on a vertex
    const std::string original = vertices(rows, extra);
    std::string bytes = original;

    REQUIRE(pack_preview(bytes));
    REQUIRE(bytes.size() < original.size());

    // Read back the layout independently of the packer: plane c is byte c of every vertex.
    const std::string planes = inflate(bytes, original.size());
    for (size_t c = 0; c < PREVIEW_VERTEX_BYTES; ++c)
        for (size_t r = 0; r < rows; ++r)
            REQUIRE(planes[c * rows + r] == original[r * PREVIEW_VERTEX_BYTES + c]);
    REQUIRE(planes.substr(rows * PREVIEW_VERTEX_BYTES) == original.substr(rows * PREVIEW_VERTEX_BYTES));
}

TEST_CASE("A chunk that is a whole number of vertices packs without leftover bytes", "[preview-pack]")
{
    const std::string original = vertices(200);
    std::string bytes = original;
    REQUIRE(pack_preview(bytes));
    const std::string planes = inflate(bytes, original.size());
    REQUIRE(planes[0] == original[0]);
    REQUIRE(planes[200] == original[1]); // byte 1 of the first vertex starts the second plane
}

TEST_CASE("Packing leaves a chunk alone when it would not be smaller or holds no whole vertex", "[preview-pack]")
{
    // Pseudo-random bytes do not compress.
    std::string noise(PREVIEW_VERTEX_BYTES * 300, '\0');
    uint32_t seed = 12345;
    for (auto& c : noise) {
        seed = seed * 1664525u + 1013904223u;
        c = static_cast<char>(seed >> 24);
    }
    const std::string noise_before = noise;
    REQUIRE_FALSE(pack_preview(noise));
    REQUIRE(noise == noise_before);

    std::string short_chunk(PREVIEW_VERTEX_BYTES - 1, 'x');
    REQUIRE_FALSE(pack_preview(short_chunk));
    REQUIRE(short_chunk == std::string(PREVIEW_VERTEX_BYTES - 1, 'x'));

    std::string empty;
    REQUIRE_FALSE(pack_preview(empty));
    REQUIRE(empty.empty());
}

TEST_CASE("A span of several chunks packs as one chunk", "[preview-pack]")
{
    // The server packs chunks i to i+N-1 as one body, whatever their boundaries.
    const std::string original = vertices(3000, 17);
    std::string bytes = original;
    REQUIRE(pack_preview(bytes));
    REQUIRE(bytes.size() * 5 < original.size());
}

TEST_CASE("A chunk request's query is read in any order and refuses a bad count", "[preview-pack]")
{
    auto q = parse_preview_query("");
    REQUIRE((q.valid && !q.pack && !q.compress && q.count == 1));
    q = parse_preview_query("deflate=1");
    REQUIRE((q.valid && q.compress && !q.pack));
    q = parse_preview_query("pack=1");
    REQUIRE((q.valid && q.pack && q.count == 1));
    q = parse_preview_query("pack=1&count=16");
    REQUIRE((q.valid && q.pack && q.count == 16));
    q = parse_preview_query("count=4&pack=1");
    REQUIRE((q.valid && q.pack && q.count == 4));
    q = parse_preview_query("pack=1&deflate=1&other=x");
    REQUIRE((q.valid && q.pack && q.compress));
    for (const char* bad : {"count=2", "pack=1&count=0", "pack=1&count=17", "pack=1&count=", "pack=1&count=1x", "pack=1&count=100"})
        REQUIRE_FALSE(parse_preview_query(bad).valid);
    REQUIRE_FALSE(parse_preview_query("pack=0&count=2").valid);
}
