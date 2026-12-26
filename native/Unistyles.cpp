#include <HybridObjectRegistry.hpp>
#include <ReactCommon/CallInvoker.h>
#include "HybridStyleSheet.h"
#include "HybridShadowRegistry.h"

namespace margelo::nitro::unistyles {

// NativePlatform+android.kt for a fixed portrait, edge-to-edge window.
struct Platform final : HybridNativePlatformSpec {
  Platform() : HybridObject(TAG) {}

  Insets getInsets() override { return Insets(24, 24, 0, 0, 0); }
  ColorScheme getColorScheme() override { return ColorScheme::LIGHT; }
  double getFontScale() override { return 1; }
  double getPixelRatio() override { return 2.625; }
  Orientation getOrientation() override { return Orientation::PORTRAIT; }
  std::string getContentSizeCategory() override { return "Default"; }
  Dimensions getScreenDimensions() override { return Dimensions(411.43, 923.43); }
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

struct Ownership {
  uint64_t generation = core::UnistylesRegistry::get().takeOwnership();
  ~Ownership() { core::UnistylesRegistry::get().releaseOwnership(generation); }
};

void install(jsi::Runtime& rt, const std::shared_ptr<facebook::react::CallInvoker>& invoker) {
  auto owner = std::make_shared<Ownership>();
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
