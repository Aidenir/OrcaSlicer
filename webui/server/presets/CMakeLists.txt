# The preset service: the printer, process and filament presets and their selection
# (/api/v1/presets, /api/v1/printers/catalog). Shared by orca-server and its tests.
add_library(orca_web_presets STATIC
    InstalledVendors.hpp
    PresetName.hpp
    PresetArchive.cpp
    PresetArchive.hpp
    PresetService.cpp
    PresetService.hpp
    ConfigManipulation.hpp
    FlushVolumes.hpp
    CentauriFlush.cpp
    CentauriFlush.hpp
    CentauriCarbon2.hpp
    ../ported/FlushVolumes.cpp
    ../ported/ColorSpaceConvert.cpp
    ../ported/ConfigManipulation.cpp
    ../ported/PresetName.cpp
    ../ported/PresetUpdater.cpp
    )
target_include_directories(orca_web_presets PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/..)
target_link_libraries(orca_web_presets PUBLIC orca_web_events libslic3r PRIVATE OpenSSL::Crypto)
