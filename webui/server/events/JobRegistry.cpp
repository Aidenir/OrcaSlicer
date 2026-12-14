#include "JobRegistry.hpp"

#include "EventBus.hpp"
#include "http/HttpServer.hpp"

#include <algorithm>
#include <condition_variable>
#include <exception>
#include <thread>
#include <utility>
#include <vector>

namespace Slic3r { namespace Web {

namespace {

constexpr auto PROGRESS_INTERVAL = std::chrono::milliseconds(50);

int64_t unix_ms()
{
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
}

} // namespace

struct JobRegistry::Job : JobContext
{
    EventBus&      events;
    std::string    job_id;
    std::string    kind;
    nlohmann::json info;
    int64_t        created = unix_ms();
    std::thread    thread;

    mutable std::mutex              mutex;
    std::condition_variable         done_cv;
    std::string                     state = "running"; // running, done, failed, cancelled
    int                             percent = 0;
    std::string                     message;
    nlohmann::json                  warnings = nlohmann::json::array();
    nlohmann::json                  result;
    std::string                     error;
    std::atomic<bool>               cancel_requested{false};
    std::function<void()>           cancel_hook;
    std::chrono::steady_clock::time_point last_report{};

    Job(EventBus& bus, std::string id_, std::string kind_, nlohmann::json info_)
        : events(bus), job_id(std::move(id_)), kind(std::move(kind_)), info(std::move(info_))
    {}

    const std::string& id() const override { return job_id; }

    void progress(int pct, const std::string& msg) override
    {
        pct = std::max(0, std::min(100, pct));
        const auto now = std::chrono::steady_clock::now();
        {
            std::lock_guard<std::mutex> lock(mutex);
            const bool changed_message = msg != message;
            if (pct == percent && !changed_message)
                return;
            percent = pct;
            message = msg;
            if (!changed_message && now - last_report < PROGRESS_INTERVAL)
                return;
            last_report = now;
        }
        events.publish("job.progress", {{"id", job_id}, {"percent", pct}, {"message", msg}});
    }

    void warning(nlohmann::json w) override
    {
        {
            std::lock_guard<std::mutex> lock(mutex);
            warnings.push_back(w);
        }
        events.publish("job.warning", {{"id", job_id}, {"warning", std::move(w)}});
    }

    bool cancelled() const override { return cancel_requested.load(); }

    void on_cancel(std::function<void()> hook) override
    {
        {
            std::lock_guard<std::mutex> lock(mutex);
            if (!cancel_requested) {
                cancel_hook = std::move(hook);
                return;
            }
        }
        // cancelled before the hook was set
        if (hook)
            hook();
    }

    // False when the job has already finished, or was already cancelled.
    bool request_cancel()
    {
        std::function<void()> hook;
        {
            std::lock_guard<std::mutex> lock(mutex);
            if (state != "running" || cancel_requested.exchange(true))
                return false;
            hook = cancel_hook;
        }
        if (hook)
            hook();
        return true;
    }

    nlohmann::json to_json() const
    {
        std::lock_guard<std::mutex> lock(mutex);
        nlohmann::json j{{"id", job_id}, {"kind", kind},       {"info", info},         {"state", state},
                         {"percent", percent}, {"message", message}, {"warnings", warnings}, {"created", created}};
        if (state == "done")
            j["result"] = result;
        if (state == "failed")
            j["error"] = error;
        return j;
    }

