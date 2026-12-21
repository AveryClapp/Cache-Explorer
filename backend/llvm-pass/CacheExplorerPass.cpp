#include "CacheExplorerPass.hpp"
#include "llvm/ADT/StringMap.h"
#include "llvm/ADT/StringExtras.h"
#include "llvm/Support/SHA256.h"
#include "llvm/Transforms/Utils/ModuleUtils.h"
#include "llvm/Transforms/Utils/BasicBlockUtils.h"
#include "llvm/Support/JSON.h"
#include <optional>
#include "llvm/IR/DebugInfoMetadata.h"
#include "llvm/IR/IRBuilder.h"
#include "llvm/IR/PassManager.h"
#include "llvm/Passes/PassBuilder.h"
#include "llvm/Passes/PassPlugin.h"
#include "llvm/Support/raw_ostream.h"

using namespace llvm;

// Selective instrumentation settings (loaded from environment variables)
static std::vector<std::string> InstrumentOnly;
static std::vector<std::string> ExcludePatterns;

// Configuration flags - set via environment variables
// CACHE_EXPLORER_DEBUG=1 - enable debug output
// CACHE_EXPLORER_INCLUDE_STL=1 - instrument STL/standard library (disabled by default)
static bool DebugFiltering = false;
static bool IncludeStdLib = false;
static bool ConfigInitialized = false;

static void initConfig() {
  if (!ConfigInitialized) {
    ConfigInitialized = true;
    if (const char *env = getenv("CACHE_EXPLORER_DEBUG")) {
      DebugFiltering = (env[0] == '1');
    }
    if (const char *env = getenv("CACHE_EXPLORER_INCLUDE_STL")) {
      IncludeStdLib = (env[0] == '1');
      if (DebugFiltering && IncludeStdLib)
        errs() << "[CacheExplorer] STL instrumentation ENABLED\n";
    }

    // Parse selective instrumentation options from environment
    if (const char *env = getenv("CACHE_EXPLORER_INSTRUMENT_ONLY")) {
      std::string patterns(env);
      size_t start = 0, end;
      while ((end = patterns.find(',', start)) != std::string::npos) {
        InstrumentOnly.push_back(patterns.substr(start, end - start));
        start = end + 1;
      }
      if (start < patterns.length()) {
        InstrumentOnly.push_back(patterns.substr(start));
      }
      if (DebugFiltering) {
        errs() << "[CacheExplorer] Instrument-only patterns: ";
        for (const auto &p : InstrumentOnly) errs() << p << " ";
        errs() << "\n";
      }
    }

    if (const char *env = getenv("CACHE_EXPLORER_EXCLUDE")) {
      std::string patterns(env);
      size_t start = 0, end;
      while ((end = patterns.find(',', start)) != std::string::npos) {
        ExcludePatterns.push_back(patterns.substr(start, end - start));
        start = end + 1;
      }
      if (start < patterns.length()) {
        ExcludePatterns.push_back(patterns.substr(start));
      }
      if (DebugFiltering) {
        errs() << "[CacheExplorer] Exclude patterns: ";
        for (const auto &p : ExcludePatterns) errs() << p << " ";
        errs() << "\n";
      }
    }

  }
}

