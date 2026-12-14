# The web UI's server and tools, added from the root CMakeLists.txt when ORCA_BUILD_WEBUI is on.
# See ROADMAP.md for the plan, and CORE_PATCHES.md for every change this needs outside webui/.
cmake_minimum_required(VERSION 3.13)
project(orca_webui CXX)

find_package(Threads REQUIRED)

# libvgcode and the glad loader it builds on are added by src/ only with the GUI. The server uses
# them to convert toolpaths and never calls OpenGL.
if (NOT TARGET glad)
    add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../src/glad ${CMAKE_CURRENT_BINARY_DIR}/glad)
endif ()
if (NOT TARGET libvgcode)
    add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../src/libvgcode ${CMAKE_CURRENT_BINARY_DIR}/libvgcode)
endif ()

add_subdirectory(common/toolpaths)
add_subdirectory(server/toolpaths)
add_subdirectory(server/http)
add_subdirectory(server/events)
add_subdirectory(server/schema)
add_subdirectory(server/presets)
add_subdirectory(server/project)
add_subdirectory(server/slicing)
add_subdirectory(server)
add_subdirectory(tools/schema_dump)
add_subdirectory(tools/toolpath_dump)

option(ORCA_BUILD_WEBUI_TESTS "Build the web UI's tests" ${BUILD_TESTS})
if (ORCA_BUILD_WEBUI_TESTS)
    enable_testing()
    # With BUILD_TESTS on, tests/ (added before webui/) has already set Catch2 up.
    if (NOT TARGET Catch2::Catch2WithMain)
        add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../tests/catch2 ${CMAKE_CURRENT_BINARY_DIR}/catch2)
        if (MSVC)
            target_compile_definitions(Catch2WithMain PRIVATE DO_NOT_USE_WMAIN)
        endif ()
    endif ()
    include(${CMAKE_CURRENT_SOURCE_DIR}/../tests/catch2/extras/Catch.cmake)

    add_subdirectory(tests/server) # the HTTP layer alone
    add_subdirectory(tests/schema) # needs libslic3r
    add_subdirectory(tests/presets) # libslic3r and the bundled profiles
    add_subdirectory(tests/project) # projects and slicing, with the bundled profiles
    add_subdirectory(tests/toolpaths) # libvgcode's headers alone
endif ()
