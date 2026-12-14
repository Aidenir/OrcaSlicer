# The web UI's server and tools, added from the root CMakeLists.txt when ORCA_BUILD_WEBUI is on.
# See ROADMAP.md for the plan, and CORE_PATCHES.md for every change this needs outside webui/.
cmake_minimum_required(VERSION 3.13)
project(orca_webui CXX)

find_package(Threads REQUIRED)

add_subdirectory(server/http)
add_subdirectory(server)

option(ORCA_BUILD_WEBUI_TESTS "Build the web UI server's tests (webui_server_tests)" ${BUILD_TESTS})
if (ORCA_BUILD_WEBUI_TESTS)
    enable_testing()
    add_subdirectory(tests/server)
endif ()
