// What native packages only find on a Mac or on Android. Included in front of every source file on Linux.
#pragma once
#include <functional>
#include <pthread.h>
#include <unistd.h>
inline int pthread_main_np() { return getpid() == gettid(); }
inline int pthread_setname_np(const char* name) { return pthread_setname_np(pthread_self(), name); }

namespace folly { struct dynamic; }
namespace reanimated { using SynchronouslyUpdateUIPropsFunction = std::function<void(int, const folly::dynamic&)>; }
