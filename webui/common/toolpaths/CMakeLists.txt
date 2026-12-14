# The toolpath wire format. Needs only libvgcode's headers, so it builds without the GUI and
# with Emscripten.
add_library(orca_web_toolpaths STATIC ToolpathFormat.hpp ToolpathFormat.cpp)
target_include_directories(orca_web_toolpaths
    PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}
    PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/../../../src/libvgcode/include)
target_compile_features(orca_web_toolpaths PUBLIC cxx_std_17)
