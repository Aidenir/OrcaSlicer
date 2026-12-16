#pragma once
#include <filesystem>
#include <string>

namespace Slic3r { namespace Web {

bool camera_available();

class Camera
{
public:
    ~Camera();
    std::string frame(const std::filesystem::path& file);
private:
    int m_pid = -1, m_socket = -1;
    bool m_waiting = false;
};

}} // namespace Slic3r::Web