namespace {

// Counter for generating unique basic block IDs (avoids BlockAddress issues on ARM64)
static uint64_t GlobalBBCounter = 0;

// Counter for generating unique conditional-branch site IDs
static uint64_t GlobalBranchCounter = 0;

/// Check if a source file path is from system/library headers that should be skipped
bool isSystemHeader(StringRef Filename) {
  // Always skip empty or synthetic filenames (no source info available)
  if (Filename.empty())
    return true;
  if (Filename.starts_with("<") || Filename == "<unknown>")
    return true;

  // If user wants STL instrumentation, include system headers
  if (IncludeStdLib)
    return false;

  // Skip standard library headers (angle-bracket includes become these paths)
  if (Filename.starts_with("/usr/include") ||
      Filename.starts_with("/usr/lib") ||
      Filename.starts_with("/usr/local/include") ||
      Filename.starts_with("/Library/Developer") ||      // macOS SDK
      Filename.starts_with("/Applications/Xcode") ||     // Xcode toolchain
      Filename.starts_with("/opt/homebrew") ||           // Homebrew on ARM Mac
      Filename.starts_with("/usr/local/Cellar") ||       // Homebrew on Intel Mac
      Filename.contains("/include/c++/") ||              // libstdc++ headers
      Filename.contains("/include/bits/") ||             // GCC internal headers
      Filename.contains("/include/ext/") ||              // GCC extensions
      Filename.contains("/__clang/") ||                  // Clang builtin headers
      Filename.contains("/lib/clang/"))                  // Clang resource dir
    return true;

  return false;
}

/// Quick check for STL/library function names (faster than debug info lookup)
bool isLibraryFunctionName(StringRef Name) {
  // If user explicitly wants STL instrumentation, don't filter by name
  if (IncludeStdLib)
    return false;

  // C++ STL functions are mangled with _ZNSt (libc++) or _ZSt (libstdc++)
  if (Name.starts_with("_ZNSt") || Name.starts_with("_ZSt"))
    return true;

  // LLVM internal functions
  if (Name.starts_with("__clang_") || Name.starts_with("__cxx_"))
    return true;

  // C library functions (mangled)
  if (Name.starts_with("__libc_") || Name.starts_with("__gxx_"))
    return true;

  // Rust standard library functions (mangled names)
  // _ZN3std - std::*
  // _ZN4core - core::*
  // _ZN5alloc - alloc::*
  if (Name.starts_with("_ZN3std") || Name.starts_with("_ZN4core") ||
      Name.starts_with("_ZN5alloc"))
    return true;

  return false;
}

/// Simple glob match: supports * as "match any sequence of characters".
/// Handles patterns like "*.cpp", "hot_*", "src/*/utils.cpp", "*_test".
static bool globMatch(StringRef str, StringRef pattern) {
  size_t si = 0, pi = 0;
  size_t star_pi = StringRef::npos, star_si = 0;

  while (si < str.size()) {
    if (pi < pattern.size() && pattern[pi] == '*') {
      star_pi = pi++;
      star_si = si;
    } else if (pi < pattern.size() &&
               (pattern[pi] == str[si] || pattern[pi] == '?')) {
      pi++;
      si++;
    } else if (star_pi != StringRef::npos) {
      pi = star_pi + 1;
      si = ++star_si;
    } else {
      return false;
    }
  }
  while (pi < pattern.size() && pattern[pi] == '*') pi++;
  return pi == pattern.size();
}

/// Check if function/file matches a pattern (supports wildcards and file paths)
bool matchesPattern(StringRef str, StringRef pattern) {
  if (pattern == "*") return true;
  if (str == pattern) return true;

  // If pattern contains a glob wildcard, use glob matching
  if (pattern.contains("*")) {
    return globMatch(str, pattern);
  }

  // If pattern looks like a file path or extension, do substring match
  if (pattern.contains("/") || pattern.contains(".")) {
    return str.contains(pattern);
  }

  // For simple function names (no wildcards, no paths), do smart matching
  // This prevents "func_1" from matching "func_10"
  // But allows "func_1" to match mangled names like "_Z6func_1v"
  if (str.contains(pattern)) {
    size_t pos = str.find(pattern);
    if (pos != StringRef::npos) {
      // Check character before pattern
      bool start_ok = (pos == 0);
      if (!start_ok && pos > 0) {
        char before = str[pos - 1];
        start_ok = (before == '_' || before == '$' ||
                    std::isdigit(before) || !std::isalnum(before));
      }

      // Check character after pattern
      bool end_ok = (pos + pattern.size() >= str.size());
      if (!end_ok) {
        char after = str[pos + pattern.size()];
        // REJECT if followed by a digit (prevents "func_1" from matching "func_10")
        end_ok = !std::isdigit(after);
      }

      if (start_ok && end_ok) return true;
    }
  }

  return false;
}

/// Check if a function should be instrumented
bool shouldInstrumentFunction(const Function &F) {
  initConfig();

  // Skip declarations (no body)
  if (F.isDeclaration())
    return false;

  // Skip LLVM intrinsics
  if (F.isIntrinsic())
    return false;

  StringRef FuncName = F.getName();

  // Get source file information
  SmallString<256> FullPath;
  if (DISubprogram *SP = F.getSubprogram()) {
    if (SP->getFile()) {
      StringRef Filename = SP->getFile()->getFilename();
      StringRef Directory = SP->getFile()->getDirectory();

      // Build full path
      if (!Directory.empty() && !Filename.starts_with("/")) {
        FullPath = Directory;
        FullPath += "/";
        FullPath += Filename;
      } else {
        FullPath = Filename;
      }
    }
  }

  // Phase 2: Check exclusion patterns (blacklist)
  for (const auto &pattern : ExcludePatterns) {
    if (matchesPattern(FuncName, pattern) || matchesPattern(FullPath, pattern)) {
      if (DebugFiltering)
        errs() << "[EXCLUDED] " << FuncName << " (matches: " << pattern << ")\n";
      return false;
    }
  }

  // Phase 3: Check inclusion patterns (whitelist)
  // If whitelist exists, only instrument functions that match
  if (!InstrumentOnly.empty()) {
    bool matches = false;
    for (const auto &pattern : InstrumentOnly) {
      if (matchesPattern(FuncName, pattern) || matchesPattern(FullPath, pattern)) {
        matches = true;
        break;
      }
    }
    if (!matches) {
      if (DebugFiltering)
        errs() << "[SKIP whitelist] " << FuncName << "\n";
      return false;
    }
  }

  // Phase 4: Existing filters (library functions, system headers)
  // Fast path: check function name first (avoids debug info lookup)
  if (isLibraryFunctionName(FuncName)) {
    if (DebugFiltering)
      errs() << "[SKIP libfunc] " << FuncName << "\n";
    return false;
  }

  // Skip functions with no debug info at all
  if (!F.getSubprogram()) {
    if (DebugFiltering)
      errs() << "[SKIP no-dbg] " << FuncName << "\n";
    return false;
  }

  // Check if the function's source file is a system header
  if (!FullPath.empty() && isSystemHeader(FullPath)) {
    if (DebugFiltering)
      errs() << "[SKIP sysheader] " << FuncName << " @ " << FullPath << "\n";
    return false;
  }

  // Passed all filters - instrument this function
  if (DebugFiltering && !FullPath.empty())
    errs() << "[INSTRUMENT] " << FuncName << " @ " << FullPath << "\n";
  else if (DebugFiltering)
    errs() << "[INSTRUMENT] " << FuncName << "\n";

  return true;
}

// Runtime declarations and source strings belong to the LLVM module. Reuse
// them across functions without retaining pointers beyond the pass invocation.
class Instrumentation {
  Module &M;
  LLVMContext &Ctx;
  StringMap<GlobalVariable *> Files;
  std::string FunctionTag;

