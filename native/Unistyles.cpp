#include <HybridObjectRegistry.hpp>
#include <ReactCommon/CallInvoker.h>
#include <cstdlib>
#include <optional>
#include <string>
#include "HybridStyleSheet.h"
#include "HybridShadowRegistry.h"

namespace margelo::nitro::unistyles {

namespace {
std::optional<std::string> jsonString(const std::string& json, const char* key) {
  auto needle = std::string("\"") + key + "\"";
  auto pos = json.find(needle);
  if (pos == std::string::npos) return std::nullopt;
  pos = json.find(':', pos + needle.size());
  if (pos == std::string::npos) return std::nullopt;
  pos = json.find('"', pos + 1);
  if (pos == std::string::npos) return std::nullopt;
  auto end = json.find('"', pos + 1);
  if (end == std::string::npos) return std::nullopt;
  return json.substr(pos + 1, end - pos - 1);
}

std::optional<double> jsonNumber(const std::string& json, const char* key, size_t from = 0) {
  auto needle = std::string("\"") + key + "\"";
  auto pos = json.find(needle, from);
  if (pos == std::string::npos) return std::nullopt;
  pos = json.find(':', pos + needle.size());
  if (pos == std::string::npos) return std::nullopt;
  const char* start = json.c_str() + pos + 1;
  char* end = nullptr;
  double val = std::strtod(start, &end);
  if (end == start) return std::nullopt;
  return val;
}

struct DeviceConfig {
  bool ios = false;
  double width = 411.43;
  double height = 923.43;
  double scale = 2.625;
  double fontScale = 1.0;
  double insetTop = 24.0;
  double insetBottom = 24.0;
  double insetLeft = 0.0;
  double insetRight = 0.0;
  bool dark = false;

  static DeviceConfig load() {
    DeviceConfig cfg;
    const char* raw = std::getenv("PETASOS_DEVICE");
    if (!raw || !*raw) return cfg;
    std::string json(raw);
    if (auto platform = jsonString(json, "platform"); platform && *platform == "ios") {
      cfg.ios = true;
      cfg.width = 402.0;
      cfg.height = 874.0;
      cfg.scale = 3.0;
      cfg.insetTop = 62.0;
      cfg.insetBottom = 34.0;
    }
    if (auto v = jsonNumber(json, "width")) cfg.width = *v;
    if (auto v = jsonNumber(json, "height")) cfg.height = *v;
    if (auto v = jsonNumber(json, "scale")) cfg.scale = *v;
    if (auto v = jsonNumber(json, "fontScale")) cfg.fontScale = *v;
    if (auto insetsPos = json.find("\"insets\""); insetsPos != std::string::npos) {
      if (auto v = jsonNumber(json, "top", insetsPos)) cfg.insetTop = *v;
      if (auto v = jsonNumber(json, "bottom", insetsPos)) cfg.insetBottom = *v;
      if (auto v = jsonNumber(json, "left", insetsPos)) cfg.insetLeft = *v;
      if (auto v = jsonNumber(json, "right", insetsPos)) cfg.insetRight = *v;
    }
    if (auto scheme = jsonString(json, "colorScheme"); scheme && *scheme == "dark") cfg.dark = true;
    return cfg;
  }
};
} // namespace

// Configured from PETASOS_DEVICE before the app bundle runs (defaults to Android Pixel 9 portrait).
struct Platform final : HybridNativePlatformSpec {
  DeviceConfig cfg_ = DeviceConfig::load();

  Platform() : HybridObject(TAG) {}

  Insets getInsets() override { return Insets(cfg_.insetTop, cfg_.insetBottom, cfg_.insetLeft, cfg_.insetRight, 0); }
  ColorScheme getColorScheme() override { return cfg_.dark ? ColorScheme::DARK : ColorScheme::LIGHT; }
  double getFontScale() override { return cfg_.fontScale; }
  double getPixelRatio() override { return cfg_.scale; }
  Orientation getOrientation() override { return cfg_.width > cfg_.height ? Orientation::LANDSCAPE : Orientation::PORTRAIT; }
  std::string getContentSizeCategory() override { return "Default"; }
  Dimensions getScreenDimensions() override { return Dimensions(cfg_.width, cfg_.height); }
  Dimensions getStatusBarDimensions() override { return Dimensions(getScreenDimensions().width, getInsets().top); }
  Dimensions getNavigationBarDimensions() override { return Dimensions(getScreenDimensions().width, getInsets().bottom); }
  bool getPrefersRtlDirection() override { return false; }

  UnistylesNativeMiniRuntime getMiniRuntime() override {
    return UnistylesNativeMiniRuntime(getColorScheme(), getScreenDimensions(), getContentSizeCategory(),
        getInsets(), getPixelRatio(), getFontScale(), getPrefersRtlDirection(),
        getStatusBarDimensions(), getNavigationBarDimensions(), true, false);
  }

  void registerPlatformListener(const std::function<void(const std::vector<UnistyleDependency>&, const UnistylesNativeMiniRuntime&)>&) override {}
  void registerImeListener(const std::function<void(const UnistylesNativeMiniRuntime&)>&) override {}
  void unregisterPlatformListeners() override {}
  void setRootViewBackgroundColor(double) override { throw std::runtime_error("Unistyles.setRootViewBackgroundColor"); }
  void setNavigationBarHidden(bool) override { throw std::runtime_error("Unistyles.setNavigationBarHidden"); }
  void setStatusBarHidden(bool) override { throw std::runtime_error("Unistyles.setStatusBarHidden"); }
  void setImmersiveMode(bool) override { throw std::runtime_error("Unistyles.setImmersiveMode"); }
};

// Unistyles 3.9 and later release the state of a runtime themselves, when the runtime is destroyed.
template <typename Registry>
struct Ownership {
  uint64_t generation;
  explicit Ownership(jsi::Runtime& rt) {
    if constexpr (requires { Registry::get().takeOwnership(rt); }) generation = Registry::get().takeOwnership(rt);
    else generation = Registry::get().takeOwnership();
  }
  ~Ownership() {
    if constexpr (requires { Registry::get().releaseOwnership(generation); }) Registry::get().releaseOwnership(generation);
  }
};

void install(jsi::Runtime& rt, const std::shared_ptr<facebook::react::CallInvoker>& invoker) {
  auto owner = std::make_shared<Ownership<core::UnistylesRegistry>>(rt);
  rt.setRuntimeData({0x4e65c9b3, 0x9aef, 0x41ce, 0xbe0a, 0x78c4395a46de}, owner);
  auto runtime = std::make_shared<HybridUnistylesRuntime>(std::make_shared<Platform>(),
      [invoker](std::function<void(jsi::Runtime&)>&& fn) { invoker->invokeAsync(std::move(fn)); },
      owner->generation);
  auto sheet = std::make_shared<HybridStyleSheet>(runtime);
  HybridObjectRegistry::registerHybridObjectConstructor("UnistylesRuntime", [runtime] { return runtime; });
  HybridObjectRegistry::registerHybridObjectConstructor("UnistylesStyleSheet", [sheet] { return sheet; });
  HybridObjectRegistry::registerHybridObjectConstructor("UnistylesShadowRegistry", [runtime] {
    return std::make_shared<HybridShadowRegistry>(runtime);
  });
}
} // namespace margelo::nitro::unistyles
