cmake_minimum_required(VERSION 3.20)
project(CacheExplorerRuntime C)
include(CTest)

# Runtime library - lightweight C library for event tracking

add_library(cache-explorer-rt STATIC
    cache-explorer-rt.c
)

target_include_directories(cache-explorer-rt PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}
)
if(NOT WIN32)
    find_package(Threads REQUIRED)
    target_link_libraries(cache-explorer-rt PUBLIC Threads::Threads)
endif()

# Optimize for size and speed
if(CMAKE_C_COMPILER_FRONTEND_VARIANT STREQUAL "MSVC")
    target_compile_options(cache-explorer-rt PRIVATE /O1 /W4)
else()
    target_compile_options(cache-explorer-rt PRIVATE -Os -Wall -Wextra)
endif()

message(STATUS "Building runtime library: cache-explorer-rt")

# Zig links these compatibility symbols separately from the C/C++ runtime.
if(NOT WIN32)
    add_library(zig_stubs OBJECT zig_stubs.c)
    add_custom_command(OUTPUT "${CMAKE_CURRENT_BINARY_DIR}/zig_stubs.o"
        COMMAND ${CMAKE_COMMAND} -E copy $<TARGET_OBJECTS:zig_stubs> "${CMAKE_CURRENT_BINARY_DIR}/zig_stubs.o"
        DEPENDS zig_stubs $<TARGET_OBJECTS:zig_stubs>
        VERBATIM)
    add_custom_target(zig-runtime ALL DEPENDS "${CMAKE_CURRENT_BINARY_DIR}/zig_stubs.o")
endif()

if(BUILD_TESTING)
    if(MSVC)
        add_compile_options(/UNDEBUG)
    else()
        add_compile_options(-UNDEBUG)
    endif()

    add_executable(cache-explorer-runtime-test tests/test_rt.c)
    target_link_libraries(cache-explorer-runtime-test PRIVATE cache-explorer-rt)
    add_test(NAME cache-explorer-runtime-test COMMAND cache-explorer-runtime-test)

    add_executable(cache-explorer-runtime-thread-test tests/test_rt_threads.c)
    target_link_libraries(cache-explorer-runtime-thread-test PRIVATE cache-explorer-rt)
    add_test(NAME cache-explorer-runtime-thread-test COMMAND cache-explorer-runtime-thread-test)

    add_executable(cache-explorer-runtime-address-test tests/test_rt_address_encoding.c)
    target_link_libraries(cache-explorer-runtime-address-test PRIVATE cache-explorer-rt)
    add_test(NAME cache-explorer-runtime-address-test COMMAND cache-explorer-runtime-address-test)
endif()
