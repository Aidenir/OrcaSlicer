add_library(orca_web_bambu STATIC bambu/BambuService.cpp ported/BambuReports.cpp)
target_link_libraries(orca_web_bambu PUBLIC orca_web_events)

# orca-server: links libslic3r (built with SLIC3R_GUI off or on; it uses no GUI code) and serves the
# web client from www/ beside the binary.
add_executable(orca-server
    ${CMAKE_CURRENT_SOURCE_DIR}/../../src/slic3r/Utils/Bonjour.cpp
    main.cpp
    services/ElegooCloud.cpp
    bambu/PrinterRegistry.cpp
    bambu/PhysicalPresets.cpp
    bambu/PrintLibrary.cpp
    bambu/Camera.cpp
    ported/PrinterCommands.cpp
    ported/Centauri.cpp
    bambu/CentauriMonitor.cpp
    bambu/Moonraker.cpp
    ported/PluginHost.cpp
    bambu/PluginInventory.cpp
    bambu/LanMonitor.cpp
    services/HealthService.cpp
    services/Pages.cpp
    services/ModelLinks.cpp
    services/ModelLinks.hpp
    services/Pages.hpp
    services/HealthService.hpp
    services/SchemaService.cpp
    services/SchemaService.hpp
    )
find_path(ASYNC_MQTT_INCLUDE_DIR async_mqtt/asio_bind/client.hpp REQUIRED)
target_include_directories(orca-server SYSTEM PRIVATE ${ASYNC_MQTT_INCLUDE_DIR})
target_include_directories(orca-server PRIVATE ${CMAKE_CURRENT_SOURCE_DIR} ${CMAKE_CURRENT_BINARY_DIR}/generated)
# The commit /api/v1/health reports, read at each build (services/GitCommit.cmake).
add_custom_target(orca_web_commit
    COMMAND ${CMAKE_COMMAND} -DSRC=${CMAKE_SOURCE_DIR} -DOUT=${CMAKE_CURRENT_BINARY_DIR}/generated/WebCommit.h
            -P ${CMAKE_CURRENT_SOURCE_DIR}/services/GitCommit.cmake
    BYPRODUCTS ${CMAKE_CURRENT_BINARY_DIR}/generated/WebCommit.h
    VERBATIM)
add_dependencies(orca-server orca_web_commit)
target_link_libraries(orca-server PRIVATE orca_web_bambu orca_web_http orca_web_events orca_web_schema orca_web_presets orca_web_project orca_web_slicing libslic3r boost_libs nlohmann_json OpenSSL::SSL OpenSSL::Crypto ${CMAKE_DL_LIBS})
target_compile_definitions(orca-server PRIVATE
    ORCA_SOURCE_RESOURCES_DIR="${SLIC3R_RESOURCES_DIR}"
    -DBOOST_ALL_NO_LIB -DBOOST_USE_WINAPI_VERSION=0x602 -DBOOST_SYSTEM_USE_UTF8)

# Until the client has a build of its own (M0-7), www/ holds a placeholder page.
add_custom_command(TARGET orca-server POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E copy_directory ${CMAKE_CURRENT_SOURCE_DIR}/www $<TARGET_FILE_DIR:orca-server>/www
    COMMAND ${CMAKE_COMMAND} -E copy_if_different ${CMAKE_CURRENT_SOURCE_DIR}/bambu/camera.py $<TARGET_FILE_DIR:orca-server>/camera.py
    VERBATIM)
