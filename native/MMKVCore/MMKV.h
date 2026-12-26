#pragma once
#include <MMKV/MMKV.h>

// FORCE_POSIX puts the mode constants in the global namespace.
namespace mmkv {
using ::MMKV_SINGLE_PROCESS;
using ::MMKV_MULTI_PROCESS;
}
