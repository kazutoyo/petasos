add_subdirectory("${PETASOS_CORE}/Core" "${CMAKE_CURRENT_BINARY_DIR}/mmkv-core")
set(nitro "${PETASOS_NITRO}/cpp")
set(specs "${PETASOS_MMKV}/nitrogen/generated/shared/c++")
file(GLOB_RECURSE headers "${nitro}/*.hpp")
file(GLOB_RECURSE sources "${nitro}/*.cpp")
file(GLOB storage "${PETASOS_MMKV}/cpp/*.cpp" "${specs}/*.cpp")
# Nitrogen includes <NitroModules/...> while Nitro uses bare header names.
# Recreate the public header links when changing package versions.
set(include "${CMAKE_CURRENT_BINARY_DIR}/native-headers")
file(REMOVE_RECURSE "${include}/NitroModules")
file(MAKE_DIRECTORY "${include}/NitroModules")
foreach(header IN LISTS headers)
  get_filename_component(name "${header}" NAME)
  get_filename_component(dir "${header}" DIRECTORY)
  list(APPEND dirs "${dir}")
  file(CREATE_LINK "${header}" "${include}/NitroModules/${name}" SYMBOLIC)
endforeach()
list(REMOVE_DUPLICATES dirs)
set_source_files_properties(src/platform/oss/TesterTurboModuleProvider.cpp PROPERTIES HEADER_FILE_ONLY TRUE)
list(APPEND sources "${PETASOS_NITRO}/ios/platform/NitroLogger.cpp" ${storage} "${CMAKE_CURRENT_LIST_DIR}/Host.cpp")
target_sources(fantom_tester PRIVATE ${sources})
set_source_files_properties(${sources} PROPERTIES
  INCLUDE_DIRECTORIES "${include};${dirs};${specs};${PETASOS_MMKV}/cpp;${CMAKE_CURRENT_LIST_DIR};${PETASOS_CORE}/Core/include"
  COMPILE_DEFINITIONS FORCE_POSIX
  COMPILE_OPTIONS "-Wno-pedantic;-Wno-error=#warnings")
target_link_libraries(fantom_tester PRIVATE $<LINK_ONLY:core>)
set_source_files_properties(src/stubs/StubQueue.cpp src/TesterAppDelegate.cpp PROPERTIES
  INCLUDE_DIRECTORIES "${CMAKE_CURRENT_LIST_DIR}"
  COMPILE_DEFINITIONS PETASOS_NATIVE)
