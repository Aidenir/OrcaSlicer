# orca-server's HTTP front. It uses Boost's headers (Beast, Asio) and nothing of libslic3r, so it
# and its tests build on their own.
add_library(orca_web_http STATIC
    Authentication.cpp
    Authentication.hpp
    HttpServer.cpp
    HttpServer.hpp
    StaticFiles.cpp
    StaticFiles.hpp
    )
target_include_directories(orca_web_http PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/..)
# nlohmann_json's own interface exposes <json.hpp> only; deps_src gives the <nlohmann/json.hpp>
# spelling the rest of the tree uses (as in tests/filament_group).
target_include_directories(orca_web_http SYSTEM PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/../../../deps_src)
target_link_libraries(orca_web_http PUBLIC boost_headeronly nlohmann_json Threads::Threads OpenSSL::Crypto)
target_compile_features(orca_web_http PUBLIC cxx_std_17)
if (WIN32)
    target_link_libraries(orca_web_http PUBLIC ws2_32 mswsock)
    target_compile_definitions(orca_web_http PUBLIC -D_WIN32_WINNT=0x0A00 -DBOOST_ALL_NO_LIB)
endif ()
