// Ray down the z-axis through a one-dimensional projection of a BVH.
// Compare a permuted allocation with depth-first storage of the same nodes.
#include <stdio.h>

enum { LEAVES = 1024, SLOTS = 2 * LEAVES };
struct Node { unsigned lo, hi, left, right; };
static struct Node nodes[SLOTS];
static unsigned next;

static unsigned build(unsigned lo, unsigned hi) {
    unsigned index = next++;
#ifndef LOCAL_LAYOUT
    index = (index * 487u) % SLOTS; // odd multiplier permutes power-of-two slots
#endif
    struct Node n = {lo, hi, 0, 0};
    if (hi - lo > 1) {
        unsigned mid = (lo + hi) / 2;
        n.left = build(lo, mid);
        n.right = build(mid, hi);
    }
    nodes[index] = n;
    return index;
}

static unsigned hit(unsigned index, unsigned x) {
    const struct Node *n = &nodes[index];
    if (x < n->lo || x >= n->hi) return 0;
    if (n->hi - n->lo == 1) return n->lo + 1;
    return hit(n->left, x) + hit(n->right, x);
}

int main(void) {
    unsigned root = build(0, LEAVES), sum = 0;
    for (unsigned x = 0; x < LEAVES; ++x) sum += hit(root, x);
    printf("%u\n", sum);
    return sum != LEAVES * (LEAVES + 1) / 2;
}
