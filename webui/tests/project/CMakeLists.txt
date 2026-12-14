# Tests of the project and slicing services against the bundled profiles and the test models of tests/data.
add_executable(webui_project_tests project_test_utils.hpp test_project_ops.cpp test_project_service.cpp test_slice_service.cpp)
target_link_libraries(webui_project_tests PRIVATE orca_web_project orca_web_slicing Catch2::Catch2WithMain)
target_compile_definitions(webui_project_tests PRIVATE
    CATCH_CONFIG_FAST_COMPILE
    ORCA_SOURCE_RESOURCES_DIR="${SLIC3R_RESOURCES_DIR}"
    ORCA_TEST_DATA_DIR="${CMAKE_CURRENT_SOURCE_DIR}/../../../tests/data")
catch_discover_tests(webui_project_tests ADD_TAGS_AS_LABELS EXTRA_ARGS --warn NoAssertions)
