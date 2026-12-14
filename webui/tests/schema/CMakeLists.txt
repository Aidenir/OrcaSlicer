# Tests of the settings schema against libslic3r's real option table.
add_executable(webui_schema_tests
    webui_schema_tests_main.cpp
    test_config_schema.cpp
    )
target_link_libraries(webui_schema_tests PRIVATE orca_web_schema Catch2::Catch2WithMain)
target_compile_definitions(webui_schema_tests PRIVATE CATCH_CONFIG_FAST_COMPILE)
catch_discover_tests(webui_schema_tests ADD_TAGS_AS_LABELS EXTRA_ARGS --warn NoAssertions)
