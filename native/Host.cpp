#include "platform/TesterTurboModuleProvider.h"
#include <ReactCommon/TurboModule.h>
#ifdef PETASOS_NITRO
#include <CallInvokerDispatcher.hpp>
#include <HybridObjectRegistry.hpp>
#include <InstallNitro.hpp>
#include <NitroLogger.hpp>
#include <ThreadUtils.hpp>
#ifdef PETASOS_MMKV
#include <HybridMMKVFactory.hpp>
#include <HybridMMKVPlatformContextSpec.hpp>
#endif
#include <JSIConverter+Promise.hpp>
#include <filesystem>
#include <pthread.h>
#include <unistd.h>

namespace margelo::nitro {
namespace fs = std::filesystem;

// Fantom runs JS and UI ticks on the main thread. It never pumps GCD.
static std::shared_ptr<Dispatcher> mainDispatcher;

void Logger::nativeLog(LogLevel, const char*, const std::string&) {} // only debug builds log

bool ThreadUtils::isUIThread() { return pthread_main_np() != 0; }

std::string ThreadUtils::getThreadName() {
  char name[64]{};
  pthread_getname_np(pthread_self(), name, sizeof(name));
  return name;
}

void ThreadUtils::setThreadName(const std::string& name) {
  pthread_setname_np(name.c_str());
}

std::shared_ptr<Dispatcher> ThreadUtils::createUIThreadDispatcher() {
  return mainDispatcher;
}

#ifdef PETASOS_MMKV
struct Files {
  fs::path path;
  bool temporary = false;

  Files() {
    if (auto dir = std::getenv("PETASOS_FILES_DIR"); dir && *dir) {
      path = fs::absolute(dir);
    } else {
      auto pattern = (fs::temp_directory_path() / "petasos.XXXXXX").string();
      if (!mkdtemp(pattern.data())) throw std::system_error(errno, std::generic_category());
      path = pattern;
      temporary = true;
    }
  }

  ~Files() {
    std::error_code ec;
    if (temporary) fs::remove_all(path, ec);
  }
};

struct PlatformContext final : mmkv::HybridMMKVPlatformContextSpec {
  PlatformContext() : HybridObject(TAG) {}

  static const fs::path& root() {
    static Files files;
    return files.path;
  }

  std::string getBaseDirectory() override { return (root() / "mmkv").string(); }

  std::optional<std::string> getAppGroupDirectory() override {
    // Only the iOS JavaScript of MMKV asks for it. The app shares it with extensions, which do not run here.
    return (root() / "app-group").string();
  }
};

#endif

#ifdef PETASOS_UNISTYLES
namespace unistyles {
void install(jsi::Runtime&, const std::shared_ptr<react::CallInvoker>&);
}
#endif

struct NitroModule final : react::TurboModule {
  explicit NitroModule(const std::shared_ptr<react::CallInvoker>& invoker)
      : TurboModule("NitroModules", invoker) {
    methodMap_["install"] = {0, [](jsi::Runtime& rt, TurboModule& mod, const jsi::Value*, size_t) {
      try {
        mainDispatcher = std::make_shared<CallInvokerDispatcher>(static_cast<NitroModule&>(mod).jsInvoker_);
        install(rt, mainDispatcher);
#ifdef PETASOS_UNISTYLES
        unistyles::install(rt, static_cast<NitroModule&>(mod).jsInvoker_);
#endif
        return jsi::Value::null();
      } catch (const std::exception& e) {
        return jsi::Value(jsi::String::createFromUtf8(rt, e.what()));
      }
    }};

    // Neither package exports an async JS method. Attach the resolver before
    // scheduling so even the fastest worker must dispatch back through RN.
    if (std::getenv("PETASOS_TEST_NITRO")) {
      methodMap_["testPromise"] = {0, [](jsi::Runtime& rt, TurboModule&, const jsi::Value*, size_t) {
        auto pending = Promise<bool>::create();
        auto result = JSIConverter<decltype(pending)>::toJSI(rt, pending);
        ThreadPool::shared().run([pending] { pending->resolve(!ThreadUtils::isUIThread()); });
        return result;
      }};
    }
  }
};
} // namespace margelo::nitro
#endif

namespace facebook::react {
#ifdef PETASOS_WORKLETS
std::shared_ptr<TurboModule> createWorklets(const std::string&, const std::shared_ptr<CallInvoker>&);
#endif
#ifdef PETASOS_GESTURES
std::shared_ptr<TurboModule> createGestures(const std::shared_ptr<CallInvoker>&);
#endif
TurboModuleProvider TesterTurboModuleProvider::getTurboModuleProvider() {
#ifdef PETASOS_MMKV
  using namespace margelo::nitro;
  HybridObjectRegistry::registerHybridObjectConstructor("MMKVFactory", [] {
    return std::make_shared<margelo::nitro::mmkv::HybridMMKVFactory>();
  });
  HybridObjectRegistry::registerHybridObjectConstructor("MMKVPlatformContext", [] {
    return std::make_shared<PlatformContext>();
  });
#endif
  return [](const std::string& name, const std::shared_ptr<CallInvoker>& invoker)
      -> std::shared_ptr<TurboModule> {
#ifdef PETASOS_GESTURES
    if (name == "RNGestureHandlerModule") return createGestures(invoker);
#endif
#ifdef PETASOS_WORKLETS
    if (auto module = createWorklets(name, invoker)) return module;
#endif
#ifdef PETASOS_NITRO
    if (name == "NitroModules") return std::make_shared<margelo::nitro::NitroModule>(invoker);
#endif
    return nullptr;
  };
}
} // namespace facebook::react
