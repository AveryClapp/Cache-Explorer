# CacheExplorerConfig.cmake
#
# Cache Explorer - CMake Integration Module
#
# This module enables cache profiling for CMake projects.
#
# Usage in your CMakeLists.txt:
#   find_package(CacheExplorer REQUIRED)
#   cache_explorer_enable_target(my_target)
#
# Or for a full project:
#   cache_explorer_enable_project()
#
# After building, run your binary normally - it will output cache trace
# that can be analyzed with cache-sim.
#
# Options:
#   CACHE_EXPLORER_ENABLED    - ON/OFF to enable/disable profiling (default: ON)
#   CACHE_EXPLORER_PATH       - Path to Cache Explorer installation
#   CACHE_EXPLORER_PASS       - Path to CacheProfiler.so (non-Windows Clang)
#   CACHE_EXPLORER_RUNTIME    - Path to the runtime static library
#   CACHE_EXPLORER_INCLUDE_STL - Include STL in profiling (default: OFF)
#

cmake_minimum_required(VERSION 3.16)

# Find Cache Explorer installation
if(NOT CACHE_EXPLORER_PATH)
  # Try to find from environment or common locations
  if(DEFINED ENV{HARDWARE_EXPLORER_PATH})
    set(CACHE_EXPLORER_PATH "$ENV{HARDWARE_EXPLORER_PATH}")
  elseif(DEFINED ENV{CACHE_EXPLORER_PATH})
    set(CACHE_EXPLORER_PATH "$ENV{CACHE_EXPLORER_PATH}")
  else()
    get_filename_component(CACHE_EXPLORER_PATH "${CMAKE_CURRENT_LIST_DIR}/../.." ABSOLUTE)
  endif()
endif()

set(CACHE_EXPLORER_CLANG_CL OFF)
if((CMAKE_C_COMPILER_ID MATCHES "Clang" AND
    CMAKE_C_COMPILER_FRONTEND_VARIANT STREQUAL "MSVC") OR
   (CMAKE_CXX_COMPILER_ID MATCHES "Clang" AND
    CMAKE_CXX_COMPILER_FRONTEND_VARIANT STREQUAL "MSVC"))
  set(CACHE_EXPLORER_CLANG_CL ON)
endif()

# Non-Windows Clang uses the project LLVM pass. Stock Windows LLVM builds do
# not support loadable pass plugins, so clang-cl uses built-in
# SanitizerCoverage load/store callbacks instead.
# Resolve explicit CMake variables, environment overrides, then either build layout.
function(_cache_explorer_artifact name component filename)
  set(key "CACHE_EXPLORER_${name}")
  if(NOT ${key})
    foreach(prefix HARDWARE_EXPLORER CACHE_EXPLORER)
      if(DEFINED ENV{${prefix}_${name}})
        set(${key} "$ENV{${prefix}_${name}}")
        break()
      endif()
    endforeach()
  endif()
  if(${key})
    if(NOT name STREQUAL "SIM" AND NOT EXISTS "${${key}}")
      message(FATAL_ERROR "Invalid ${key}: ${${key}}")
    endif()
    set(${key} "${${key}}" PARENT_SCOPE)
    return()
  endif()
  foreach(dir "${CACHE_EXPLORER_PATH}/../build/backend/${component}" "${CACHE_EXPLORER_PATH}/${component}/build")
    foreach(file "${dir}/Release/${filename}" "${dir}/${filename}")
      if(EXISTS "${file}")
        set(${key} "${file}" PARENT_SCOPE)
        return()
      endif()
    endforeach()
  endforeach()
  if(NOT name STREQUAL "SIM")
    message(FATAL_ERROR "Build Hardware Explorer first or set -D${key}=/path/to/${filename}")
  endif()
  set(${key} "${CACHE_EXPLORER_PATH}/${component}/build/${filename}" PARENT_SCOPE)
endfunction()

if(NOT CACHE_EXPLORER_CLANG_CL)
  _cache_explorer_artifact(PASS llvm-pass CacheProfiler.so)
endif()
_cache_explorer_artifact(RUNTIME runtime "${CMAKE_STATIC_LIBRARY_PREFIX}cache-explorer-rt${CMAKE_STATIC_LIBRARY_SUFFIX}")
_cache_explorer_artifact(SIM cache-simulator "cache-sim${CMAKE_EXECUTABLE_SUFFIX}")

# Option to enable/disable profiling
option(CACHE_EXPLORER_ENABLED "Enable cache profiling" ON)
option(CACHE_EXPLORER_INCLUDE_STL "Profile STL code (increases overhead)" OFF)

# Mark as found
set(CacheExplorer_FOUND TRUE)

message(STATUS "Cache Explorer found:")
message(STATUS "  Path: ${CACHE_EXPLORER_PATH}")
if(CACHE_EXPLORER_CLANG_CL)
  message(STATUS "  Instrumentation: clang-cl SanitizerCoverage")
