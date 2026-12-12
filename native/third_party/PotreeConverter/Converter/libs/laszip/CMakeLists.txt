# LASzip 3.5.0 (https://github.com/LASzip/LASzip, tag 3.5.0, Apache-2.0), decoder and
# encoder sources unchanged. Only this file is ours: a static library for Emscripten.
# PotreeConverter itself ships LASzip 3.4.1, which is LGPL-2.1 (see THIRD_PARTY_NOTICES.md).
cmake_minimum_required(VERSION 3.16)
project(LASzip LANGUAGES CXX)

file(GLOB LASZIP_SOURCES "src/*.cpp")
# Not part of the library upstream either (src/CMakeLists.txt): old standalone classes.
list(FILTER LASZIP_SOURCES EXCLUDE REGEX "/(laszipper|lasunzipper)\\.cpp$")

add_library(laszip STATIC ${LASZIP_SOURCES})
target_compile_features(laszip PRIVATE cxx_std_17)
target_compile_definitions(laszip PRIVATE LASZIPDLL_EXPORTS UNORDERED HAVE_UNORDERED_MAP=1)
# `<laszip/laszip_api.h>` resolves through the parent folder, `<laszip_common.h>` through this one.
target_include_directories(laszip PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/.." "${CMAKE_CURRENT_SOURCE_DIR}")