  Type *Ptr = PointerType::getUnqual(Ctx);
  Type *I32 = Type::getInt32Ty(Ctx);
  Type *I64 = Type::getInt64Ty(Ctx);

  FunctionCallee hook(StringRef Name, ArrayRef<Type *> Args) {
    return M.getOrInsertFunction(Name, FunctionType::get(Type::getVoidTy(Ctx), Args, false));
  }
  FunctionCallee accessHook(StringRef Name) { return hook(Name, {Ptr, I32, Ptr, I32}); }

  FunctionCallee Load = accessHook("__tag_mem_load");
  FunctionCallee Store = accessHook("__tag_mem_store");
  FunctionCallee Prefetch = hook("__tag_prefetch", {Ptr, I32, Type::getInt8Ty(Ctx), Ptr, I32});
  FunctionCallee VectorLoad = accessHook("__tag_vector_load");
  FunctionCallee VectorStore = accessHook("__tag_vector_store");
  FunctionCallee AtomicLoad = accessHook("__tag_atomic_load");
  FunctionCallee AtomicRMW = accessHook("__tag_atomic_rmw");
  FunctionCallee AtomicStore = accessHook("__tag_atomic_store");
  FunctionCallee AtomicCmpxchg = accessHook("__tag_atomic_cmpxchg");
  FunctionCallee Memcpy = hook("__tag_memcpy", {Ptr, Ptr, I32, Ptr, I32});
  FunctionCallee Memset = accessHook("__tag_memset");
  FunctionCallee Memmove = hook("__tag_memmove", {Ptr, Ptr, I32, Ptr, I32});
  FunctionCallee BBEntry = hook("__tag_bb_entry", {I64, I32, Ptr, I32});
  FunctionCallee Branch = hook("__tag_branch", {I64, I32, Ptr, I32});

