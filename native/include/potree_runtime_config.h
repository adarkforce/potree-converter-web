#pragma once

#include <atomic>
#include <cstdint>
#include <ios>
#include <string>

namespace potree_runtime {

int defaultThreadCount();
int getThreadCount();
void setThreadCount(int count);

/** How much memory the indexer's threads may take together, in MB. 0 means
 *  the default. */
void setMemoryLimitMB(int64_t megabytes);
int64_t memoryLimitBytes();

/** A share of that memory. Waits until it is free: a share larger than all of
 *  it is given when no other is taken, so there is always progress. */
class MemoryReservation {
public:
  explicit MemoryReservation(int64_t bytes);
  ~MemoryReservation();
  MemoryReservation(const MemoryReservation&) = delete;
  MemoryReservation& operator=(const MemoryReservation&) = delete;

private:
  const int64_t bytes;
};

/** Records the first failure of a conversion. Safe from any thread. The
 *  conversion then counts as failed at once, even if another thread never
 *  returns: the caller throws the whole module away. */
void fail(const std::string& message);
/** The same, when the fault is in the file and not in the conversion. */
void failFile(const std::string& message);
bool fileAtFault();
bool failed();
std::string failureMessage();

/** What to tell the person when `what` could not be written for lack of room. */
std::string storageFullMessage(const std::string& what);
/** Throws (and records the failure) when a stream could not write everything:
 *  the disk or the browser's storage quota is full. */
void requireWritten(const std::ios& stream, const std::string& what);

/** Copies of a point that were left out, because there were too many in one place. */
void addDroppedPoints(int64_t count);
int64_t droppedPoints();

/** Progress as `pass + fraction`: pass 0 counts the points, 1 distributes
 *  them into chunks, 2 builds the octree. 3 means done. */
void setProgress(int pass, int64_t processed, int64_t total);
double progress();

} // namespace potree_runtime
