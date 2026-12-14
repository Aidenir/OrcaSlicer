add_executable(webui_schema_dump main.cpp)
set_target_properties(webui_schema_dump PROPERTIES OUTPUT_NAME schema_dump)
target_link_libraries(webui_schema_dump PRIVATE orca_web_schema boost_libs)
target_compile_definitions(webui_schema_dump PRIVATE -DBOOST_ALL_NO_LIB -DBOOST_USE_WINAPI_VERSION=0x602 -DBOOST_SYSTEM_USE_UTF8)

# `cmake --build … --target webui_config_schema` writes <build>/webui/config-schema.json.
add_custom_target(webui_config_schema
    COMMAND webui_schema_dump ${PROJECT_BINARY_DIR}/config-schema.json
    BYPRODUCTS ${PROJECT_BINARY_DIR}/config-schema.json
    COMMENT "Writing config-schema.json"
    VERBATIM)
