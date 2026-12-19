// A direct-address join with two workers publishing progress to separate counters.
#include <pthread.h>
#include <stdio.h>

enum { KEYS = 1024, ROWS = 16384 };
static unsigned char present[KEYS];
struct Count {
    volatile unsigned value;
#ifdef LOCAL_LAYOUT
    char pad[64 - sizeof(unsigned)];
#endif
};
static _Alignas(64) struct Count counts[2];

static void *probe(void *arg) {
    struct Count *count = arg;
    unsigned first = count == &counts[0] ? 0 : ROWS / 2;
    for (unsigned row = first; row < first + ROWS / 2; ++row)
        if (present[row % KEYS]) ++count->value;
    return NULL;
}

int main(void) {
    for (unsigned i = 0; i < KEYS; i += 2) present[i] = 1;
    pthread_t workers[2];
    for (int i = 0; i < 2; ++i)
        if (pthread_create(&workers[i], NULL, probe, &counts[i])) return 2;
    for (int i = 0; i < 2; ++i)
        if (pthread_join(workers[i], NULL)) return 2;
    unsigned total = counts[0].value + counts[1].value;
    printf("%u\n", total);
    return total != ROWS / 2;
}
