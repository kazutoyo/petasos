if(NOT APPLE)
  target_compile_options(fantom_tester PRIVATE "SHELL:-include ${CMAKE_CURRENT_LIST_DIR}/Linux.h")
endif()
set_source_files_properties(src/platform/oss/TesterTurboModuleProvider.cpp PROPERTIES HEADER_FILE_ONLY TRUE)
if(PETASOS_NITRO)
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
set(defines FORCE_POSIX PETASOS_NITRO)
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
list(APPEND sources "${CMAKE_CURRENT_LIST_DIR}/Host.cpp")
target_sources(fantom_tester PRIVATE ${sources})
set_source_files_properties(${sources} PROPERTIES
  INCLUDE_DIRECTORIES "${include};${dirs};${CMAKE_CURRENT_LIST_DIR}"
  COMPILE_DEFINITIONS "${defines}"
  COMPILE_OPTIONS "-Wno-pedantic;-Wno-error=#warnings")
if(PETASOS_UNISTYLES)
  # Quoted sibling includes take precedence over -I. Substitute only the
  # Fabric platform adapter, including when pulled in by ShadowTreeManager.h.
  set(overlay "${include}/unistyles.yaml")
  # On macOS CMake writes /private/tmp as /tmp.
  string(REGEX REPLACE "^/private/" "/" short "${uni}")
  file(WRITE "${overlay}" "{ 'version': 0, 'roots': [
    { 'type': 'file', 'name': '${uni}/shadowTree/NativeProps.h',
      'external-contents': '${CMAKE_CURRENT_LIST_DIR}/NativeProps.h' },
    { 'type': 'file', 'name': '${short}/shadowTree/NativeProps.h',
      'external-contents': '${CMAKE_CURRENT_LIST_DIR}/NativeProps.h' }] }")
  set_property(SOURCE ${styles} "${CMAKE_CURRENT_LIST_DIR}/Unistyles.cpp" APPEND PROPERTY
    COMPILE_OPTIONS -ivfsoverlay "${overlay}" -Wno-error)
endif()
else()
  target_sources(fantom_tester PRIVATE "${CMAKE_CURRENT_LIST_DIR}/Host.cpp")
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

if(PETASOS_WORKLETS)
  if(PETASOS_GESTURES)
    set_property(SOURCE ${gestureSources} APPEND PROPERTY INCLUDE_DIRECTORIES "${PETASOS_WORKLETS}/Common/cpp")
    set_property(SOURCE ${gestureSources} APPEND PROPERTY COMPILE_DEFINITIONS RNGH_USE_WORKLETS=1)
  endif()
  set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${PETASOS_APP}/package.json")
  foreach(lib worklets reanimated)
    string(TOUPPER "${lib}" upper)
    set(pkg "${PETASOS_${upper}}")
    if(pkg)
      set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${pkg}/package.json" "${pkg}/src/featureFlags/staticFlags.json")
      file(GLOB_RECURSE cpp "${pkg}/Common/cpp/${lib}/*.cpp")
      list(APPEND animations ${cpp})
      list(APPEND paths "${pkg}/Common/cpp")
      execute_process(COMMAND node -p "require(process.argv[1]).version" "${pkg}/package.json"
        OUTPUT_VARIABLE version OUTPUT_STRIP_TRAILING_WHITESPACE)
      execute_process(COMMAND node -p "Object.entries({...require(process.argv[1]), ...require(process.argv[2]).${lib}?.staticFeatureFlags}).map(([k,v])=>'['+k+':'+v+']').join('')"
        "${pkg}/src/featureFlags/staticFlags.json" "${PETASOS_APP}/package.json"
        OUTPUT_VARIABLE flags OUTPUT_STRIP_TRAILING_WHITESPACE COMMAND_ERROR_IS_FATAL ANY)
      list(APPEND options "${upper}_VERSION=${version}" "${upper}_FEATURE_FLAGS=${flags}" PETASOS_${upper})
    endif()
  endforeach()
  if(PETASOS_REANIMATED)
    set_property(SOURCE src/NativeFantom.cpp APPEND PROPERTY COMPILE_DEFINITIONS PETASOS_REANIMATED)
    set(codegen "${CMAKE_CURRENT_BINARY_DIR}/reanimated-codegen/jni")
    file(GLOB_RECURSE generated "${codegen}/*.cpp")
    list(APPEND animations ${generated})
    list(APPEND paths "${codegen}")
  endif()
  list(APPEND animations "${CMAKE_CURRENT_LIST_DIR}/Worklets.cpp")
  target_sources(fantom_tester PRIVATE ${animations})
  set_source_files_properties(${animations} PROPERTIES INCLUDE_DIRECTORIES "${paths}"
    COMPILE_DEFINITIONS "${options}" COMPILE_OPTIONS "-Wno-error")
  set_property(SOURCE "${CMAKE_CURRENT_LIST_DIR}/Host.cpp" APPEND PROPERTY COMPILE_DEFINITIONS PETASOS_WORKLETS)
endif()
