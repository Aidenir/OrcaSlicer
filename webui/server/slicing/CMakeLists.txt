# The slicing service: a plate sliced as a job, its G-code and toolpaths (/api/v1/projects/{id}/plates/…).
add_library(orca_web_slicing STATIC
    SliceService.cpp
    ../bambu/Storage.cpp
    SlicedArchive.cpp
    CentauriGcode.cpp
    CentauriGcode.hpp
    ../ported/PlateBounds.cpp
    SlicedArchive.hpp
    SliceService.hpp
    )
target_include_directories(orca_web_slicing PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/..)
target_link_libraries(orca_web_slicing PUBLIC orca_web_project orca_web_presets orca_web_events orca_web_toolpath_export libslic3r PRIVATE libcurl OpenSSL::SSL OpenSSL::Crypto)
