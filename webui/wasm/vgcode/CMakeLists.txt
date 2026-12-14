# libvgcode, the desktop's G-code preview renderer, built with Emscripten for the web client:
#   emcmake cmake -S webui/wasm/vgcode -B build-wasm -DCMAKE_BUILD_TYPE=Release
#   cmake --build build-wasm
# writes vgcode.js and vgcode.wasm (an ES module factory) to build-wasm/. See README.md.
cmake_minimum_required(VERSION 3.13)
project(orca_vgcode_wasm CXX C)

if (NOT EMSCRIPTEN)
    message(FATAL_ERROR "Configure this project with emcmake (Emscripten).")
endif ()

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(ORCA_SOURCE_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../../..)

# libvgcode as the desktop builds it; with EMSCRIPTEN set it uses its OpenGL ES code and its own glad.
add_subdirectory(${ORCA_SOURCE_DIR}/src/libvgcode ${CMAKE_CURRENT_BINARY_DIR}/libvgcode)
add_subdirectory(${ORCA_SOURCE_DIR}/webui/common/toolpaths ${CMAKE_CURRENT_BINARY_DIR}/toolpaths)

add_executable(vgcode Binding.cpp DemoToolpaths.cpp DemoToolpaths.hpp)
target_link_libraries(vgcode PRIVATE libvgcode orca_web_toolpaths)
target_include_directories(vgcode PRIVATE ${ORCA_SOURCE_DIR}/src/libvgcode/include)
target_link_options(vgcode PRIVATE
    -lembind
    -sMODULARIZE=1
    -sEXPORT_ES6=1
    -sEXPORT_NAME=createVGCodeModule
    -sENVIRONMENT=web,worker
    -sALLOW_MEMORY_GROWTH=1
    -sMAXIMUM_MEMORY=4GB
    -sMIN_WEBGL_VERSION=2
    -sMAX_WEBGL_VERSION=2
    -sGL_ENABLE_GET_PROC_ADDRESS=1
    -sFILESYSTEM=0
    -sEXPORTED_RUNTIME_METHODS=HEAPU8)

# The demo page next to the module, so the build directory can be served as it is.
set(DEMO_FILES index.html demo.js)
set(DEMO_OUTPUTS "")
foreach (file IN LISTS DEMO_FILES)
    add_custom_command(OUTPUT ${CMAKE_CURRENT_BINARY_DIR}/${file}
        COMMAND ${CMAKE_COMMAND} -E copy ${CMAKE_CURRENT_SOURCE_DIR}/demo/${file} ${CMAKE_CURRENT_BINARY_DIR}/${file}
        DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/demo/${file})
    list(APPEND DEMO_OUTPUTS ${CMAKE_CURRENT_BINARY_DIR}/${file})
endforeach ()
add_custom_target(vgcode_demo ALL DEPENDS ${DEMO_OUTPUTS})