    bool finished() const
    {
        std::lock_guard<std::mutex> lock(mutex);
        return state != "running";
    }
};

JobRegistry::JobRegistry(EventBus& events, std::size_t keep_finished) : m_events(events), m_keep_finished(keep_finished) {}

JobRegistry::~JobRegistry()
{
    std::vector<std::shared_ptr<Job>> jobs;
    {
        std::lock_guard<std::mutex> lock(m_mutex);
        for (auto& [n, job] : m_jobs)
            jobs.push_back(job);
    }
    for (const auto& job : jobs)
        job->request_cancel();
    // A finishing job may still move another's thread into m_done_threads: take every thread
    // until none is left.
    for (;;) {
        std::vector<std::thread> threads;
        {
            std::lock_guard<std::mutex> lock(m_mutex);
            threads.swap(m_done_threads);
            for (auto& [n, job] : m_jobs)
                if (job->thread.joinable())
                    threads.push_back(std::move(job->thread));
        }
        if (threads.empty())
            break;
        for (std::thread& thread : threads)
            thread.join();
    }
}

void JobRegistry::join_finished_threads()
{
    std::vector<std::thread> threads;
    {
        std::lock_guard<std::mutex> lock(m_mutex);
        threads.swap(m_done_threads);
    }
    for (std::thread& thread : threads)
        thread.join();
}

std::string JobRegistry::start(const std::string& kind, nlohmann::json info, Work work)
{
    join_finished_threads();
    std::shared_ptr<Job> job;
    uint64_t             n = 0;
    {
        std::lock_guard<std::mutex> lock(m_mutex);
        n   = m_next++;
        job = std::make_shared<Job>(m_events, std::to_string(n), kind, std::move(info));
    }
    // Before the thread starts, so that no event of the job comes before it.
    m_events.publish("job.started", job->to_json());
    std::lock_guard<std::mutex> lock(m_mutex);
    m_jobs.emplace(n, job);
    // Under m_mutex, like every other use of job->thread; the job's own finished() waits for it.
    job->thread = std::thread([this, job, work = std::move(work)] {
        std::string    state = "done", error;
        nlohmann::json result;
        try {
            result = work(*job);
            if (job->cancelled())
                state = "cancelled";
        } catch (const JobCancelled&) {
            state = "cancelled";
        } catch (const std::exception& ex) {
            state = job->cancelled() ? "cancelled" : "failed";
            error = ex.what();
        } catch (...) {
            state = job->cancelled() ? "cancelled" : "failed";
            error = "unknown error";
        }
        {
            std::lock_guard<std::mutex> lock(job->mutex);
            job->state  = state;
            job->result = std::move(result);
            job->error  = std::move(error);
            if (state == "done")
                job->percent = 100;
        }
        job->done_cv.notify_all();
        finished(job);
    });
    return job->job_id;
}

void JobRegistry::finished(const std::shared_ptr<Job>& job)
{
    m_events.publish("job.finished", job->to_json());

    // Drop the oldest finished jobs beyond the limit, keeping their threads to be joined.
    std::lock_guard<std::mutex> lock(m_mutex);
    std::size_t finished_count = 0;
    for (const auto& [n, j] : m_jobs)
        finished_count += j->finished() ? 1 : 0;
    for (auto it = m_jobs.begin(); it != m_jobs.end() && finished_count > m_keep_finished;) {
        if (it->second->finished()) {
            if (it->second->thread.joinable())
                m_done_threads.push_back(std::move(it->second->thread));
            it = m_jobs.erase(it);
            --finished_count;
        } else {
            ++it;
        }
    }
}

bool JobRegistry::cancel(const std::string& id)
{
    std::shared_ptr<Job> job;
    {
        std::lock_guard<std::mutex> lock(m_mutex);
        for (const auto& [n, j] : m_jobs)
            if (j->job_id == id)
                job = j;
    }
    return job && job->request_cancel();
}

std::optional<nlohmann::json> JobRegistry::get(const std::string& id) const
{
    std::lock_guard<std::mutex> lock(m_mutex);
    for (const auto& [n, job] : m_jobs)
        if (job->job_id == id)
            return job->to_json();
    return std::nullopt;
}

nlohmann::json JobRegistry::list() const
{
    std::lock_guard<std::mutex> lock(m_mutex);
    nlohmann::json jobs = nlohmann::json::array();
    for (const auto& [n, job] : m_jobs)
        jobs.push_back(job->to_json());
    return jobs;
}

bool JobRegistry::wait(const std::string& id, std::chrono::milliseconds timeout) const
{
    std::shared_ptr<Job> job;
    {
        std::lock_guard<std::mutex> lock(m_mutex);
        for (const auto& [n, j] : m_jobs)
            if (j->job_id == id)
                job = j;
    }
    if (!job)
        return true; // finished and dropped
    std::unique_lock<std::mutex> lock(job->mutex);
    return job->done_cv.wait_for(lock, timeout, [&] { return job->state != "running"; });
}

void JobRegistry::add_routes(HttpServer& server)
{
    server.route("GET", "/api/v1/jobs", [this](const HttpRequest&) {
        return HttpResponse::json(200, nlohmann::json{{"jobs", list()}}.dump());
    });
    server.route("GET", "/api/v1/jobs/{id}", [this](const HttpRequest& req) {
        const auto job = get(req.params.at("id"));
        return job ? HttpResponse::json(200, job->dump()) : HttpResponse::error(404, "not_found", "No job " + req.params.at("id") + ".");
    });
    server.route("POST", "/api/v1/jobs/{id}/cancel", [this](const HttpRequest& req) {
        const std::string& id = req.params.at("id");
        if (cancel(id))
            return HttpResponse::json(202, get(id).value_or(nlohmann::json::object()).dump());
        if (!get(id))
            return HttpResponse::error(404, "not_found", "No job " + id + ".");
        return HttpResponse::error(409, "finished", "Job " + id + " has finished.");
    });
}

}} // namespace Slic3r::Web
