#pragma once

#include <filesystem>
#include <string>
#include <vector>

namespace Slic3r { namespace Web {

class JobContext;

// Only the server chooses the CA, ports and storage destination.
class BambuLanConfig
{
public:
    explicit BambuLanConfig(const std::filesystem::path& file);
    const std::string& model() const { return m_model; }
    const std::string& name() const { return m_name; }

protected:
    std::string m_model, m_name, m_serial, m_address, m_code, m_ca;
    int m_port, m_mqtt_port;
    bool m_https = false;
    std::string m_moon_ca;
};

class BambuStorage : public BambuLanConfig
{
public:
    explicit BambuStorage(const std::filesystem::path& file);
    std::vector<std::string> list(bool timelapse, JobContext& ctx) const;
    std::string file(bool timelapse, const std::string& name, bool remove, JobContext& ctx) const;
    std::string upload(const std::string& archive, int plate, JobContext& ctx) const;

private:
    template<class Setup>
    void transfer(const std::string& path, JobContext& ctx, Setup setup) const;
};

}} // namespace Slic3r::Web
