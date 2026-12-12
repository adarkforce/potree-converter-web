#include "potree_wasm_api.h"

#include <cerrno>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <memory>
#include <mutex>
#include <string>
#include <filesystem>

#include <sys/stat.h>
#include <unistd.h>

#include "json/json.hpp"
#include "logger.h"
#include "potree_converter_runner.h"
#include "potree_runtime_config.h"

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#include <emscripten/wasmfs.h>
#include <emscripten/console.h>
#include <emscripten/heap.h>
#include <malloc.h>
#endif

namespace {

using json = nlohmann::json;

#ifdef __EMSCRIPTEN__
#define POTREE_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define POTREE_EXPORT
#endif

std::mutex error_mutex;
std::string last_error;

void setLastError(std::string message) {
	std::lock_guard<std::mutex> lock(error_mutex);
	last_error = std::move(message);
}

void clearLastErrorState() {
	std::lock_guard<std::mutex> lock(error_mutex);
	last_error.clear();
	logger::clearLastError();
}

std::string getLastErrorMessage() {
	if (potree_runtime::failed()) {
		return potree_runtime::failureMessage();
	}
	std::lock_guard<std::mutex> lock(error_mutex);
	if (!last_error.empty()) {
		return last_error;
	}
	return logger::getLastError();
}

std::vector<std::string> parseSources(const json& request) {
	if (!request.contains("sources")) {
		throw std::runtime_error("request_json is missing 'sources'");
	}

	if (request["sources"].is_string()) {
		return {request["sources"].get<std::string>()};
	}

	if (!request["sources"].is_array()) {
		throw std::runtime_error("'sources' must be a string or an array of strings");
	}

	return request["sources"].get<std::vector<std::string>>();
}

std::vector<std::string> parseStringArray(const json& request, const char* key) {
	if (!request.contains(key)) {
		return {};
	}
	if (!request[key].is_array()) {
		throw std::runtime_error(std::string("'") + key + "' must be an array of strings");
	}
	return request[key].get<std::vector<std::string>>();
}

Options parseOptions(const char* request_json, bool& monitor, int& thread_count, int64_t& memory_limit_mb) {
	if (request_json == nullptr) {
		throw std::runtime_error("request_json must not be null");
	}

	json request = json::parse(request_json);
	Options options;
	options.source = parseSources(request);
	if (options.source.empty()) {
		throw std::runtime_error("'sources' must not be empty");
	}

	if (!request.contains("outdir") || !request["outdir"].is_string()) {
		throw std::runtime_error("request_json is missing string field 'outdir'");
	}

	options.outdir = request["outdir"].get<std::string>();
	options.name = request.value("name", "");
	options.method = request.value("method", "poisson");
	options.encoding = request.value("encoding", "DEFAULT");
	options.coordinateStep = request.value("coordinateStep", 0.0);
	options.chunkMethod = request.value("chunkMethod", "LASZIP");
	options.projection = request.value("projection", "");
	options.pageName = request.value("pageName", "");
	options.pageTitle = request.value("pageTitle", "");
	options.generatePage = request.value("generatePage", false);
	options.keepChunks = request.value("keepChunks", false);
	options.noChunking = request.value("noChunking", false);
	options.noIndexing = request.value("noIndexing", false);
	options.attributes = parseStringArray(request, "attributes");
	monitor = request.value("monitor", false);
	thread_count = request.value("threads", potree_runtime::defaultThreadCount());
	memory_limit_mb = request.value("memoryLimitMB", static_cast<int64_t>(0));
	if (memory_limit_mb < 0) {
		throw std::runtime_error("'memoryLimitMB' must be >= 0");
	}

	if (thread_count < 1) {
		throw std::runtime_error("'threads' must be >= 1");
	}

	if (options.generatePage) {
		throw std::runtime_error("generatePage is not supported by the wasm API");
	}

	return options;
}

void ensureMountParent(const std::string& mount_path) {
	std::filesystem::path path(mount_path);
	auto parent = path.parent_path();
	if (parent.empty() || parent == "/") {
		return;
	}
	std::filesystem::create_directories(parent);
}

} // namespace

