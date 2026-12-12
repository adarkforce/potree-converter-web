// Out-of-core conversion: the input is read straight from a JavaScript File
// (no copy into wasm memory), chunks and the octree are written to OPFS
// through WasmFS's OPFS backend, and the conversion runs on its own pthread so
// the module's main runtime thread stays free to serve the input reads and to
// start threads on demand.
//
//   potree_input_mount("/input")              once, main runtime thread
//   potree_input_add("/input/a.laz", "a.laz", size)
//       JS: Module.potreeInputs.set("a.laz", file)
//   potree_convert_start(json)                json may carry "opfsMount": "/opfs"
//   potree_convert_poll()                     POTREE_RUNNING until it returns the status
#include "potree_wasm_api.h"

#include <atomic>
#include <cerrno>
#include <climits>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include <unistd.h>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#include <emscripten/proxying.h>
#include <emscripten/threading.h>

// WasmFS internals (system/lib/wasmfs): the Backend / DataFile interfaces.
// <emscripten/wasmfs.h> is not included: its global `struct Backend` clashes
// with wasmfs::Backend, so the two C entry points used here are declared below.
#include "backend.h"
#include "memory_backend.h"
#include "wasmfs.h"

extern "C" {
int wasmfs_create_directory(const char* path, mode_t mode, wasmfs::backend_t backend);
int wasmfs_create_file(const char* path, mode_t mode, wasmfs::backend_t backend);
}
#endif

#include "json/json.hpp"
#include "potree_runtime_config.h"

#ifdef __EMSCRIPTEN__

// Reads [offset, offset + len) of Module.potreeInputs.get(key) into the heap
// at dst. Runs on the main runtime thread, which owns the File; FileReaderSync
// is synchronous in workers. Returns the bytes read, or -1. `key` is a
// BigInt on wasm64, hence Number(key).
EM_JS(double, potree_input_read_js, (const char* key, double offset, double dst, double len), {
  const file = Module["potreeInputs"] && Module["potreeInputs"].get(UTF8ToString(Number(key)));
  if (!file) return -1;
  const end = Math.min(file.size, offset + len);
  if (end <= offset) return 0;
  const bytes = new Uint8Array(new FileReaderSync().readAsArrayBuffer(file.slice(offset, end)));
  HEAPU8.set(bytes, dst);
  return bytes.length;
});

namespace {

using namespace wasmfs;

struct ReadRequest {
  const std::string* key;
  double offset;
  uint8_t* dst;
  size_t len;
  double result;
};

void runRead(void* arg) {
  auto* request = static_cast<ReadRequest*>(arg);
  request->result = potree_input_read_js(request->key->c_str(), request->offset,
                                         static_cast<double>(reinterpret_cast<uintptr_t>(request->dst)),
                                         static_cast<double>(request->len));
}

/** A read-only file backed by a JavaScript File held by the main runtime thread. */
class InputFile : public DataFile {
  std::string key;
  off_t size;

public:
  InputFile(mode_t mode, backend_t backend, std::string key, off_t size)
    : DataFile(mode, backend), key(std::move(key)), size(size) {}

private:
  int open(oflags_t) override { return 0; }
  int close() override { return 0; }
  int flush() override { return 0; }
  off_t getSize() override { return size; }
  int setSize(off_t) override { return -EPERM; }
  ssize_t write(const uint8_t*, size_t, off_t) override { return -EPERM; }

  /**
   * The C library asks for a kilobyte at a time, and each request that leaves
   * this thread waits for another one. So each thread reads ahead, and answers
   * from memory. Without this an uncompressed LAS took three times as long.
   */
  ssize_t read(uint8_t* buf, size_t len, off_t offset) override {
    constexpr size_t AHEAD = 256 * 1024;
    struct Ahead {
      const InputFile* file = nullptr;
      off_t start = 0;
      std::vector<uint8_t> bytes;
    };
    thread_local Ahead ahead;
    if (offset < 0 || offset >= size || len == 0) return 0;
    if (len >= AHEAD) return readThrough(buf, len, offset);

    const bool held = ahead.file == this && offset >= ahead.start && offset < ahead.start + static_cast<off_t>(ahead.bytes.size());
    if (!held) {
      ahead.file = nullptr;
      ahead.bytes.resize(AHEAD);
      const ssize_t count = readThrough(ahead.bytes.data(), AHEAD, offset);
      if (count <= 0) return count;
      ahead.bytes.resize(static_cast<size_t>(count));
      ahead.start = offset;
      ahead.file = this;
    }
    // Fewer bytes than asked for is a valid answer: the caller comes back for the rest.
    const size_t from = static_cast<size_t>(offset - ahead.start);
    const size_t count = std::min(len, ahead.bytes.size() - from);
    std::memcpy(buf, ahead.bytes.data() + from, count);
    return static_cast<ssize_t>(count);
  }

