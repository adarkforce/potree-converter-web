#include "potree_runtime_config.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <condition_variable>
#include <mutex>
#include <stdexcept>
#include <thread>

namespace {

std::atomic<int> configured_thread_count{0};
std::atomic<int64_t> configured_memory_limit_mb{0};

std::mutex memory_mutex;
std::condition_variable memory_freed;
int64_t memory_reserved = 0;

std::mutex failure_mutex;
std::string failure_message;
std::atomic<bool> has_failed{false};
std::atomic<bool> file_at_fault{false};
std::atomic<double> current_progress{0.0};
std::atomic<int64_t> dropped_points{0};

constexpr int64_t MB = 1024 * 1024;

// A cap only: the pthread pool itself is sized at run time from navigator.hardwareConcurrency.
int maxSafeThreads() {
#ifdef POTREE_WASM_MAX_SAFE_THREADS
  return POTREE_WASM_MAX_SAFE_THREADS;
#else
  return 256; // native builds: no practical limit
#endif
}

} // namespace

namespace potree_runtime {

int defaultThreadCount() {
#ifdef __EMSCRIPTEN__
  return 1;
#else
  return std::max(1u, std::thread::hardware_concurrency());
#endif
}

int getThreadCount() {
  int configured = configured_thread_count.load();
  return configured > 0 ? configured : defaultThreadCount();
}

void setThreadCount(int count) {
  int capped = std::min(std::max(1, count), maxSafeThreads());
  configured_thread_count.store(capped);
}

void setMemoryLimitMB(int64_t megabytes) {
  configured_memory_limit_mb.store(std::max<int64_t>(0, megabytes));
}

int64_t memoryLimitBytes() {
  constexpr int64_t DEFAULT_MB = 2048;
  const int64_t configured = configured_memory_limit_mb.load();
  return (configured > 0 ? configured : DEFAULT_MB) * MB;
}

MemoryReservation::MemoryReservation(int64_t bytes) : bytes(bytes) {
  std::unique_lock<std::mutex> lock(memory_mutex);
  memory_freed.wait(lock, [this] { return memory_reserved == 0 || memory_reserved + this->bytes <= memoryLimitBytes(); });
  memory_reserved += bytes;
}

MemoryReservation::~MemoryReservation() {
  {
    std::lock_guard<std::mutex> lock(memory_mutex);
    memory_reserved -= bytes;
  }
  memory_freed.notify_all();
}

namespace {
void recordFailure(const std::string& message, bool fileFault) {
  std::lock_guard<std::mutex> lock(failure_mutex);
  if (has_failed.load()) return;
  failure_message = message;
  file_at_fault.store(fileFault);
  has_failed.store(true);
}
} // namespace

void fail(const std::string& message) { recordFailure(message, false); }

void failFile(const std::string& message) { recordFailure(message, true); }

bool fileAtFault() { return file_at_fault.load(); }

void addDroppedPoints(int64_t count) { dropped_points += count; }
int64_t droppedPoints() { return dropped_points.load(); }

bool failed() { return has_failed.load(); }

std::string failureMessage() {
  std::lock_guard<std::mutex> lock(failure_mutex);
  return failure_message;
}

std::string storageFullMessage(const std::string& what) {
  return "Could not write " + what + ": the browser's storage is full. Delete converted clouds or free some disk space. "
    "In a private window there is little storage: use a normal one.";
}

void requireWritten(const std::ios& stream, const std::string& what) {
  if (stream.good()) return;
  const std::string message = storageFullMessage(what);
  fail(message);
  throw std::runtime_error(message);
}

void setProgress(int pass, int64_t processed, int64_t total) {
  const double fraction = total > 0 ? std::clamp(static_cast<double>(processed) / static_cast<double>(total), 0.0, 1.0) : 0.0;
  const double next = std::min(3.0, pass + fraction);
  double previous = current_progress.load();
  while (next > previous && !current_progress.compare_exchange_weak(previous, next)) {}
}

double progress() { return current_progress.load(); }

} // namespace potree_runtime
