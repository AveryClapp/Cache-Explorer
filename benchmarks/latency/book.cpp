// Local replay example, no I/O or allocations inside the timed operation.
// Each message contains 256 absolute level updates to one side of a book.
// Compare a linear price lookup with dense tick indexing on identical inputs.
#include <array>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <vector>

namespace {
using Clock = std::chrono::steady_clock;
constexpr int runs = 6, events = 20000, warmup = 2000;
constexpr unsigned ticks = 128;
struct Level { unsigned price, quantity; };
using Message = std::array<Level, 256>;
using Book = std::array<Level, ticks>;
struct Sample { int64_t ns; uint64_t digest; };

template<bool indexed>
uint64_t update(Book& book, const Message& message) {
    uint64_t digest = 0;
    for (const auto& level : message) {
        unsigned i = indexed ? level.price - 1000 : 0;
        if (!indexed) {
            while (book[i].price != level.price) ++i;
        }
        // Depend on each old value so the compiler cannot drop intermediate writes.
        digest = digest * 131 + book[i].quantity;
        book[i].quantity = level.quantity;
    }
    return digest;
}

template<bool indexed>
std::vector<Sample> replay(const std::vector<Message>& input) {
    Book book{};
    for (unsigned i = 0; i < ticks; ++i) book[i].price = i + 1000;
    std::vector<Sample> samples(events);
    for (int i = 0; i < warmup; ++i) update<indexed>(book, input[i]);
    for (int i = 0; i < events; ++i) {
        const auto& message = input[i + warmup];
        const auto start = Clock::now();
        std::atomic_signal_fence(std::memory_order_seq_cst);
        const auto digest = update<indexed>(book, message);
        std::atomic_signal_fence(std::memory_order_seq_cst);
        const auto end = Clock::now();
        samples[i] = {std::chrono::duration_cast<std::chrono::nanoseconds>(end - start).count(), digest};
    }
    for (const auto& level : book) samples.back().digest = samples.back().digest * 131 + level.quantity;
    return samples;
}
}

int main() {
    std::vector<Message> input(events + warmup);
    std::vector<Sample> baseline, candidate;
    std::puts("# hardware-explorer-latency-v1 {\"runs\":6,\"eventsPerRun\":20000,\"warmup\":2000,"
              "\"baseline\":\"Linear lookup\",\"candidate\":\"Tick index\",\"workload\":\"book256-v1\","
              "\"clock\":\"std::chrono::steady_clock\",\"boundary\":\"256 level updates incl. digest\","
              "\"host\":\"local example\",\"order\":\"alternating AB/BA\",\"concurrency\":\"single thread\",\"build\":\"" __VERSION__ "\"}");
    std::puts("run,event_id,baseline_ns,candidate_ns");
    for (int run = 1; run <= runs; ++run) {
        uint32_t state = 0x914519u + run;
        for (auto& message : input) {
            for (auto& level : message) {
                state ^= state << 13; state ^= state >> 17; state ^= state << 5;
                level = {1000 + (state % ticks), (state >> 8) & 1023u};
            }
        }
        if (run % 2) {
            baseline = replay<false>(input);
            candidate = replay<true>(input);
        } else {
            candidate = replay<true>(input);
            baseline = replay<false>(input);
        }
        for (int i = 0; i < events; ++i) {
            if (baseline[i].digest != candidate[i].digest || baseline[i].ns <= 0 || candidate[i].ns <= 0) {
                std::fprintf(stderr, "Digest mismatch or inadequate clock resolution in run %d at event %d\n", run, i + 1);
                return EXIT_FAILURE;
            }
            std::printf("%d,%d,%lld,%lld\n", run, i + 1,
                        static_cast<long long>(baseline[i].ns), static_cast<long long>(candidate[i].ns));
        }
    }
    return std::fflush(stdout) == 0 && !std::ferror(stdout) ? EXIT_SUCCESS : EXIT_FAILURE;
}
