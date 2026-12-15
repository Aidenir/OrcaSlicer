# The project service (/api/v1/projects) and the blob store (/api/v1/blobs). Shared by orca-server and
# its tests.
add_library(orca_web_project STATIC
    BlobStore.cpp
    BlobStore.hpp
    CustomGCodes.cpp
    CustomGCodes.hpp
    MeshBlob.cpp
    MeshBlob.hpp
    ObjectOps.hpp
    PlateLayout.cpp
    PlateLayout.hpp
    AdvancedEdit.cpp
    Calibration.cpp
    ProjectOps.cpp
    ProjectOps.hpp
    ProjectService.cpp
    ProjectService.hpp
    PlateGrid.hpp
    ../ported/Alignment.cpp
    ../ported/ObjectOps.cpp
    ../ported/PlateGrid.cpp
    )
target_include_directories(orca_web_project PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/..)
target_link_libraries(orca_web_project PUBLIC orca_web_presets orca_web_events libslic3r)
