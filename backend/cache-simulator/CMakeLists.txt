cmake_minimum_required(VERSION 3.20)
project(CacheSimulator)

if(MSVC)
  # MSVC requires C++20 for designated aggregate initialization.
  set(CMAKE_CXX_STANDARD 20)
else()
  set(CMAKE_CXX_STANDARD 17)
endif()
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_library(CacheSimulator
  src/ArgParser.cpp
  src/BranchPredictor.cpp
  src/CacheLevel.cpp
  src/CacheSystem.cpp
  src/CodeHotspot.cpp
  src/CoherenceController.cpp
  src/JsonOutput.cpp
  src/MultiCoreCacheSystem.cpp
  src/MultiCoreTraceProcessor.cpp
  src/OptimizationSuggester.cpp
  src/PipelineModel.cpp
  src/Prefetcher.cpp
  src/SegmentCache.cpp
  src/TLB.cpp
  src/TraceParser.cpp
  src/TraceProcessor.cpp
)
target_include_directories(CacheSimulator PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})

# Link pthread for thread pool
find_package(Threads REQUIRED)
target_link_libraries(CacheSimulator PUBLIC Threads::Threads)

# CLI tool
add_executable(cache-sim src/main.cpp)
target_link_libraries(cache-sim CacheSimulator)

add_executable(hardware-explorer-normalize-pin src/PinNormalizer.cpp)
target_include_directories(hardware-explorer-normalize-pin PRIVATE ${CMAKE_CURRENT_SOURCE_DIR})

# Offline PDB lookup stays out of the portable simulator and capture runtime.
if(WIN32)
  add_executable(hardware-explorer-symbolize-pdb src/PdbSymbolizer.cpp)
  target_link_libraries(hardware-explorer-symbolize-pdb CacheSimulator dbghelp)
  target_compile_definitions(hardware-explorer-symbolize-pdb PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN)
endif()

if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/../../benchmarks/continuous.cpp")
  add_executable(continuous-replay EXCLUDE_FROM_ALL ../../benchmarks/continuous.cpp)
  target_link_libraries(continuous-replay CacheSimulator)
endif()

# Tests

include(CTest)
if(BUILD_TESTING)
  foreach(test CacheLevelTest CacheSystemTest MESICoherenceTest MultiCorePrefetchTest
      AdvancedInstrumentationTest MultiCoreTLBTest MultiCoreTraceProcessorTest ArgParserTest
      TraceProcessorTest TraceParserTest JsonOutputTest SegmentCacheTest BranchPredictorTest
      PipelineModelTest HardwareLabTest)
    add_executable(${test} tests/${test}.cpp)
    target_link_libraries(${test} PRIVATE CacheSimulator)
    # Tests check with assert(); keep it active in Release, where NDEBUG would
    # otherwise compile every check (and its side effects) out.
    if(MSVC)
      target_compile_options(${test} PRIVATE /UNDEBUG)
    else()
      target_compile_options(${test} PRIVATE -UNDEBUG)
    endif()
    add_test(NAME ${test} COMMAND ${test})
  endforeach()
endif()

# Experimental offline replay, excluded from product and release builds.
add_executable(hardware-explorer-study EXCLUDE_FROM_ALL src/TraceStudy.cpp)
target_link_libraries(hardware-explorer-study CacheSimulator)
