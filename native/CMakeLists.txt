if(NOT PETASOS_NITRO)
  return()
endif()
set(nitro "${PETASOS_NITRO}/cpp")
file(GLOB_RECURSE headers "${nitro}/*.hpp")
file(GLOB_RECURSE sources "${nitro}/*.cpp")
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
set(defines FORCE_POSIX)
if(PETASOS_MMKV)
  add_subdirectory("${PETASOS_CORE}/Core" "${CMAKE_CURRENT_BINARY_DIR}/mmkv-core")
  set(specs "${PETASOS_MMKV}/nitrogen/generated/shared/c++")
  file(GLOB storage "${PETASOS_MMKV}/cpp/*.cpp" "${specs}/*.cpp")
  list(APPEND sources ${storage})
  list(APPEND dirs "${specs}" "${PETASOS_MMKV}/cpp" "${PETASOS_CORE}/Core/include")
  list(APPEND defines PETASOS_MMKV)
  target_link_libraries(fantom_tester PRIVATE $<LINK_ONLY:core>)
endif()
if(PETASOS_UNISTYLES)
  set(uni "${PETASOS_UNISTYLES}/cxx")
  set(generated "${PETASOS_UNISTYLES}/nitrogen/generated/shared/c++")
  file(GLOB_RECURSE styles "${uni}/*.cpp" "${generated}/*.cpp")
  list(APPEND sources ${styles} "${CMAKE_CURRENT_LIST_DIR}/Unistyles.cpp")
  list(APPEND dirs "${generated}" "${uni}" "${uni}/common" "${uni}/converters"
    "${uni}/core" "${uni}/hybridObjects" "${uni}/parser" "${uni}/shadowTree")
  list(APPEND defines PETASOS_UNISTYLES)
endif()
list(APPEND sources "${PETASOS_NITRO}/ios/platform/NitroLogger.cpp" "${CMAKE_CURRENT_LIST_DIR}/Host.cpp")
target_sources(fantom_tester PRIVATE ${sources})
set_source_files_properties(${sources} PROPERTIES
  INCLUDE_DIRECTORIES "${include};${dirs};${CMAKE_CURRENT_LIST_DIR}"
  COMPILE_DEFINITIONS "${defines}"
  COMPILE_OPTIONS "-Wno-pedantic;-Wno-error=#warnings")
if(PETASOS_UNISTYLES)
  # Quoted sibling includes take precedence over -I. Substitute only the
  # Fabric platform adapter, including when pulled in by ShadowTreeManager.h.
  set(overlay "${include}/unistyles.yaml")
  file(WRITE "${overlay}" "{ 'version': 0, 'roots': [
    { 'type': 'file', 'name': '${uni}/shadowTree/NativeProps.h',
      'external-contents': '${CMAKE_CURRENT_LIST_DIR}/NativeProps.h' }] }")
  set_property(SOURCE ${styles} "${CMAKE_CURRENT_LIST_DIR}/Unistyles.cpp" APPEND PROPERTY
    COMPILE_OPTIONS -ivfsoverlay "${overlay}" -Wno-error)
endif()
set_source_files_properties(src/stubs/StubQueue.cpp src/TesterAppDelegate.cpp PROPERTIES
  INCLUDE_DIRECTORIES "${CMAKE_CURRENT_LIST_DIR}"
  COMPILE_DEFINITIONS PETASOS_NATIVE)

if(PETASOS_GESTURES)
  set(gh "${PETASOS_GESTURES}/shared")
  set(codegen "${CMAKE_CURRENT_BINARY_DIR}/gesture-codegen/jni")
  file(GLOB_RECURSE gestureSources "${gh}/shadowNodes/*.cpp" "${gh}/runtime/*.cpp" "${codegen}/*.cpp")
  list(APPEND gestureSources "${CMAKE_CURRENT_LIST_DIR}/Gestures.cpp")
  target_sources(fantom_tester PRIVATE ${gestureSources})
  set_source_files_properties(${gestureSources} PROPERTIES
    INCLUDE_DIRECTORIES "${gh}/runtime;${gh}/shadowNodes;${codegen}"
    COMPILE_OPTIONS "-Wno-error")
  set_property(SOURCE "${CMAKE_CURRENT_LIST_DIR}/Host.cpp" APPEND PROPERTY COMPILE_DEFINITIONS PETASOS_GESTURES)
  set_property(SOURCE src/TesterMountingManager.cpp APPEND PROPERTY COMPILE_DEFINITIONS PETASOS_COMPONENTS)
endif()