  Value *source(IRBuilder<> &Builder, const DebugLoc &Loc) {
    const StringRef Name = Loc->getFilename();
    auto &File = Files[Name];
    if (!File) File = Builder.CreateGlobalString(FunctionTag + Name.str());
    return File;
  }

  void memoryCall(CallBase &Call);

  void access(Instruction &I, Value *Ptr, Type *Ty, FunctionCallee Hook) {
    IRBuilder<> Builder(&I);
    const auto &Loc = I.getDebugLoc();
    auto Size = M.getDataLayout().getTypeStoreSize(Ty);
    Builder.CreateCall(Hook, {Ptr, Builder.getInt32(Size), source(Builder, Loc),
                              Builder.getInt32(Loc->getLine())});
  }

public:
  explicit Instrumentation(Module &M) : M(M), Ctx(M.getContext()) {}
  void run(Function &F);
};

// Use a stable enclosing-function key independent of the IR fingerprint.
// Inlined locations can share a filename and line across several callers.
static std::string describeFunction(const Function &F) {
  std::string text;
  raw_string_ostream stream(text);
  F.print(stream);
  const auto hash = SHA256::hash(arrayRefFromStringRef(stream.str()));
  const auto identity = F.getParent()->getModuleIdentifier() + '\0' + F.getName().str();
  const auto id = toHex(SHA256::hash(arrayRefFromStringRef(identity)), true).substr(0, 16);
  errs() << "HE-FUNCTION " << json::Value(json::Object{
    {"name", F.getName()}, {"ir", toHex(hash, true)}, {"id", id}
  }) << '\n';
  return "\1" + id + "\2";
}

// Instrument completed libc transfers as well as compiler intrinsics. An
// invoke may unwind, so place the hook on its normal edge only.
void Instrumentation::memoryCall(CallBase &Call) {
  auto *Callee = Call.getCalledFunction();
  if (!Callee || !Callee->isDeclaration() || Call.isMustTailCall()) return;
  const auto Name = Callee->getName();
  const bool Hint = Name.starts_with("llvm.prefetch");
  const bool Copy = Name.starts_with("llvm.memcpy") || Name == "memcpy" || Name == "__memcpy_chk";
  const bool Move = Name.starts_with("llvm.memmove") || Name == "memmove" || Name == "__memmove_chk";
  const bool Set = Name.starts_with("llvm.memset") || Name == "memset" || Name == "__memset_chk";
  if (!Hint && !Copy && !Move && !Set) return;
  DebugLoc Loc = Call.getDebugLoc();
  while (Loc && isSystemHeader(Loc->getFilename())) Loc = Loc->getInlinedAt();
  if (!Loc) return;
  if (!Callee->isIntrinsic() &&
      (Call.arg_size() != (Name.ends_with("_chk") ? 4u : 3u) ||
       Call.getType() != Ptr ||
       Call.getArgOperand(0)->getType() != Ptr ||
       (Set ? !Call.getArgOperand(1)->getType()->isIntegerTy() : Call.getArgOperand(1)->getType() != Ptr) ||
       !Call.getArgOperand(2)->getType()->isIntegerTy())) return;

  Instruction *Where = &Call;
  if (auto *Invoke = dyn_cast<InvokeInst>(&Call)) {
    auto *Normal = Invoke->getNormalDest();
    if (!Normal->getSinglePredecessor()) Normal = SplitEdge(Invoke->getParent(), Normal);
    Where = &*Normal->getFirstInsertionPt();
  } else if (!Callee->isIntrinsic()) {
    Where = Call.getNextNode();
  }
  IRBuilder<> Builder(Where);
  Builder.SetCurrentDebugLocation(Loc);
  auto *File = source(Builder, Loc);
  auto *Line = Builder.getInt32(Loc->getLine());
  auto *Dest = Call.getArgOperand(0);
  if (Hint) {
    auto *Level = Builder.CreateZExtOrTrunc(Call.getArgOperand(3), Builder.getInt8Ty());
    Builder.CreateCall(Prefetch, {Dest, Builder.getInt32(64), Level, File, Line});
    return;
  }
  auto *Length = Call.getArgOperand(2);
  // UINT32_MAX always exceeds the simulator's per-access line budget.
  // Saturate larger transfers so a 4 GiB copy cannot wrap to a zero event.
  if (Length->getType()->getIntegerBitWidth() > 32) {
    auto *Maximum = ConstantInt::get(Length->getType(), UINT32_MAX);
    Length = Builder.CreateSelect(Builder.CreateICmpUGT(Length, Maximum), Maximum, Length);
  }
  auto *Size = Builder.CreateZExtOrTrunc(Length, I32);
  if (Set) Builder.CreateCall(Memset, {Dest, Size, File, Line});
  else Builder.CreateCall(Copy ? Memcpy : Memmove, {Dest, Call.getArgOperand(1), Size, File, Line});
}

void Instrumentation::run(Function &F) {
  if (std::getenv("HARDWARE_EXPLORER_DESCRIBE_FUNCTIONS")) {
    Files.clear();
    FunctionTag = describeFunction(F);
    // Both module and manual function passes require a compatible runtime.
    if (!M.getFunction("__cache_explorer_functions_v2")) {
      auto Init = hook("__cache_explorer_functions_v2", {});
      appendToGlobalCtors(M, cast<Function>(Init.getCallee()), 101);
    }
  }
  SmallVector<CallBase *, 8> Calls;
  for (auto &BB : F) {
    // Count instructions in this basic block for I-cache simulation
    uint32_t instrCount = 0;
    const DebugLoc *firstDbgLoc = nullptr;

    for (auto &I : BB) {
      instrCount++;
      if (!firstDbgLoc && I.getDebugLoc()) {
        firstDbgLoc = &I.getDebugLoc();
      }
    }

    // Insert BB entry tracking at the start of each block (if it has debug info)
    // IMPORTANT: Skip landing pad blocks - landingpad must be first non-PHI instruction
    if (firstDbgLoc && instrCount > 0) {
      Instruction *firstInst = &*BB.begin();

      // Skip PHI nodes to find the first real instruction
      while (isa<PHINode>(firstInst))
        firstInst = firstInst->getNextNode();

      // Don't instrument exception handler blocks (C++ exception handling)
      if (isa<LandingPadInst>(firstInst))
        continue;

      IRBuilder<> Builder(firstInst);

      // Use a unique counter instead of BlockAddress (fixes ARM64 issues)
      Value *BBID = ConstantInt::get(Type::getInt64Ty(Ctx), GlobalBBCounter++);
      Value *InstrCount = ConstantInt::get(Type::getInt32Ty(Ctx), instrCount);
      Value *File = source(Builder, *firstDbgLoc);
      Value *Line = ConstantInt::get(Type::getInt32Ty(Ctx), (*firstDbgLoc)->getLine());

      Builder.CreateCall(BBEntry, {BBID, InstrCount, File, Line});
    }

    // Data cache tracking: instrument loads, stores, atomics, vectors, intrinsics
    for (auto &I : BB) {
      // Skip compiler-generated code without source location
      if (!I.getDebugLoc())
        continue;

      if (auto *Call = dyn_cast<CallBase>(&I); Call && !isa<CallBrInst>(Call)) {
        Calls.push_back(Call);
        continue;
      }

      // Also check per-instruction if it's from a system header
      // (handles inlined code from STL)
      if (const DebugLoc &DbgLoc = I.getDebugLoc()) {
        StringRef Filename = DbgLoc->getFilename();
        if (isSystemHeader(Filename))
          continue;
      }

      if (auto *Op = dyn_cast<AtomicRMWInst>(&I)) {
        access(I, Op->getPointerOperand(), Op->getValOperand()->getType(), AtomicRMW);
      } else if (auto *Op = dyn_cast<AtomicCmpXchgInst>(&I)) {
        access(I, Op->getPointerOperand(), Op->getCompareOperand()->getType(), AtomicCmpxchg);
      } else if (auto *Op = dyn_cast<LoadInst>(&I)) {
        Type *Ty = Op->getType();
        access(I, Op->getPointerOperand(), Ty,
               Op->isAtomic() ? AtomicLoad : Ty->isVectorTy() ? VectorLoad : Load);
      } else if (auto *Op = dyn_cast<StoreInst>(&I)) {
        Type *Ty = Op->getValueOperand()->getType();
        access(I, Op->getPointerOperand(), Ty,
               Op->isAtomic() ? AtomicStore : Ty->isVectorTy() ? VectorStore : Store);
      } else if (auto *BI = dyn_cast<BranchInst>(&I); BI && BI->isConditional()) {
        IRBuilder<> Builder(&I);
        auto *Taken = Builder.CreateZExt(BI->getCondition(), I32);
        Builder.CreateCall(Branch, {Builder.getInt64(GlobalBranchCounter++), Taken,
                                    source(Builder, I.getDebugLoc()),
                                    Builder.getInt32(I.getDebugLoc()->getLine())});
      }
    }
  }
  // Splitting invoke edges must not change the basic blocks being counted.
  for (auto *Call : Calls) memoryCall(*Call);
}

} // anonymous namespace

