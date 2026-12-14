# The event bus (/api/v1/events) and the job registry (/api/v1/jobs). Like the HTTP layer they
# need nothing of libslic3r.
add_library(orca_web_events STATIC
    EventBus.cpp
    EventBus.hpp
    JobRegistry.cpp
    JobRegistry.hpp
    )
target_include_directories(orca_web_events PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/..)
target_link_libraries(orca_web_events PUBLIC orca_web_http)