else()
  message(STATUS "  Pass: ${CACHE_EXPLORER_PASS}")
endif()
message(STATUS "  Runtime: ${CACHE_EXPLORER_RUNTIME}")
message(STATUS "  Enabled: ${CACHE_EXPLORER_ENABLED}")

# Function to enable cache profiling for a specific target
function(cache_explorer_enable_target target)
  if(NOT CACHE_EXPLORER_ENABLED)
    message(STATUS "Cache profiling disabled for ${target}")
    return()
  endif()

  # Ensure target exists
  if(NOT TARGET ${target})
    message(FATAL_ERROR "Target ${target} does not exist")
  endif()

  message(STATUS "Enabling cache profiling for target: ${target}")

  # Retain debug information for source attribution. clang-cl uses Clang's
  # built-in memory callbacks because stock Windows LLVM cannot load pass DLLs.
  if(CACHE_EXPLORER_CLANG_CL)
    target_compile_options(${target} PRIVATE
      /clang:-fsanitize-coverage=trace-pc,trace-loads,trace-stores,no-prune
      /clang:-fno-sanitize-link-runtime
      /Z7
    )
  else()
    target_compile_options(${target} PRIVATE
      "-fpass-plugin=${CACHE_EXPLORER_PASS}"
      -g
      -Xclang
      -disable-O0-optnone
    )
  endif()

  # Include STL if requested
  if(CACHE_EXPLORER_INCLUDE_STL)
    target_compile_definitions(${target} PRIVATE CACHE_EXPLORER_INCLUDE_STL=1)
  endif()

  # Link runtime library
  target_link_libraries(${target} PRIVATE ${CACHE_EXPLORER_RUNTIME})
  if(CACHE_EXPLORER_CLANG_CL)
    # SanitizerCoverage embeds a request for Clang's UBSan runtime in COFF
    # objects. Hardware Explorer supplies the required callbacks itself, and
    # 32-bit compiler-rt is not included in standard LLVM Windows installs.
    target_link_options(${target} PRIVATE
      /NODEFAULTLIB:clang_rt.ubsan_standalone.lib
    )
  endif()

  # Add include path for runtime header
  target_include_directories(${target} PRIVATE "${CACHE_EXPLORER_PATH}/runtime")

  # Set output property for easy identification
  set_target_properties(${target} PROPERTIES CACHE_EXPLORER_PROFILED TRUE)
endfunction()

# Function to enable cache profiling for all targets in current directory
function(cache_explorer_enable_project)
  if(NOT CACHE_EXPLORER_ENABLED)
    message(STATUS "Cache profiling disabled for project")
    return()
  endif()

  # Set global compile/link flags
  if(CACHE_EXPLORER_CLANG_CL)
    add_compile_options(
      /clang:-fsanitize-coverage=trace-pc,trace-loads,trace-stores,no-prune
      /clang:-fno-sanitize-link-runtime
      /Z7
    )
  else()
    add_compile_options(
      "-fpass-plugin=${CACHE_EXPLORER_PASS}"
      -g
      -Xclang
      -disable-O0-optnone
    )
  endif()
  add_link_options(${CACHE_EXPLORER_RUNTIME})
  if(CACHE_EXPLORER_CLANG_CL)
    add_link_options(/NODEFAULTLIB:clang_rt.ubsan_standalone.lib)
  endif()

  if(CACHE_EXPLORER_INCLUDE_STL)
    add_compile_definitions(CACHE_EXPLORER_INCLUDE_STL=1)
  endif()

  message(STATUS "Cache profiling enabled for entire project")
endfunction()

# Helper function to run cache analysis on a profiled binary
function(cache_explorer_add_analysis target)
  if(NOT CACHE_EXPLORER_ENABLED)
    return()
  endif()

  set(options JSON VERBOSE)
  set(oneValueArgs CONFIG OUTPUT)
  set(multiValueArgs)
  cmake_parse_arguments(CE "${options}" "${oneValueArgs}" "${multiValueArgs}" ${ARGN})

  if(NOT CE_CONFIG)
    set(CE_CONFIG "intel")
  endif()

  set(SIM_ARGS --config ${CE_CONFIG})
  if(CE_VERBOSE)
    list(APPEND SIM_ARGS --verbose)
  endif()
  if(CE_JSON)
    list(APPEND SIM_ARGS --json)
  endif()

  # Create a custom target to run analysis
  add_custom_target(analyze-${target}
    COMMAND $<TARGET_FILE:${target}> 2>&1 | ${CACHE_EXPLORER_SIM} ${SIM_ARGS}
    DEPENDS ${target}
    WORKING_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}
    COMMENT "Analyzing cache behavior of ${target}"
    VERBATIM
  )
endfunction()

# Convenience macro for typical usage
macro(cache_explorer_profile target)
  cache_explorer_enable_target(${target})
  cache_explorer_add_analysis(${target} ${ARGN})
endmacro()
