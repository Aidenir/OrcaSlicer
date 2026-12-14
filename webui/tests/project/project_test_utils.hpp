#pragma once
// What the project and slicing tests share: a data directory and orca-server's services without HTTP.
#include "events/EventBus.hpp"
#include "events/JobRegistry.hpp"
#include "presets/PresetService.hpp"
#include "project/BlobStore.hpp"
#include "project/ProjectService.hpp"

#include "libslic3r/Model.hpp"
#include "libslic3r/Utils.hpp"

#include <catch2/catch_test_macros.hpp>
#include <nlohmann/json.hpp>

#include <boost/filesystem/operations.hpp>
#include <boost/filesystem/path.hpp>
#include <boost/nowide/fstream.hpp>

#include <iterator>
#include <string>

namespace project_test {

using namespace Slic3r;

// A fresh data directory, set as libslic3r's, removed at the end of the test.
struct DataDir
{
    boost::filesystem::path path;

    DataDir()
    {
        set_resources_dir(ORCA_SOURCE_RESOURCES_DIR);
        path = boost::filesystem::temp_directory_path() / boost::filesystem::unique_path("orca-web-project-%%%%-%%%%");
        boost::filesystem::create_directories(path / "tmp");
        set_data_dir(path.string());
        set_temporary_dir((path / "tmp").string());
    }
    ~DataDir()
    {
        boost::system::error_code ec;
        boost::filesystem::remove_all(path, ec);
    }
};

inline std::string read_file(const std::string& path)
{
    boost::nowide::ifstream in(path, std::ios::binary);
    return std::string(std::istreambuf_iterator<char>(in), {});
}

inline std::string test_model(const std::string& name) { return read_file(std::string(ORCA_TEST_DATA_DIR) + "/" + name); }

// The services of orca-server, without its HTTP front.
struct Server
{
    DataDir             dir;
    Web::EventBus       events;
    Web::JobRegistry    jobs{events};
    Web::PresetService  presets{&events};
    Web::BlobStore      blobs;
    Web::ProjectService projects{presets, blobs, &events};

    Server()
    {
        std::string error;
        INFO(error);
        REQUIRE(presets.load(error));
    }

    std::string import(const std::string& name)
    {
        const std::string id = projects.create("");
        std::string       error;
        INFO(error);
        REQUIRE(projects.import_file(id, name, test_model(name), error));
        return id;
    }
};

} // namespace project_test
