#ifndef RHFILES_MODULE_H
#define RHFILES_MODULE_H
#include <stdint.h>
#include <stddef.h>
#ifdef __cplusplus
extern "C" {
#endif

#define RHFILES_MODULE_V1 1u
#define RHFILES_HANDLED 1
#define RHFILES_UNKNOWN 0
#define RHFILES_BAD_ABI (-1)
#define RHFILES_BINARY 2
#define RHFILES_ERROR (-2)

typedef struct { const uint8_t *data; size_t len; } RhBytes;
/* All views, callbacks and contexts are borrowed until invoke returns. A
 * provider starting asynchronous work must retain its own platform resources.
 * An empty view may be NULL. Returning zero from write stops the producer. */
typedef int32_t (*RhWrite)(void *context, RhBytes bytes);
typedef struct {
    uint32_t size, version;
    RhBytes operation, input;
    void *context;
    RhWrite write;
} RhRequestV1;
typedef int32_t (*RhInvoke)(const void *provider, const RhRequestV1 *request);
typedef struct {
    uint32_t size, version;
    RhBytes name;
    const void *context;
    RhInvoke invoke;
} RhServiceV1;
/* The caller owns both records. Dispatch never takes ownership of a buffer. */
int32_t rhfiles_module_call_v1(const RhServiceV1 *, const RhRequestV1 *);
/* In-process linked modules only. The factory and its thread-safe context
 * must live until process exit. A second registration for a name is rejected.
 * UNKNOWN delegates to the original platform handler. Return it only before
 * writing output or performing any side effect. HANDLED returns JSON, BINARY
 * returns bytes, ERROR returns a UTF-8 message. */
typedef int32_t (*RhFactory)(RhServiceV1 *, size_t capacity);
int32_t rhfiles_module_register_v1(RhFactory);

/* directory.encode input. The six lengths partition UTF-8 text in row order:
 * name, path, extension/category, size label, modified label, created label. */
typedef struct {
    uint32_t flags, mode;
    uint64_t size;
    int64_t modified_ms, created_ms;
    uint64_t folder_size;
    uint32_t lengths[6];
} RhDirectoryRowV1;
typedef struct {
    const RhDirectoryRowV1 *rows;
    size_t count;
    RhBytes text, metadata;
} RhDirectoryViewV1;
int32_t rhfiles_directory_service_v1(RhServiceV1 *out, size_t capacity);
#ifdef __cplusplus
}
#endif
#endif
