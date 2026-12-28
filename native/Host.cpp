#include "platform/TesterTurboModuleProvider.h"
#include <ReactCommon/TurboModule.h>
#include <cerrno>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <map>
#include <mutex>
#include <stdexcept>
#include <string>
#include <system_error>
#include <unistd.h>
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
#include <pthread.h>
#endif

namespace petasos {
namespace fs = std::filesystem;
namespace jsi = facebook::jsi;

struct Files {
  fs::path path;
  bool temporary = false;

  Files() {
    if (auto dir = std::getenv("PETASOS_FILES_DIR"); dir && *dir) {
      path = fs::absolute(dir);
      fs::create_directories(path);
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

  static const fs::path& root() {
    static Files files;
    return files.path;
  }
};

struct StateModule final : facebook::react::TurboModule {
  fs::path file_;
  std::mutex mutex_;
  std::map<std::string, std::string> entries_;

  explicit StateModule(const std::shared_ptr<facebook::react::CallInvoker>& invoker)
      : TurboModule("PetasosState", invoker), file_(Files::root() / "device-state.kv") {
    load();
    methodMap_["getString"] = {1, [](jsi::Runtime& rt, TurboModule& mod, const jsi::Value* args, size_t count) {
      if (count < 1) return jsi::Value::undefined();
      auto& self = static_cast<StateModule&>(mod);
      std::lock_guard<std::mutex> lock(self.mutex_);
      auto it = self.entries_.find(args[0].asString(rt).utf8(rt));
      if (it == self.entries_.end()) return jsi::Value::undefined();
      return jsi::Value(jsi::String::createFromUtf8(rt, it->second));
    }};
    methodMap_["contains"] = {1, [](jsi::Runtime& rt, TurboModule& mod, const jsi::Value* args, size_t count) {
      if (count < 1) return jsi::Value(false);
      auto& self = static_cast<StateModule&>(mod);
      std::lock_guard<std::mutex> lock(self.mutex_);
      return jsi::Value(self.entries_.count(args[0].asString(rt).utf8(rt)) > 0);
    }};
    methodMap_["set"] = {2, [](jsi::Runtime& rt, TurboModule& mod, const jsi::Value* args, size_t count) {
      if (count < 2) return jsi::Value::undefined();
      auto& self = static_cast<StateModule&>(mod);
      std::lock_guard<std::mutex> lock(self.mutex_);
      self.entries_[args[0].asString(rt).utf8(rt)] = args[1].asString(rt).utf8(rt);
      self.save();
      return jsi::Value::undefined();
    }};
    methodMap_["remove"] = {1, [](jsi::Runtime& rt, TurboModule& mod, const jsi::Value* args, size_t count) {
      if (count < 1) return jsi::Value::undefined();
      auto& self = static_cast<StateModule&>(mod);
      std::lock_guard<std::mutex> lock(self.mutex_);
      if (self.entries_.erase(args[0].asString(rt).utf8(rt))) self.save();
      return jsi::Value::undefined();
    }};
    methodMap_["getAllKeys"] = {0, [](jsi::Runtime& rt, TurboModule& mod, const jsi::Value*, size_t) {
      auto& self = static_cast<StateModule&>(mod);
      std::lock_guard<std::mutex> lock(self.mutex_);
      jsi::Array keys(rt, self.entries_.size());
      size_t i = 0;
      for (const auto& entry : self.entries_) keys.setValueAtIndex(rt, i++, jsi::String::createFromUtf8(rt, entry.first));
      return jsi::Value(rt, keys);
    }};
    methodMap_["getEnv"] = {1, [](jsi::Runtime& rt, TurboModule&, const jsi::Value* args, size_t count) {
      if (count < 1) return jsi::Value::undefined();
      auto name = args[0].asString(rt).utf8(rt);
      if (name != "PETASOS_DEVICE" && name != "PETASOS_CLOCK") return jsi::Value::undefined();
      auto val = std::getenv(name.c_str());
      return val && *val ? jsi::Value(jsi::String::createFromUtf8(rt, val)) : jsi::Value::undefined();
    }};
  }

  void load() {
    std::ifstream in(file_, std::ios::binary);
    if (!in) return;
    size_t keyLen = 0, valLen = 0;
    while (in >> keyLen >> valLen) {
      if (in.get() != '\n') break;
      std::string key(keyLen, '\0'), val(valLen, '\0');
      in.read(key.data(), static_cast<std::streamsize>(keyLen));
      in.read(val.data(), static_cast<std::streamsize>(valLen));
      if (!in) break;
      in.get();
      entries_[std::move(key)] = std::move(val);
    }
  }

  void save() const {
    auto tmp = file_;
    tmp += "." + std::to_string(getpid()) + ".tmp";
    {
      std::ofstream out(tmp, std::ios::binary | std::ios::trunc);
      if (!out) throw std::runtime_error("Failed to open device state file");
      for (const auto& [k, v] : entries_) {
        out << k.size() << ' ' << v.size() << '\n';
        out.write(k.data(), static_cast<std::streamsize>(k.size()));
        out.write(v.data(), static_cast<std::streamsize>(v.size()));
        out.put('\n');
      }
      out.flush();
      if (!out) throw std::runtime_error("Failed to write device state file");
    }
    fs::rename(tmp, file_);
  }
};
} // namespace petasos

#ifdef PETASOS_NITRO
namespace margelo::nitro {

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
struct PlatformContext final : mmkv::HybridMMKVPlatformContextSpec {
  PlatformContext() : HybridObject(TAG) {}

  std::string getBaseDirectory() override { return (petasos::Files::root() / "mmkv").string(); }

  std::optional<std::string> getAppGroupDirectory() override {
    // Only the iOS JavaScript of MMKV asks for it. The app shares it with extensions, which do not run here.
    return (petasos::Files::root() / "app-group").string();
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
    if (name == "PetasosState") return std::make_shared<petasos::StateModule>(invoker);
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
