#pragma once

#include <nlohmann/json.hpp>

#include <atomic>
#include <chrono>
#include <cstddef>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

namespace Slic3r { namespace Web {

class EventBus;
class HttpServer;

// Thrown by JobContext::throw_if_cancelled(), and by work that stops because it was cancelled.
class JobCancelled : public std::runtime_error
{
public:
    JobCancelled() : std::runtime_error("cancelled") {}
};

// What a job's work reports through, from its own thread.
class JobContext
{
public:
    virtual ~JobContext() = default;
    virtual const std::string& id() const = 0;
    // percent 0–100. Reported to clients at most every 50 ms, besides changes of message.
    virtual void progress(int percent, const std::string& message) = 0;
    virtual void warning(nlohmann::json warning)                    = 0;
    virtual bool cancelled() const                                  = 0;
    void         throw_if_cancelled() const
    {
        if (cancelled())
            throw JobCancelled();
    }
    // Called once when the job is cancelled, from the thread that cancels it, or at once from this
    // call when the job has been cancelled already: for work that waits in code with a cancel hook
    // of its own, such as Print::cancel().
    virtual void on_cancel(std::function<void()> hook) = 0;
};

// Long-running work the client starts and watches: slicing, exports, uploads. Each job runs on a
// thread of its own and reports to every client on the event bus (job.started, job.progress,
// job.warning, job.finished; webui/protocol/events.md). Finished jobs are kept, the latest
// `keep_finished` of them, for clients that ask after the fact.
class JobRegistry
{
public:
    // Returns the job's result, which job.finished carries. Throws JobCancelled to end as cancelled,
    // anything else to end as failed with that message.
    using Work = std::function<nlohmann::json(JobContext&)>;

    explicit JobRegistry(EventBus& events, std::size_t keep_finished = 64);
    // Cancels the jobs still running and waits for them.
    ~JobRegistry();
    JobRegistry(const JobRegistry&)            = delete;
    JobRegistry& operator=(const JobRegistry&) = delete;

    // `kind` names what the job does ("slice"); `info` is what the client needs to show it.
    std::string start(const std::string& kind, nlohmann::json info, Work work);
    // False when there is no such job or it has finished.
    bool                          cancel(const std::string& id);
    std::optional<nlohmann::json> get(const std::string& id) const;
    nlohmann::json                list() const;
    // Waits for a job to finish; for tests and shutdown. False on timeout.
    bool wait(const std::string& id, std::chrono::milliseconds timeout) const;

    // GET /api/v1/jobs, GET /api/v1/jobs/{id}, POST /api/v1/jobs/{id}/cancel.
    void add_routes(HttpServer& server);

    struct Job; // public only so JobRegistry.cpp can name it

private:
    void finished(const std::shared_ptr<Job>& job);
    void join_finished_threads();

    EventBus&                                   m_events;
    std::size_t                                 m_keep_finished;
    mutable std::mutex                          m_mutex;
    std::map<uint64_t, std::shared_ptr<Job>>    m_jobs; // by number, oldest first
    uint64_t                                    m_next = 1;
    // The threads of jobs dropped from m_jobs. A job's thread never joins another's, which could
    // wait in a circle; these are joined by start() and the destructor.
    std::vector<std::thread>                    m_done_threads;
};

}} // namespace Slic3r::Web
