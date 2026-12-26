#include "AppSettings.h"
#include "TesterMountingManager.h"
#include <worklets/Tools/PlatformLogger.h>
#include <ReactCommon/TurboModule.h>
#include <worklets/NativeModules/WorkletsModuleProxy.h>
#include <worklets/WorkletRuntime/RuntimeBindings.h>
#include <pthread.h>
#ifdef PETASOS_REANIMATED
#include <reanimated/RuntimeDecorators/RNRuntimeDecorator.h>
#include <react/renderer/scheduler/Scheduler.h>
#include <react/renderer/uimanager/consistency/ShadowTreeRevisionProvider.h>
#include <react/renderer/uimanager/UIManagerBinding.h>
#endif

namespace facebook::react {
namespace {
struct UIQueue final : worklets::UIScheduler {
  bool queryIsOnUIThread() const override { return pthread_main_np(); }
  bool pending() const { return !uiJobs_.empty(); }
  // The library's own triggerUI() differs between Worklets versions.
  void drain() { while (!uiJobs_.empty()) uiJobs_.pop()(); }
};

struct State {
  double now = 0;
  std::vector<std::function<void(double)>> frames;
  std::shared_ptr<UIQueue> queue = std::make_shared<UIQueue>();
  std::shared_ptr<worklets::RNRuntimeStatus> status = std::make_shared<worklets::RNRuntimeStatus>();
  std::shared_ptr<worklets::WorkletsModuleProxy> proxy;
#ifdef PETASOS_REANIMATED
  std::shared_ptr<reanimated::ReanimatedModuleProxy> animated;
#endif
  ~State() { status->setDead(); }

