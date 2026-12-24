# Tests of orca-server's HTTP layer, event bus and job registry. They link those alone, without
# libslic3r.
add_executable(webui_server_tests
    webui_test_utils.hpp
    test_static_files.cpp
    test_http_server.cpp
    test_websocket.cpp
    test_events.cpp
    test_bambu.cpp
    test_elegoo.cpp
    test_model_links.cpp
    test_preview_pack.cpp
    ../../server/services/ModelLinks.cpp
    ../../server/services/ElegooCloud.cpp
    )
target_link_libraries(webui_server_tests PRIVATE orca_web_bambu orca_web_events miniz libcurl OpenSSL::SSL OpenSSL::Crypto Catch2::Catch2WithMain)
target_include_directories(webui_server_tests PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../server ${CMAKE_CURRENT_SOURCE_DIR}/../../../deps_src)
target_compile_definitions(webui_server_tests PRIVATE CATCH_CONFIG_FAST_COMPILE
    ORCA_TEST_RESOURCES="${SLIC3R_RESOURCES_DIR}"
    BAMBU_TEST_FIXTURE="${CMAKE_CURRENT_SOURCE_DIR}/fixtures/bambu/p2s.json")
catch_discover_tests(webui_server_tests ADD_TAGS_AS_LABELS EXTRA_ARGS --warn NoAssertions)
