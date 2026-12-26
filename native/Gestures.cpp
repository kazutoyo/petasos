#include <ReactCommon/TurboModule.h>
#include <ReactCommon/TurboModuleWithJSIBindings.h>
#include <react/renderer/components/rngesturehandler_codegen/ComponentDescriptors.h>
#include "RNGHRuntimeDecorator.h"

namespace facebook::react {
void registerPetasosComponents(ComponentDescriptorProviderRegistry& registry) {
  registry.add(concreteComponentDescriptorProvider<RNGestureHandlerDetectorComponentDescriptor>());
  registry.add(concreteComponentDescriptorProvider<RNGestureHandlerRootViewComponentDescriptor>());
  registry.add(concreteComponentDescriptorProvider<RNGestureHandlerButtonComponentDescriptor>());
}

struct Gestures final : TurboModule, TurboModuleWithJSIBindings {
  explicit Gestures(const std::shared_ptr<CallInvoker>& invoker)
      : TurboModule("RNGestureHandlerModule", invoker) {
    methodMap_["installUIRuntimeBindings"] = {0, [](jsi::Runtime& rt, TurboModule&, const jsi::Value*, size_t) {
      auto ui = gesturehandler::RNGHRuntimeDecorator::tryFindUIRuntime(rt);
      if (!ui.runtime) return jsi::Value(false);
      gesturehandler::RNGHRuntimeDecorator::installUIRuntimeBindings(*ui.runtime, [](int, int) {});
      return jsi::Value(true);
    }};
    methodMap_["flushOperations"] = {0, [](jsi::Runtime&, TurboModule&, const jsi::Value*, size_t) {
      return jsi::Value::undefined();
    }};
  }

  void installJSIBindingsWithRuntime(jsi::Runtime& rt) override {
    gesturehandler::RNGHRuntimeDecorator::installRNRuntimeBindings(rt, 0, [](int, int) {});
  }
};

std::shared_ptr<TurboModule> createGestures(const std::shared_ptr<CallInvoker>& invoker) {
  return std::make_shared<Gestures>(invoker);
}
} // namespace facebook::react
