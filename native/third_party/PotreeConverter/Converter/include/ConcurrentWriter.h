#pragma once

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <fstream>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

#include "unsuck/unsuck.hpp"
#include "potree_runtime_config.h"

/**
 * Appends to many files from a thread of its own. Opening a file in the
 * browser's storage takes about a millisecond, so it waits until a file has
 * something worth writing, and always writes the one with the most.
 */
struct ConcurrentWriter {

	static constexpr int64_t WORTH_WRITING = 4 * 1024 * 1024;

	struct Pending {
		std::vector<std::shared_ptr<Buffer>> parts;
		int64_t bytes = 0;
	};

	/** In bytes. Above this the threads that produce wait. */
	const int64_t maxWaiting;
	std::unordered_map<std::string, Pending> waiting;
	int64_t waitingBytes = 0;
	bool joinRequested = false;

	std::mutex mtx;
	std::condition_variable changed;
	std::thread writerThread;

	explicit ConcurrentWriter(int64_t maxWaiting) : maxWaiting(maxWaiting), writerThread([this] { run(); }) {}

	~ConcurrentWriter() {
		join();
	}

	/** Waits while too much is waiting to be written. */
	void write(const std::string& path, std::shared_ptr<Buffer> data) {
		std::unique_lock<std::mutex> lock(mtx);
		changed.wait(lock, [this] { return waitingBytes < maxWaiting; });
		Pending& pending = waiting[path];
		pending.bytes += data->size;
		waitingBytes += data->size;
		pending.parts.push_back(std::move(data));
		changed.notify_all();
	}

	void join() {
		{
			std::lock_guard<std::mutex> lock(mtx);
			joinRequested = true;
		}
		changed.notify_all();
		if (writerThread.joinable()) writerThread.join();
	}

private:

	using Entry = std::unordered_map<std::string, Pending>::iterator;

	/** The file to write now, or the end: more may still come for each of them. */
	Entry next() {
		const Entry largest = std::max_element(waiting.begin(), waiting.end(), [](auto& a, auto& b) { return a.second.bytes < b.second.bytes; });
		const bool now = joinRequested || waitingBytes >= maxWaiting / 2;
		return largest != waiting.end() && (now || largest->second.bytes >= WORTH_WRITING) ? largest : waiting.end();
	}

	void run() {
		while (true) {
			std::string path;
			Pending pending;
			{
				std::unique_lock<std::mutex> lock(mtx);
				changed.wait(lock, [this] { return (joinRequested && waiting.empty()) || next() != waiting.end(); });
				if (waiting.empty()) return;
				const Entry entry = next();
				path = entry->first;
				pending = std::move(entry->second);
				waiting.erase(entry);
			}

			std::fstream file(path, std::ios::out | std::ios::app | std::ios::binary);
			for (const auto& part : pending.parts) file.write(part->data_char, part->size);
			file.close();
			// Recorded, not thrown: this is the writer's own thread. The conversion
			// ends as failed while the queue drains.
			if (!file.good()) potree_runtime::fail(potree_runtime::storageFullMessage("the temporary chunks"));

			{
				std::lock_guard<std::mutex> lock(mtx);
				waitingBytes -= pending.bytes;
			}
			changed.notify_all();
		}
	}

};
