# The settings schema, built from libslic3r's option table. Shared by orca-server
# (GET /api/v1/schema/config) and the schema_dump tool.
add_library(orca_web_schema STATIC
    ConfigSchema.cpp
    ConfigSchema.hpp
    )
target_include_directories(orca_web_schema PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/..)
# <nlohmann/json.hpp>: see server/http/CMakeLists.txt.
target_include_directories(orca_web_schema SYSTEM PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/../../../deps_src)
target_link_libraries(orca_web_schema PUBLIC libslic3r nlohmann_json)
