# Tests of the preset service against the bundled profiles, each in a data directory of its own.
add_executable(webui_presets_tests test_preset_service.cpp)
target_link_libraries(webui_presets_tests PRIVATE orca_web_presets Catch2::Catch2WithMain)
target_compile_definitions(webui_presets_tests PRIVATE
    CATCH_CONFIG_FAST_COMPILE
    ORCA_SOURCE_RESOURCES_DIR="${SLIC3R_RESOURCES_DIR}")
catch_discover_tests(webui_presets_tests ADD_TAGS_AS_LABELS EXTRA_ARGS --warn NoAssertions)
