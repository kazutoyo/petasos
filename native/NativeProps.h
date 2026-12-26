#pragma once
#include <react/renderer/core/ShadowNodeFamily.h>

namespace margelo::nitro::unistyles::shadow {
using facebook::react::ShadowNodeFamily;

// RN main caches the props that already include a native update. Invalidate
// that cache whenever Unistyles merges another update.
inline void mergeNativeProps(const ShadowNodeFamily* family, const folly::dynamic& props) {
  std::lock_guard lock(family->nativePropsMutex);
  auto& native = family->nativeProps_DEPRECATED;
  if (native && native->props.isObject()) {
    native->props.update(props);
    native->appliedProps.reset();
  } else {
    native = std::make_unique<ShadowNodeFamily::NativeProps_DEPRECATED>(props);
  }
}

inline bool hasNativeProps(const ShadowNodeFamily* family) {
  std::lock_guard lock(family->nativePropsMutex);
  return family->nativeProps_DEPRECATED && family->nativeProps_DEPRECATED->props.isObject();
}

inline bool compareProps(const ShadowNodeFamily* family, const folly::dynamic& props, bool committed) {
  std::lock_guard lock(family->nativePropsMutex);
  const auto& native = family->nativeProps_DEPRECATED;
  if (!native || !native->props.isObject() || !props.isObject()) return false;
  for (const auto& [key, value] : props.items()) {
    auto prior = native->props.get_ptr(key);
    if (!prior) {
      if (committed) return false;
      continue;
    }
    if (*prior == value) continue;
    auto name = key.asString();
    std::transform(name.begin(), name.end(), name.begin(), ::tolower);
    if (name.find("color") != std::string::npos && prior->isNumber() && value.isNumber() &&
        static_cast<uint32_t>(prior->asInt()) == static_cast<uint32_t>(value.asInt())) continue;
    return !committed;
  }
  return committed;
}

inline bool hasCommittedNativeProps(const ShadowNodeFamily* family, const folly::dynamic& props) {
  return compareProps(family, props, true);
}
inline bool hasOutdatedNativeProps(const ShadowNodeFamily* family, const folly::dynamic& props) {
  return compareProps(family, props, false);
}
} // namespace margelo::nitro::unistyles::shadow
