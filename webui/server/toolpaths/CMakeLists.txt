# Toolpaths for the client's viewer. The conversion is the desktop preview's own,
# src/slic3r/GUI/LibVGCode/LibVGCodeWrapper.cpp, compiled here unmodified. Of the GUI it needs only
# adjust_color_for_rendering() from 3DScene.cpp (OpenGL code), which server/ported/RenderColors.cpp
# copies; 3DScene.hpp, which the conversion includes, includes no OpenGL or wxWidgets header.
set(_orca_src ${CMAKE_CURRENT_SOURCE_DIR}/../../../src)
add_library(orca_web_toolpath_export STATIC
    ToolpathExport.hpp
    ToolpathExport.cpp
    ${_orca_src}/slic3r/GUI/LibVGCode/LibVGCodeWrapper.cpp
    ${_orca_src}/slic3r/GUI/LibVGCode/LibVGCodeWrapper.hpp
    ../ported/RenderColors.cpp
    )
target_include_directories(orca_web_toolpath_export
    PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}
    # LibVGCodeWrapper.hpp includes <../../src/libvgcode/include/…>, which this directory resolves.
    PRIVATE ${_orca_src} ${_orca_src}/libvgcode)
target_link_libraries(orca_web_toolpath_export PUBLIC orca_web_toolpaths libslic3r libvgcode)