  bool flush(bool frame) {
    bool pending = queue->pending();
    queue->drain();
    if (frame) {
      auto callbacks = std::exchange(frames, {});
      for (auto& callback : callbacks) callback(now);
    }
#ifdef PETASOS_REANIMATED
    if (animated) animated->performOperations();
#endif
    return pending || queue->pending();
  }
};

constexpr jsi::UUID key{0x937a3f12, 0x9853, 0x4112, 0x9312, 0x135ad4398213};
auto state(jsi::Runtime& rt) {
  return std::static_pointer_cast<State>(rt.getRuntimeData(key));
}

struct Module final : TurboModule {
  Module(const std::string& name, const std::shared_ptr<CallInvoker>& invoker) : TurboModule(name, invoker) {
#ifdef PETASOS_REANIMATED
    if (name == "ReanimatedModule") {
      methodMap_["installTurboModule"] = {0, [](jsi::Runtime& rt, TurboModule& mod, const jsi::Value*, size_t) {
        auto s = state(rt);
        if (!s || !s->proxy) throw jsi::JSError(rt, "Install Worklets before Reanimated");
        auto& manager = UIManagerBinding::getBinding(rt)->getUIManager();
        auto runtime = s->proxy->getUIWorkletRuntime();
        reanimated::PlatformDepMethodsHolder methods{};
        methods.requestRender = [p = s.get()](auto fn) { p->frames.push_back(std::move(fn)); };
        methods.getAnimationTimestamp = [p = s.get()] { return p->now; };
#ifdef __APPLE__
        methods.forceScreenSnapshotFunction = [](int) { return false; };
        methods.readMountedViewPropsFunction = [](int) { return nullptr; };
#endif
        methods.synchronouslyUpdateUIPropsFunction = [&manager](int tag, const folly::dynamic& props) {
          manager.synchronouslyUpdateViewOnUIThread(tag, props);
        };
        methods.registerSensor = [](int, int, int, auto) { return -1; };
        methods.unregisterSensor = [](int) {};
        methods.subscribeForKeyboardEvents = [](auto, bool, bool) { return -1; };
        methods.unsubscribeFromKeyboardEvents = [](int) {};
        methods.setGestureStateFunction = [](int, int) {};
        methods.maybeFlushUIUpdatesQueueFunction = [] {};
        methods.attachPseudoSelector = [](auto...) {};
        methods.detachPseudoSelector = [](auto...) {};
        s->animated = std::make_shared<reanimated::ReanimatedModuleProxy>(
            runtime, s->queue, rt, static_cast<Module&>(mod).jsInvoker_, methods, false);
        s->animated->init(methods);
        reanimated::RNRuntimeDecorator::decorate(rt, runtime->getJSIRuntime(), s->animated);
        auto scheduler = static_cast<Scheduler*>(manager.getDelegate());
        s->animated->initializeFabric(scheduler->getUIManager());
        scheduler->addEventListener(std::make_shared<EventListener>([weak = std::weak_ptr(s)](const RawEvent& event) {
          auto owner = weak.lock();
          return owner && pthread_main_np() && owner->animated->handleRawEvent(event, owner->now);
        }));
        return jsi::Value(true);
      }};
      return;
    }
#endif
    methodMap_["installTurboModule"] = {1, [](jsi::Runtime& rt, TurboModule& mod, const jsi::Value* args, size_t) {
      auto s = std::make_shared<State>();
      rt.setRuntimeData(key, s);
      auto configValue = rt.global().getProperty(rt, "__petasosConfig");
      if (configValue.isObject()) {
        s->now = configValue.asObject(rt).getPropertyAsFunction(rt, "timestamp").call(rt).asNumber();
      }
      auto js = std::make_shared<worklets::JSScheduler>(rt, static_cast<Module&>(mod).jsInvoker_, [] { return pthread_main_np(); });
      auto bindings = std::make_shared<worklets::RuntimeBindings>(
          [weak = std::weak_ptr(s)](auto fn) { if (auto owner = weak.lock()) owner->frames.push_back(std::move(fn)); },
          rt.global().getPropertyAsFunction(rt, "nativeLoggingHook").getHostFunction(rt), nullptr);
      s->proxy = std::make_shared<worklets::WorkletsModuleProxy>(js, s->queue, bindings, s->status);
      worklets::BundleModeConfig config{args[0].getBool(), nullptr, AppSettings::defaultBundlePath};
      if (config.enabled) {
        config.script = std::make_shared<worklets::ScriptBuffer>(JSBigFileString::fromPath(config.sourceURL));
      }
      s->proxy->attachToRNRuntime(rt, config);
      rt.global().setProperty(rt, "__petasosUI", jsi::Function::createFromHostFunction(rt,
          jsi::PropNameID::forAscii(rt, "flushUI"), 2, [](jsi::Runtime& rt, const auto&, const auto* args, size_t count) {
            auto s = state(rt);
            s->now = args[0].getNumber();
            if (count == 1) return jsi::Value::undefined();
            return jsi::Value(s->flush(args[1].getBool()));
          }));
      return jsi::Value(true);
    }};
    methodMap_["start"] = {0, [](jsi::Runtime& rt, TurboModule&, const jsi::Value*, size_t) {
      auto s = state(rt);
      s->proxy->start();
      auto& ui = s->proxy->getUIWorkletRuntime()->getJSIRuntime();
      ui.global().getPropertyAsObject(ui, "performance").setProperty(ui, "now", jsi::Function::createFromHostFunction(
          ui, jsi::PropNameID::forAscii(ui, "now"), 0, [p = s.get()](auto&, const auto&, const auto*, size_t) {
            return jsi::Value(p->now);
          }));
      auto date = rt.global().getPropertyAsFunction(rt, "Date");
      auto offset = date.getPropertyAsFunction(rt, "now").call(rt).asNumber() - s->now;
      ui.global().getPropertyAsFunction(ui, "Date").setProperty(ui, "now", jsi::Function::createFromHostFunction(
          ui, jsi::PropNameID::forAscii(ui, "now"), 0, [p = s.get(), offset](auto&, const auto&, const auto*, size_t) {
            return jsi::Value(p->now + offset);
          }));
      return jsi::Value(true);
    }};
    methodMap_["prepareBundleMode"] = methodMap_["toggleSlowAnimationsOnUIRuntime"] =
        {0, [](jsi::Runtime&, TurboModule&, const jsi::Value*, size_t) { return jsi::Value(false); }};
  }
};
}

#ifdef PETASOS_REANIMATED
// Layout animations override mounting transactions after Fabric computes
// bounding rects. Exiting views can even outlive their React fibers.
void readMountedProps(jsi::Runtime& rt, const TesterMountingManager& mounts,
                      const ShadowNode& node, folly::dynamic& props) {
  auto s = state(rt);
  if (!s || !s->animated) return;
  auto view = mounts.getMountedView(node.getSurfaceId(), node.getTag());
  props["mounted"] = view != nullptr;
  if (!view) return;
  auto style = std::dynamic_pointer_cast<const ViewProps>(view->props);
  if (style && !props.count("opacity")) props["opacity"] = style->opacity;

  auto& manager = UIManagerBinding::getBinding(rt)->getUIManager();
  auto root = manager.getShadowTreeRevisionProvider()->getCurrentRevision(node.getSurfaceId());
  if (!root) return;
  auto ancestors = node.getFamily().getAncestors(*root);
  if (ancestors.empty()) return;
  const auto& [parent, index] = ancestors.back();
  auto layout = dynamic_cast<const LayoutableShadowNode*>(parent.get().getChildren()[index].get());
  if (!layout) return;
  auto frame = layout->getLayoutMetrics().frame;
  // Fabric flattens layout-only ancestors into the mounted frame.
  for (auto it = ancestors.rbegin(); it != ancestors.rend(); ++it) {
    const auto& ancestor = it->first.get();
    if (ancestor.getTag() == view->parentTag) break;
    if (auto box = dynamic_cast<const LayoutableShadowNode*>(&ancestor)) {
      frame.origin += box->getLayoutMetrics().frame.origin;
    }
  }
  auto mounted = view->layoutMetrics.frame;
  if (frame != mounted) {
    props["layoutDelta"] = folly::dynamic::array(
        mounted.origin.x - frame.origin.x, mounted.origin.y - frame.origin.y,
        mounted.size.width - frame.size.width, mounted.size.height - frame.size.height);
  }
}
#endif

std::shared_ptr<TurboModule> createWorklets(const std::string& name, const std::shared_ptr<CallInvoker>& invoker) {
  if (name == "WorkletsModule"
#ifdef PETASOS_REANIMATED
      || name == "ReanimatedModule"
#endif
  ) return std::make_shared<Module>(name, invoker);
  return nullptr;
}
} // namespace facebook::react

void worklets::PlatformLogger::log(const std::string& message) {
  fprintf(stderr, "%s\n", message.c_str());
}
