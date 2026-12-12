cmake_minimum_required(VERSION 3.25)

set(CMAKE_POLICY_VERSION_MINIMUM 3.5)

project(potree_converter_wasm LANGUAGES C CXX)

if(NOT EMSCRIPTEN)
  include(native.cmake)
  return()
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_C_STANDARD 11)
set(CMAKE_BUILD_TYPE Release CACHE STRING "" FORCE)

set(POTREE_PTHREAD_POOL_SIZE "navigator.hardwareConcurrency" CACHE STRING "Emscripten pthread pool size (JS expression or integer)")
set(POTREE_MAX_SAFE_THREADS "64" CACHE STRING "Compile-time upper bound for worker threads")
set(POTREE_INITIAL_MEMORY "536870912" CACHE STRING "Initial wasm memory in bytes (512 MB)")

set(POTREE_VENDOR_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/PotreeConverter")
set(POTREE_CONVERTER_DIR "${POTREE_VENDOR_DIR}/Converter")

# Before the libraries: LASzip reports corrupt files with C++ exceptions, so it needs
# exception support too, and everything shares one threaded memory.
add_compile_options(-pthread -fwasm-exceptions)

add_subdirectory("${POTREE_CONVERTER_DIR}/libs/laszip" "${CMAKE_CURRENT_BINARY_DIR}/laszip")
add_subdirectory("${POTREE_CONVERTER_DIR}/libs/brotli" "${CMAKE_CURRENT_BINARY_DIR}/brotli")

set(POTREE_SOURCES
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
  "${CMAKE_CURRENT_SOURCE_DIR}/src/potree_wasm_api.cpp"
  "${CMAKE_CURRENT_SOURCE_DIR}/src/potree_ooc.cpp"
  "${CMAKE_CURRENT_SOURCE_DIR}/third_party/meshoptimizer/vertexcodec.cpp"
)

add_library(potree_converter_wasm_objects OBJECT ${POTREE_SOURCES})

target_compile_definitions(potree_converter_wasm_objects PRIVATE
  POTREE_WASM_LIBRARY
  POTREE_CONVERTER_DISABLE_MAIN
  POTREE_WASM_MAX_SAFE_THREADS=${POTREE_MAX_SAFE_THREADS}
)

target_include_directories(potree_converter_wasm_objects PRIVATE
  "${CMAKE_CURRENT_SOURCE_DIR}/include"
  "${POTREE_CONVERTER_DIR}/include"
  "${POTREE_CONVERTER_DIR}/modules"
  "${POTREE_CONVERTER_DIR}/libs"
  "${CMAKE_CURRENT_SOURCE_DIR}/third_party/meshoptimizer"
)

# potree_ooc.cpp implements a WasmFS backend: it needs WasmFS's internal headers.
set_source_files_properties("${CMAKE_CURRENT_SOURCE_DIR}/src/potree_ooc.cpp" PROPERTIES
  INCLUDE_DIRECTORIES "${EMSCRIPTEN_ROOT_PATH}/system/lib/wasmfs"
)

target_compile_options(potree_converter_wasm_objects PRIVATE
  -pthread
  -fwasm-exceptions
  -Wno-deprecated-literal-operator
)

target_link_libraries(potree_converter_wasm_objects PRIVATE
  laszip
  brotlicommon-static
  brotlienc-static
  brotlidec-static
)

# Wasm 3.0 memory64: lifts the 4 GB wasm32 ceiling (Chrome 133+, up to 16 GB),
# so the in-memory (WasmFS) conversion handles far larger clouds. Everything,
# including laszip/brotli, must be compiled with it: set CMAKE_C/CXX_FLAGS too.
option(POTREE_MEMORY64 "Build for wasm64 (memory64)" OFF)
if(POTREE_MEMORY64)
  set(POTREE_MAX_MEMORY "17179869184")
else()
  set(POTREE_MAX_MEMORY "4294967296")
endif()

add_executable(potree_converter_wasm
  $<TARGET_OBJECTS:potree_converter_wasm_objects>
)

target_link_libraries(potree_converter_wasm PRIVATE
  laszip
  brotlicommon-static
  brotlienc-static
  brotlidec-static
)

target_link_options(potree_converter_wasm PRIVATE
  -pthread
  -fwasm-exceptions
  "SHELL:--no-entry"
  "SHELL:-sWASMFS"
  "SHELL:-sALLOW_MEMORY_GROWTH"
  "SHELL:-sMAXIMUM_MEMORY=${POTREE_MAX_MEMORY}"
  "SHELL:-sINITIAL_MEMORY=${POTREE_INITIAL_MEMORY}"
  "SHELL:-sPTHREAD_POOL_SIZE=${POTREE_PTHREAD_POOL_SIZE}"
  "SHELL:-sENVIRONMENT=web,worker"
  "SHELL:-sMODULARIZE=1"
  "SHELL:-sEXPORT_ES6=1"
  "SHELL:-sEXPORT_NAME=createPotreeConverterModule"
  "SHELL:-sEXPORTED_FUNCTIONS=_potree_mount_opfs,_potree_convert_json,_potree_last_error,_potree_file_open,_potree_file_write,_potree_file_close,_potree_copy_tree,_potree_cleanup,_potree_list_files,_potree_read_chunk,_potree_memory_json,_potree_input_mount,_potree_input_add,_potree_convert_start,_potree_convert_poll,_potree_progress,_malloc,_free"
  "SHELL:-sEXPORTED_RUNTIME_METHODS=ccall,cwrap,UTF8ToString,stringToUTF8,lengthBytesUTF8,HEAPU8"
)

if(POTREE_MEMORY64)
  set(POTREE_OUTPUT_NAME "potree_converter64")
else()
  set(POTREE_OUTPUT_NAME "potree_converter")
endif()

set_target_properties(potree_converter_wasm PROPERTIES
  OUTPUT_NAME "${POTREE_OUTPUT_NAME}"
  SUFFIX ".js"
)
