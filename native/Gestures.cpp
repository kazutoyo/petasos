#include <ReactCommon/TurboModule.h>
#include <ReactCommon/TurboModuleWithJSIBindings.h>
#include <react/renderer/components/rngesturehandler_codegen/ComponentDescriptors.h>
#include <jsi/JSIDynamic.h>
#include "RNGHRuntimeDecorator.h"

namespace facebook::react {
// Gesture Handler 3.4 and later ask the module for its id instead.
template <typename Decorator>
void installRNBindings(jsi::Runtime& rt, auto setter) {
  if constexpr (requires { Decorator::installRNRuntimeBindings(rt, 0, setter); }) Decorator::installRNRuntimeBindings(rt, 0, setter);
  else Decorator::installRNRuntimeBindings(rt, setter);
}

void registerPetasosComponents(ComponentDescriptorProviderRegistry& registry) {
  registry.add(concreteComponentDescriptorProvider<RNGestureHandlerDetectorComponentDescriptor>());
  registry.add(concreteComponentDescriptorProvider<RNGestureHandlerRootViewComponentDescriptor>());
  registry.add(concreteComponentDescriptorProvider<RNGestureHandlerButtonComponentDescriptor>());
}

struct Gestures final : TurboModule, TurboModuleWithJSIBindings {
  // Worklets run on the same thread. Drain after event delivery to avoid re-entering Fabric.
  using Operations = std::vector<std::pair<int, folly::dynamic>>;
  Operations configs;
  std::shared_ptr<Operations> operations = std::make_shared<Operations>();

  auto setter() {
    return [queue = operations](int tag, int state) {
      queue->emplace_back(tag, state);
    };
  }

  explicit Gestures(const std::shared_ptr<CallInvoker>& invoker)
      : TurboModule("RNGestureHandlerModule", invoker) {
    methodMap_["installUIRuntimeBindings"] = {0, [](jsi::Runtime& rt, TurboModule& mod, const jsi::Value*, size_t) {
      auto ui = gesturehandler::RNGHRuntimeDecorator::tryFindUIRuntime(rt);
      if (!ui.runtime) return jsi::Value(false);
      gesturehandler::RNGHRuntimeDecorator::installUIRuntimeBindings(*ui.runtime, static_cast<Gestures&>(mod).setter());
      return jsi::Value(true);
    }};
    methodMap_["updateGestureHandlerConfig"] = {2, [](jsi::Runtime& rt, TurboModule& mod, const jsi::Value* args, size_t) {
      static_cast<Gestures&>(mod).configs.emplace_back(args[0].asNumber(), jsi::dynamicFromValue(rt, args[1]));
      return jsi::Value::undefined();
    }};
    methodMap_["flushOperations"] = {0, [](jsi::Runtime&, TurboModule& mod, const jsi::Value*, size_t) {
      auto& self = static_cast<Gestures&>(mod);
      for (auto& config : self.configs) self.operations->push_back(std::move(config));
      self.configs.clear();
      return jsi::Value::undefined();
    }};
    methodMap_["drain"] = {1, [](jsi::Runtime& rt, TurboModule& mod, const jsi::Value* args, size_t) {
      auto& queue = *static_cast<Gestures&>(mod).operations;
      if (queue.empty()) return jsi::Value(false);
      auto apply = args[0].asObject(rt).asFunction(rt);
      for (auto& [tag, value] : std::exchange(queue, {})) {
        apply.call(rt, tag, jsi::valueFromDynamic(rt, value));
      }
      return jsi::Value(true);
    }};
  }

  void installJSIBindingsWithRuntime(jsi::Runtime& rt) override {
    installRNBindings<gesturehandler::RNGHRuntimeDecorator>(rt, setter());
  }
};

std::shared_ptr<TurboModule> createGestures(const std::shared_ptr<CallInvoker>& invoker) {
  return std::make_shared<Gestures>(invoker);
}
} // namespace facebook::react
