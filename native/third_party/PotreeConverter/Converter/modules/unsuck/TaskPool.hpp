
#pragma once

#include <thread>
#include <mutex>
#include <atomic>
#include <deque>
#include <vector>
#include <functional>
#include <atomic>
#include <exception>

#include "potree_runtime_config.h"

//using namespace std;

using std::thread;
using std::atomic;
using std::mutex;
using std::vector;
using std::deque;
using std::function;
using std::lock_guard;

// might be better off using https://github.com/progschj/ThreadPool
template<class Task>
class TaskPool {
public:
	size_t numThreads = 0;
	deque<shared_ptr<Task>> tasks;
	using TaskProcessorType = function<void(shared_ptr<Task>)>;
	TaskProcessorType processor;

	vector<thread> threads;

	atomic<bool> isClosed = false;
	atomic<int> busyThreads = 0;

	mutex mtx_task;

	// First exception thrown by a task; close() rethrows it. An exception that
	// leaves a std::thread terminates the whole program.
	std::exception_ptr failure = nullptr;

	// When numThreads == 0, tasks run synchronously in addTask/close.
	// This avoids Emscripten pthread proxy deadlocks where pthreads
	// need to proxy IO to the calling thread, but that thread is
	// blocked in sleep_for / thread::join.
	bool synchronous = false;

	TaskPool(size_t numThreads, TaskProcessorType processor) {
		this->numThreads = numThreads;
		this->processor = processor;
		this->synchronous = (numThreads == 0);

		if (synchronous) return;

		for (size_t i = 0; i < numThreads; i++) {

			threads.emplace_back([this]() {

				while (true) {

					shared_ptr<Task> task = nullptr;

					{ // retrieve task or leave thread if done
						lock_guard<mutex> lock(mtx_task);

						bool allDone = tasks.size() == 0 && isClosed;
						bool workAvailable = tasks.size() > 0;

						if (allDone) {
							break;
						} else if (workAvailable) {
							task = tasks.front();
							tasks.pop_front();

							if (task != nullptr) {
								busyThreads++;
							}
						}
					}

					if (task != nullptr) {
						try {
							this->processor(task);
						} catch (const std::exception& error) {
							fail(error.what(), std::current_exception());
						} catch (...) {
							fail("unknown error", std::current_exception());
						}
						busyThreads--;
					} else {
						std::this_thread::sleep_for(std::chrono::milliseconds(10));
					}
				}

			});
		}

	}

	~TaskPool() {
		this->join();
	}

	void fail(const std::string& message, std::exception_ptr error) {
		lock_guard<mutex> lock(mtx_task);
		if (failure == nullptr) {
			failure = error;
		}
		tasks.clear();
		potree_runtime::fail(message);
	}

	void addTask(shared_ptr<Task> t) {
		if (synchronous) {
			processor(t);
			return;
		}

		lock_guard<mutex> lock(mtx_task);
		tasks.push_back(t);
	}

	void close() {
		join();
		if (failure != nullptr) {
			std::exception_ptr error = failure;
			failure = nullptr;
			std::rethrow_exception(error);
		}
	}

	void join() {
		if (isClosed) {
			return;
		}

		isClosed = true;

		for (thread& t : threads) {
			t.join();
		}
	}

	bool isWorkDone() {
		if (synchronous) return true;

		lock_guard<mutex> lock(mtx_task);

		bool noTasksLeft = tasks.size() == 0;
		bool noTasksInProcess = busyThreads == 0;

		return noTasksLeft && noTasksInProcess;
	}

	void waitTillEmpty() {
		if (synchronous) return;

		while (true) {

			size_t size = 0;

			{
				lock_guard<mutex> lock(mtx_task);

				size = tasks.size();
			}

			if (size == 0) {
				return;
			} else {
				std::this_thread::sleep_for(std::chrono::milliseconds(10));
			}

		}

	}

};