PreservedAnalyses CacheExplorerPass::run(Function &F, FunctionAnalysisManager &) {
  initConfig();
  if (!shouldInstrumentFunction(F)) return PreservedAnalyses::all();
  Instrumentation(*F.getParent()).run(F);
  return PreservedAnalyses::none();
}

PreservedAnalyses CacheExplorerModulePass::run(Module &M, ModuleAnalysisManager &) {
  initConfig();
  if (DebugFiltering)
    errs() << "[CacheExplorer] ModulePass running on " << M.getName() << "\n";

  std::optional<Instrumentation> Hooks;
  for (Function &F : M) {
    if (F.isDeclaration() || !shouldInstrumentFunction(F)) continue;
    if (DebugFiltering)
      errs() << "[CacheExplorer] Processing function: " << F.getName() << "\n";
    if (!Hooks) Hooks.emplace(M);
    Hooks->run(F);
  }
  return Hooks ? PreservedAnalyses::none() : PreservedAnalyses::all();
}

extern "C" LLVM_ATTRIBUTE_WEAK ::llvm::PassPluginLibraryInfo
llvmGetPassPluginInfo() {
  return {LLVM_PLUGIN_API_VERSION, "CacheExplorer", LLVM_VERSION_STRING,
          [](PassBuilder &PB) {
            initConfig();
            if (DebugFiltering)
              errs() << "[CacheExplorer] Plugin registering callbacks\n";

            // Use OptimizerLastEPCallback for all optimization levels
            // This is the most reliable way to run after IR is generated
            // LLVM 20+ added ThinOrFullLTOPhase parameter
#if LLVM_VERSION_MAJOR >= 20
            PB.registerOptimizerLastEPCallback([](ModulePassManager &MPM,
                                                  OptimizationLevel OL,
                                                  ThinOrFullLTOPhase) {
#else
            PB.registerOptimizerLastEPCallback([](ModulePassManager &MPM,
                                                  OptimizationLevel OL) {
#endif
              if (DebugFiltering)
                errs() << "[CacheExplorer] OptimizerLast callback, OL="
                       << (int)OL.getSpeedupLevel() << "\n";
              // Use module pass that manually iterates functions
              MPM.addPass(CacheExplorerModulePass());
            });

            // Allow manual invocation via -passes=cache-explorer-module
            PB.registerPipelineParsingCallback(
                [](StringRef Name, ModulePassManager &MPM,
                   ArrayRef<PassBuilder::PipelineElement>) {
                  if (Name == "cache-explorer-module") {
                    MPM.addPass(CacheExplorerModulePass());
                    return true;
                  }
                  return false;
                });

            // Allow manual invocation via -passes=cache-explorer (function level)
            PB.registerPipelineParsingCallback(
                [](StringRef Name, FunctionPassManager &FPM,
                   ArrayRef<PassBuilder::PipelineElement>) {
                  if (Name == "cache-explorer") {
                    FPM.addPass(CacheExplorerPass());
                    return true;
                  }
                  return false;
                });
          }};
}
