# Tests of orca-server. They link the HTTP front only, so they build without libslic3r.
set(ORCA_SOURCE_DIR ${CMAKE_CURRENT_LIST_DIR}/../../..)

# With BUILD_TESTS on, tests/ (added before webui/) has already set Catch2 up.
if (NOT TARGET Catch2::Catch2WithMain)
    add_subdirectory(${ORCA_SOURCE_DIR}/tests/catch2 ${CMAKE_CURRENT_BINARY_DIR}/catch2)
    if (MSVC)
        target_compile_definitions(Catch2WithMain PRIVATE DO_NOT_USE_WMAIN)
    endif ()
endif ()
include(${ORCA_SOURCE_DIR}/tests/catch2/extras/Catch.cmake)

add_executable(webui_server_tests
    webui_test_utils.hpp
    test_static_files.cpp
    test_http_server.cpp
    )
target_link_libraries(webui_server_tests PRIVATE orca_web_http Catch2::Catch2WithMain)
target_compile_definitions(webui_server_tests PRIVATE CATCH_CONFIG_FAST_COMPILE)
catch_discover_tests(webui_server_tests ADD_TAGS_AS_LABELS EXTRA_ARGS --warn NoAssertions)
