#include "Camera.hpp"

#ifdef __linux__
#include <cerrno>
#include <csignal>
#include <fcntl.h>
#include <stdexcept>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

namespace Slic3r { namespace Web {

#ifdef __linux__
static std::filesystem::path helper()
{
    return std::filesystem::read_symlink("/proc/self/exe").parent_path() / "camera.py";
}

bool camera_available()
{
    return std::filesystem::is_regular_file(helper()) && access("/usr/bin/python3", X_OK) == 0;
}

Camera::~Camera()
{
    if (m_socket >= 0)
        close(m_socket);
    if (m_pid > 0) {
        kill(m_pid, SIGKILL);
        while (waitpid(m_pid, nullptr, 0) < 0 && errno == EINTR) {}
    }
}

std::string Camera::frame(const std::filesystem::path& file)
{
    if (m_pid > 0 && waitpid(m_pid, nullptr, WNOHANG) == m_pid) {
        close(m_socket);
        m_socket = m_pid = -1;
        m_waiting = false;
    }
    if (m_pid < 0) {
        const auto script = helper();
        int fd[2];
        if (socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, fd))
            throw std::runtime_error("Camera socket unavailable.");
        m_pid = fork();
        if (m_pid == 0) {
            const int sink = open("/dev/null", O_WRONLY);
            if (sink < 0 || dup2(fd[1], 0) < 0 || dup2(sink, 1) < 0 || dup2(sink, 2) < 0)
                _exit(1);
            execl("/usr/bin/python3", "python3", "-I", script.c_str(), file.c_str(), static_cast<char*>(nullptr));
            _exit(1);
        }
        close(fd[1]);
        if (m_pid < 0) {
            close(fd[0]);
            throw std::runtime_error("Camera worker unavailable.");
        }
        m_socket = fd[0];
    }
    // Never block the HTTP thread on a new stream. The worker exits on idle.
    if (!m_waiting && send(m_socket, "?", 1, MSG_NOSIGNAL | MSG_DONTWAIT) != 1)
        throw std::runtime_error("Camera unavailable.");
    m_waiting = true;
    std::string image(256 * 1024, '\0');
    auto count = recv(m_socket, image.data(), image.size(), MSG_DONTWAIT);
    if (count < 0 && (errno == EAGAIN || errno == EWOULDBLOCK))
        return {};
    m_waiting = false;
    if (count < 1)
        throw std::runtime_error("Camera disconnected.");
    if (count == 1)
        return {};
    image.resize(count);
    return image;
}
#else
bool camera_available() { return false; }
Camera::~Camera() = default;
std::string Camera::frame(const std::filesystem::path&) { return {}; }
#endif

}} // namespace Slic3r::Web