extern "C" {

POTREE_EXPORT int potree_mount_opfs(const char* mount_path) {
#ifndef __EMSCRIPTEN__
	setLastError("potree_mount_opfs is only available in Emscripten builds");
	return -1;
#else
	try {
		clearLastErrorState();
		if (mount_path == nullptr || mount_path[0] == '\0') {
			throw std::runtime_error("mount_path must not be empty");
		}

		std::string mount(mount_path);
		if (std::filesystem::exists(mount)) {
			return 0;
		}

		ensureMountParent(mount);
		backend_t opfs = wasmfs_create_opfs_backend();
		int err = wasmfs_create_directory(mount.c_str(), 0777, opfs);
		if (err != 0 && err != -EEXIST) {
			throw std::runtime_error("failed to mount OPFS backend at " + mount);
		}

		return 0;
	} catch (const std::exception& error) {
		setLastError(error.what());
		return -1;
	}
#endif
}

// Streaming file writer: JS streams chunks into WasmFS memory backend.
// Uses ftruncate to pre-allocate the exact file size upfront, avoiding
// std::vector 2x doubling in the memory backend (which would need 3GB
// peak for a 1.1GB file).
static FILE* memfs_file = nullptr;
static std::string memfs_path;
static size_t memfs_written = 0;

// total_size is a double (a JS number, exact up to 2^53) so files over 2 GiB
// pass through the ABI on wasm32 and wasm64 alike.
POTREE_EXPORT int potree_file_open(const char* path, double total_size) {
	try {
		clearLastErrorState();
		if (!path || path[0] == '\0') {
			setLastError("potree_file_open: path must not be empty");
			return -1;
		}
		if (!(total_size > 0) || !std::isfinite(total_size) || total_size != std::floor(total_size)) {
			setLastError("potree_file_open: total_size must be a positive integer");
			return -1;
		}
		if (total_size > static_cast<double>(SIZE_MAX) || total_size > 9007199254740992.0) {
			setLastError("potree_file_open: " + std::to_string(static_cast<uint64_t>(total_size))
				+ " bytes do not fit this build's address space (use the wasm64 converter)");
			return -1;
		}
		const auto size_bytes = static_cast<int64_t>(total_size);
		std::filesystem::create_directories(
			std::filesystem::path(path).parent_path());
		if (memfs_file) {
			fclose(memfs_file);
			memfs_file = nullptr;
		}

		memfs_file = fopen(path, "wb");
		if (!memfs_file) {
			setLastError("potree_file_open: cannot create " + std::string(path));
			return -1;
		}

		int fd = fileno(memfs_file);
		if (ftruncate(fd, static_cast<off_t>(size_bytes)) != 0) {
			fclose(memfs_file);
			memfs_file = nullptr;
			setLastError("potree_file_open: ftruncate failed (OOM?)");
			return -1;
		}
		rewind(memfs_file);

		memfs_path = path;
		memfs_written = 0;

#ifdef __EMSCRIPTEN__
		std::string msg = "memfs: pre-allocated " +
			std::to_string(size_bytes / (1024 * 1024)) + " MB for " + path;
		emscripten_out(msg.c_str());
#endif
		return 0;
	} catch (const std::exception& e) {
		setLastError(std::string("potree_file_open: ") + e.what());
		return -1;
	}
}

POTREE_EXPORT int potree_file_write(const void* data, int size) {
	if (!memfs_file) {
		setLastError("potree_file_write: no file open");
		return -1;
	}
	if (!data || size <= 0) {
		setLastError("potree_file_write: invalid data or size");
		return -1;
	}
	size_t written = fwrite(data, 1, static_cast<size_t>(size), memfs_file);
	if (static_cast<int>(written) != size) {
		setLastError("potree_file_write: write failed");
		return -1;
	}
	memfs_written += written;
	return 0;
}

POTREE_EXPORT int potree_file_close(void) {
	if (!memfs_file) {
		setLastError("potree_file_close: no file open");
		return -1;
	}
	fclose(memfs_file);
	memfs_file = nullptr;

#ifdef __EMSCRIPTEN__
	std::string msg = "memfs: wrote " +
		std::to_string(memfs_written / (1024 * 1024)) + " MB to " + memfs_path;
	emscripten_out(msg.c_str());
#endif
	memfs_path.clear();
	memfs_written = 0;
	return 0;
}

POTREE_EXPORT int potree_convert_json(const char* request_json) {
	try {
		bool monitor = false;
		int thread_count = potree_runtime::defaultThreadCount();
		int64_t memory_limit_mb = 0;
		clearLastErrorState();
		Options options = parseOptions(request_json, monitor, thread_count, memory_limit_mb);
		potree_runtime::setThreadCount(thread_count);
		potree_runtime::setMemoryLimitMB(memory_limit_mb);

		int status = potree_converter::run(std::move(options), "", monitor);
		// The log file sits in the output directory: on OPFS an open file stays locked.
		logger::closeOutputFile();
		return status;
	} catch (const potree_wasm::ExitException& error) {
		logger::closeOutputFile();
		auto message = logger::getLastError();
		if (message.empty()) {
			message = error.what();
		}
		setLastError(message);
		return error.code == 0 ? -1 : error.code;
	} catch (const std::exception& error) {
		logger::closeOutputFile();
		setLastError(error.what());
		return -1;
	} catch (...) {
		logger::closeOutputFile();
		setLastError("unknown error");
		return -1;
	}
}

POTREE_EXPORT int potree_copy_tree(const char* src, const char* dst) {
	try {
		clearLastErrorState();
		if (!src || !dst) {
			setLastError("potree_copy_tree: null argument");
			return -1;
		}
		namespace fs = std::filesystem;
		fs::create_directories(dst);

		for (auto& entry : fs::recursive_directory_iterator(src)) {
			auto rel = fs::relative(entry.path(), src);
			auto target = fs::path(dst) / rel;
			if (entry.is_directory()) {
				fs::create_directories(target);
			} else {
				fs::create_directories(target.parent_path());
				// Manual copy: read from memfs, write to OPFS.
				auto size = fs::file_size(entry.path());
				FILE* fin = fopen(entry.path().c_str(), "rb");
				if (!fin) continue;
				FILE* fout = fopen(target.c_str(), "wb");
				if (!fout) { fclose(fin); continue; }

				constexpr size_t BUF = 1024 * 1024;
				auto buf = std::make_unique<char[]>(BUF);
				size_t remaining = size;
				while (remaining > 0) {
					size_t chunk = std::min(remaining, BUF);
					fread(buf.get(), 1, chunk, fin);
					fwrite(buf.get(), 1, chunk, fout);
					remaining -= chunk;
				}
				fclose(fin);
				fclose(fout);
			}
		}
		return 0;
	} catch (const std::exception& e) {
		setLastError(std::string("potree_copy_tree: ") + e.what());
		return -1;
	}
}

/** JSON array of {"path","size"} for every regular file under dir, with
 *  paths relative to dir. Lets JavaScript copy converter output out of memfs
 *  itself instead of going through a WasmFS OPFS mount. */
POTREE_EXPORT const char* potree_list_files(const char* dir) {
	static thread_local std::string snapshot;
	try {
		clearLastErrorState();
		if (!dir) {
			setLastError("potree_list_files: null argument");
			return nullptr;
		}
		namespace fs = std::filesystem;
		json files = json::array();
		for (auto& entry : fs::recursive_directory_iterator(dir)) {
			if (!entry.is_regular_file()) continue;
			files.push_back({
				{"path", fs::relative(entry.path(), dir).generic_string()},
				{"size", static_cast<double>(entry.file_size())},
			});
		}
		snapshot = files.dump();
		return snapshot.c_str();
	} catch (const std::exception& e) {
		setLastError(std::string("potree_list_files: ") + e.what());
		return nullptr;
	}
}

/** Copies up to len bytes of path, starting at offset, into dst.
 *  Returns the number of bytes copied, or -1 on error. */
POTREE_EXPORT int potree_read_chunk(const char* path, double offset, void* dst, int len) {
	try {
		clearLastErrorState();
		if (!path || !dst || len < 0 || offset < 0) {
			setLastError("potree_read_chunk: invalid argument");
			return -1;
		}
		FILE* fin = fopen(path, "rb");
		if (!fin) {
			setLastError("potree_read_chunk: cannot open " + std::string(path));
			return -1;
		}
		if (fseeko(fin, static_cast<off_t>(offset), SEEK_SET) != 0) {
			fclose(fin);
			setLastError("potree_read_chunk: seek failed in " + std::string(path));
			return -1;
		}
		size_t read = fread(dst, 1, static_cast<size_t>(len), fin);
		fclose(fin);
		return static_cast<int>(read);
	} catch (const std::exception& e) {
		setLastError(std::string("potree_read_chunk: ") + e.what());
		return -1;
	}
}

POTREE_EXPORT int potree_cleanup(const char* path) {
	try {
		clearLastErrorState();
		if (!path) return -1;
		std::filesystem::remove_all(path);
		return 0;
	} catch (const std::exception& e) {
		setLastError(std::string("potree_cleanup: ") + e.what());
		return -1;
	}
}

/** JSON {heapBytes, heapMaxBytes, inUseBytes}: the current wasm heap size
 *  (never shrinks, so it is the peak) and the allocator's bytes in use. */
POTREE_EXPORT const char* potree_memory_json(void) {
	static thread_local std::string snapshot;
	json stats = {
#ifdef __EMSCRIPTEN__
		{"heapBytes", static_cast<double>(emscripten_get_heap_size())},
		{"heapMaxBytes", static_cast<double>(emscripten_get_heap_max())},
		{"inUseBytes", static_cast<double>(mallinfo().uordblks)},
#endif
	};
	snapshot = stats.dump();
	return snapshot.c_str();
}

POTREE_EXPORT const char* potree_last_error(void) {
	static thread_local std::string snapshot;
	snapshot = getLastErrorMessage();
	return snapshot.c_str();
}

} // extern "C"
