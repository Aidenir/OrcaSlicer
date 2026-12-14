#pragma once

#include <cstddef>
#include <cstdint>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

namespace Slic3r { namespace Web {

class HttpServer;

// Immutable binary data the client fetches by content hash, GET /api/v1/blobs/{hash}: the meshes of a
// project's volumes. A blob is kept while something holds a reference to it; the browser may cache it
// for good, since a hash always names the same bytes.
class BlobStore
{
public:
    using Bytes = std::shared_ptr<const std::vector<uint8_t>>;

    // Adds the bytes (or finds them, when already held), takes a reference to them and returns their hash.
    std::string add(std::vector<uint8_t> bytes, const std::string& content_type);
    // Drops a reference add() took; a blob nobody holds any more is freed.
    void  release(const std::string& hash);
    Bytes get(const std::string& hash) const;

    void add_routes(HttpServer& server);

private:
    struct Blob
    {
        Bytes                 bytes;
        std::string           content_type;
        size_t                references = 0;
    };
    mutable std::mutex          m_mutex;
    std::map<std::string, Blob> m_blobs;
};

}} // namespace Slic3r::Web
