cmake_minimum_required(VERSION 3.20)
if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
    project(CacheExplorer VERSION 0.1.0 LANGUAGES C CXX)
    include(CTest)
endif()

add_subdirectory(llvm-pass)
add_subdirectory(runtime)
add_subdirectory(cache-simulator)
