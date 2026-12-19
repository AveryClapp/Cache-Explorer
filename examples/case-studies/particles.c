// Gather a force for each particle. Input order can change, total force cannot.
#include <stdio.h>

enum { CELLS = 8192, COUNT = 4 * CELLS };
static unsigned force[CELLS], cells[COUNT];

int main(void) {
    for (unsigned i = 0; i < CELLS; ++i) force[i] = i % 17;
    for (unsigned i = 0; i < COUNT; ++i) {
#ifdef LOCAL_LAYOUT
        cells[i] = i / 4;
#else
        cells[i] = (i * 1543u) % CELLS;
#endif
    }
    unsigned total = 0;
    for (int step = 0; step < 4; ++step)
        for (unsigned i = 0; i < COUNT; ++i) total += force[cells[i]];
    printf("%u\n", total);
    return 0;
}
