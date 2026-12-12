#pragma once

#ifdef __cplusplus
extern "C" {
#endif

/* potree_convert_poll() values besides a finished conversion's status. */
#define POTREE_IDLE (-1000)
#define POTREE_RUNNING (-1001)

int potree_mount_opfs(const char* mount_path);
int potree_convert_json(const char* request_json);
const char* potree_last_error(void);
const char* potree_list_files(const char* dir);
int potree_read_chunk(const char* path, double offset, void* dst, int len);
int potree_file_open(const char* path, double total_size);
const char* potree_memory_json(void);
int potree_input_mount(const char* path);
int potree_input_add(const char* path, const char* key, double size);
int potree_convert_start(const char* request_json);
int potree_convert_poll(void);
double potree_progress(void);

#ifdef __cplusplus
}
#endif
