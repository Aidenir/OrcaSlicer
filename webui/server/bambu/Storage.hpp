#pragma once

#include <filesystem>
#include <string>

namespace Slic3r { namespace Web {

class JobContext;

// Configured by the server operator only. Never accept a destination or credentials from HTTP.
class BambuStorage
{
public:
    explicit BambuStorage(const std::filesystem::path& file);
    const std::string& model() const { return m_model; }
    const std::string& name() const { return m_name; }
    std::string upload(const std::string& archive, int plate, JobContext& ctx) const;

private:
    std::string m_model, m_name, m_serial, m_address, m_code, m_ca;
    int m_port;
};

}} // namespace Slic3r::Web
