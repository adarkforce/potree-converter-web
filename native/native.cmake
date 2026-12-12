# The native build of this copy: the PotreeConverter command, from the same sources as the wasm
# module, for macOS and Linux. No WasmFS and no potree_wasm_api: files are the system's own.
# Its octree is the browser's when both run with the same --threads and --memory-limit.
#
#   npm run build:native
#   build/native/PotreeConverter in.laz -o out --encoding BROTLI --threads 9 --memory-limit 1024

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_C_STANDARD 11)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "" FORCE)
endif()

set(POTREE_VENDOR_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/PotreeConverter")
set(POTREE_CONVERTER_DIR "${POTREE_VENDOR_DIR}/Converter")

find_package(Threads REQUIRED)

add_subdirectory("${POTREE_CONVERTER_DIR}/libs/laszip" "${CMAKE_CURRENT_BINARY_DIR}/laszip")
add_subdirectory("${POTREE_CONVERTER_DIR}/libs/brotli" "${CMAKE_CURRENT_BINARY_DIR}/brotli")

add_executable(PotreeConverter
  "${CMAKE_CURRENT_SOURCE_DIR}/src/potree_runtime_config.cpp"
  "${POTREE_CONVERTER_DIR}/src/chunker_countsort_laszip.cpp"
  "${POTREE_CONVERTER_DIR}/src/chunk_grid.cpp"
  "${POTREE_CONVERTER_DIR}/src/indexer.cpp"
  "${POTREE_CONVERTER_DIR}/src/logger.cpp"
  "${POTREE_CONVERTER_DIR}/src/node_encoder.cpp"
  "${POTREE_CONVERTER_DIR}/src/point_blocks.cpp"
  "${POTREE_CONVERTER_DIR}/src/main.cpp"
  "${POTREE_CONVERTER_DIR}/modules/LasLoader/LasLoader.cpp"
  "${POTREE_CONVERTER_DIR}/modules/unsuck/unsuck_platform_specific.cpp"
  "${CMAKE_CURRENT_SOURCE_DIR}/third_party/meshoptimizer/vertexcodec.cpp"
)

target_include_directories(PotreeConverter PRIVATE
  "${CMAKE_CURRENT_SOURCE_DIR}/include"
  "${POTREE_CONVERTER_DIR}/include"
  "${POTREE_CONVERTER_DIR}/modules"
  "${POTREE_CONVERTER_DIR}/libs"
  "${CMAKE_CURRENT_SOURCE_DIR}/third_party/meshoptimizer"
)

# -g: names and lines for a profiler, without changing the code.
target_compile_options(PotreeConverter PRIVATE -g -Wno-deprecated-literal-operator)

target_link_libraries(PotreeConverter PRIVATE
  laszip
  brotlicommon-static
  brotlienc-static
  brotlidec-static
  Threads::Threads
)
