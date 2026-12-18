cmake_minimum_required(VERSION 3.20)
project(CacheExplorer VERSION 0.1.0 LANGUAGES C CXX)

set(CMAKE_EXPORT_COMPILE_COMMANDS ON)
include(CTest)
add_subdirectory(backend)
