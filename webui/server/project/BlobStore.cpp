#include "BlobStore.hpp"

#include "MeshBlob.hpp"
#include "http/HttpServer.hpp"

#include <utility>

namespace Slic3r { namespace Web {

std::string BlobStore::add(std::vector<uint8_t> bytes, const std::string& content_type)
{
    std::string hash = content_hash(bytes);
    std::lock_guard lock(m_mutex);
    Blob& blob = m_blobs[hash];
    if (!blob.bytes) {
        blob.bytes        = std::make_shared<const std::vector<uint8_t>>(std::move(bytes));
        blob.content_type = content_type;
    }
    ++blob.references;
    return hash;
}

void BlobStore::release(const std::string& hash)
{
    std::lock_guard lock(m_mutex);
    if (const auto it = m_blobs.find(hash); it != m_blobs.end() && --it->second.references == 0)
        m_blobs.erase(it);
}

BlobStore::Bytes BlobStore::get(const std::string& hash) const
{
    std::lock_guard lock(m_mutex);
    const auto it = m_blobs.find(hash);
    return it == m_blobs.end() ? nullptr : it->second.bytes;
}

void BlobStore::add_routes(HttpServer& server)
{
    server.route("GET", "/api/v1/blobs/{hash}", [this](const HttpRequest& req) {
        const std::string& hash = req.params.at("hash");
        std::string        content_type;
        Bytes              bytes;
        {
            std::lock_guard lock(m_mutex);
            if (const auto it = m_blobs.find(hash); it != m_blobs.end()) {
                bytes        = it->second.bytes;
                content_type = it->second.content_type;
            }
        }
        if (!bytes)
            return HttpResponse::error(404, "not_found", "No blob " + hash + ".");
        HttpResponse res{200, content_type, std::string(bytes->begin(), bytes->end()), {}};
        res.headers.emplace_back("Cache-Control", "public, max-age=31536000, immutable");
        return res;
    });
}

}} // namespace Slic3r::Web