  ssize_t readThrough(uint8_t* buf, size_t len, off_t offset) {
    // Bounded reads keep each proxied FileReaderSync call short.
    constexpr size_t MAX_READ = 64 * 1024 * 1024;
    size_t done = 0;
    while (done < len && offset + static_cast<off_t>(done) < size) {
      ReadRequest request{&key, static_cast<double>(offset + done), buf + done,
                          std::min(len - done, MAX_READ), -1};
      if (emscripten_is_main_runtime_thread()) {
        runRead(&request);
      } else if (!emscripten_proxy_sync(emscripten_proxy_get_system_queue(),
                                        emscripten_main_runtime_thread_id(), runRead, &request)) {
        return -EIO;
      }
      if (request.result < 0) return -EIO;
      if (request.result == 0) break;
      done += static_cast<size_t>(request.result);
    }
    return static_cast<ssize_t>(done);
  }
};

std::mutex pending_mutex;
std::string pending_key;
off_t pending_size = 0;

class InputBackend : public Backend {
public:
  std::shared_ptr<DataFile> createFile(mode_t mode) override {
    // Only potree_input_add creates files here (under pending_mutex).
    return std::make_shared<InputFile>(mode, this, pending_key, pending_size);
  }
  std::shared_ptr<Directory> createDirectory(mode_t mode) override {
    return std::make_shared<MemoryDirectory>(mode, this);
  }
  std::shared_ptr<Symlink> createSymlink(std::string target) override {
    return std::make_shared<MemorySymlink>(target, this);
  }
};

backend_t input_backend = nullptr;

std::atomic<int> convert_status{POTREE_IDLE};

} // namespace

extern "C" {

EMSCRIPTEN_KEEPALIVE int potree_input_mount(const char* path) {
  if (!path || !path[0]) return -1;
  if (!input_backend) input_backend = wasmFS.addBackend(std::make_unique<InputBackend>());
  int err = wasmfs_create_directory(path, 0777, input_backend);
  return (err == 0 || err == -EEXIST) ? 0 : err;
}

/** Creates `path` (inside the input mount) reading Module.potreeInputs.get(key), `size` bytes. */
EMSCRIPTEN_KEEPALIVE int potree_input_add(const char* path, const char* key, double size) {
  if (!input_backend || !path || !key || !(size >= 0) || size != std::floor(size)) return -1;
  std::lock_guard<std::mutex> lock(pending_mutex);
  pending_key = key;
  pending_size = static_cast<off_t>(size);
  int fd = wasmfs_create_file(path, 0444, input_backend);
  if (fd < 0) return fd;
  ::close(fd);
  return 0;
}

/** Starts potree_convert_json(request) on a new thread; poll with potree_convert_poll. */
EMSCRIPTEN_KEEPALIVE int potree_convert_start(const char* request_json) {
  if (!request_json) return -1;
  int expected = POTREE_IDLE;
  if (!convert_status.compare_exchange_strong(expected, POTREE_RUNNING)) return -1;
  std::string request(request_json);
  try {
    std::thread([request]() {
      int status = -1;
      try {
        auto parsed = nlohmann::json::parse(request);
        std::string mount = parsed.value("opfsMount", "");
        status = mount.empty() ? 0 : potree_mount_opfs(mount.c_str());
        if (status == 0) status = potree_convert_json(request.c_str());
      } catch (...) {
        status = -1;
      }
      convert_status.store(status);
    }).detach();
  } catch (...) {
    convert_status.store(POTREE_IDLE);
    return -1;
  }
  return 0;
}

/** 1 when the conversion failed because of the file: damaged, or with a wrong header. */
EMSCRIPTEN_KEEPALIVE int potree_file_at_fault(void) { return potree_runtime::fileAtFault() ? 1 : 0; }

EMSCRIPTEN_KEEPALIVE double potree_dropped_points(void) { return double(potree_runtime::droppedPoints()); }

/** POTREE_RUNNING while the conversion started by potree_convert_start runs, then its status.
 *  A failure on any thread ends it at once, even if the others are still unwinding. */
EMSCRIPTEN_KEEPALIVE int potree_convert_poll(void) {
  const int status = convert_status.load();
  return status == POTREE_RUNNING && potree_runtime::failed() ? -1 : status;
}

/** See potree_runtime::setProgress: 0 to 3. */
EMSCRIPTEN_KEEPALIVE double potree_progress(void) {
  return potree_runtime::progress();
}

} // extern "C"

#endif // __EMSCRIPTEN__
