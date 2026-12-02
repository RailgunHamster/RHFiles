#include "../include/rhfiles_module.h"
#include <string.h>
#define CHECK_LAYOUT(name, expression) typedef char name[(expression) ? 1 : -1]
CHECK_LAYOUT(request_size, sizeof(RhRequestV1) == 8 + 6*sizeof(void*));
CHECK_LAYOUT(service_size, sizeof(RhServiceV1) == 8 + 4*sizeof(void*));
CHECK_LAYOUT(row_lengths, offsetof(RhDirectoryRowV1, lengths) == 40);
CHECK_LAYOUT(row_size, sizeof(RhDirectoryRowV1) == 64);
CHECK_LAYOUT(view_size, sizeof(RhDirectoryViewV1) == 6*sizeof(void*));

static int32_t count_bytes(void *context, RhBytes bytes) {
    size_t *total = (size_t *)context;
    if (*total == 0 && (bytes.len != 24 || memcmp(bytes.data, "RHDB", 4))) return 0;
    *total += bytes.len;
    return 1;
}

int main(void) {
    RhServiceV1 provider;
    RhDirectoryRowV1 row = {0};
    RhDirectoryViewV1 view = {&row, 1, {NULL, 0}, {NULL, 0}};
    size_t received = 0;
    RhRequestV1 call = {sizeof(RhRequestV1), RHFILES_MODULE_V1,
        {(const uint8_t *)"directory.encode", 16}, {(const uint8_t *)&view, sizeof(view)},
        &received, count_bytes};
    if (rhfiles_directory_service_v1(&provider, sizeof(provider)) != 1) return 1;
    if (rhfiles_module_call_v1(&provider, &call) != RHFILES_BINARY || received != 24+64) return 2;
    call.version++;
    if (rhfiles_module_call_v1(&provider, &call) != RHFILES_BAD_ABI) return 3;
    return 0;
}
