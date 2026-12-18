# Shared platform and upstream Clang selection for local and release plugins.
detect_platform() {
  local os arch
  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) echo "Unsupported operating system: $(uname -s)" >&2; return 1 ;;
  esac
  case "$(uname -m)" in
    x86_64|amd64) arch=x64 ;;
    arm64|aarch64) arch=arm64 ;;
    *) echo "Unsupported architecture: $(uname -m)" >&2; return 1 ;;
  esac
  echo "$os-$arch"
}

# Probe once per toolchain and use the same LLVM major for plugin selection.
# All callers run this in the launcher shell, so both drivers survive dispatch.
select_clang() {
  local cc version name bin cxx
  cc="$(command -v "$1" 2>/dev/null)" || return 1
  version=$("$cc" --version 2>/dev/null) || return 1
  version=${version%%$'\n'*}
  [[ "$version" != *Apple* && "$version" =~ clang[[:space:]]version[[:space:]]([0-9]+)\. ]] || return 1
  LLVM_MAJOR="${BASH_REMATCH[1]}"
  export CACHE_EXPLORER_CC="$cc"

  if [[ -z "$COMPILER_PATH" && -n "$CACHE_EXPLORER_CXX" ]] && command -v "$CACHE_EXPLORER_CXX" >/dev/null; then
    return 0
  fi
  name=${cc##*/}
  bin=${cc%/*}
  cxx="$bin/clang++"
  if [[ "$name" == clang-* && -x "$cxx-${name#clang-}" ]]; then cxx="$cxx-${name#clang-}"; fi
  export CACHE_EXPLORER_CXX="$cxx"
}

select_toolchain() {
  local candidate formula prefix
  if [[ -n "$COMPILER_PATH" ]]; then
    select_clang "$COMPILER_PATH/clang" && return 0
    echo "Expected upstream Clang in $COMPILER_PATH" >&2
    return 1
  fi
  for candidate in "$CACHE_EXPLORER_CC" clang clang-{21..17}; do
    [[ -n "$candidate" ]] && select_clang "$candidate" && return 0
  done
  if command -v llvm-config >/dev/null; then
    select_clang "$(llvm-config --bindir 2>/dev/null)/clang" && return 0
  fi
  if command -v brew >/dev/null; then
    for formula in llvm llvm@{21..17}; do
      prefix=$(brew --prefix "$formula" 2>/dev/null) || continue
      select_clang "$prefix/bin/clang" && return 0
    done
  fi
  echo "Upstream LLVM Clang required. Install LLVM and pass --compiler /path/to/llvm/bin." >&2
  return 1
}
