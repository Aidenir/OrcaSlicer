# Tests of orca-server's HTTP layer, event bus and job registry. They link those alone, without
# libslic3r.
add_executable(webui_server_tests
    webui_test_utils.hpp
    test_static_files.cpp
    test_http_server.cpp
    test_websocket.cpp
    test_events.cpp
    )
target_link_libraries(webui_server_tests PRIVATE orca_web_events Catch2::Catch2WithMain)
target_compile_definitions(webui_server_tests PRIVATE CATCH_CONFIG_FAST_COMPILE)
catch_discover_tests(webui_server_tests ADD_TAGS_AS_LABELS EXTRA_ARGS --warn NoAssertions)
