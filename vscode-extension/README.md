# Hardware Explorer Preview for VS Code

Profile a trusted C, C++ or Rust file and inspect simulated L1 misses beside the source. This extension uses the [Hardware Explorer server](https://github.com/AveryClapp/Cache-Explorer/blob/main/docs/QUICK_START.md). Install the server on the same machine as the extension host.

## First run

1. From the repository root, run `HARDWARE_EXPLORER_EPHEMERAL=1 ./scripts/dev.sh`. Check the WebSocket address in the server output. The extension defaults to `ws://localhost:3001/ws`.
2. In VS Code, run **Extensions: Install from VSIX…** and choose the local package.
3. Open a trusted single-file program. Run **Hardware Explorer: Profile Current File** from the command palette.
4. Run **Hardware Explorer: Show Results**. Select a hot line to return to the editor. Hover over an annotation for details. The light bulb opens available suggestions for review, leaving the code untouched.

The server compiles the current editor contents at `-O2` and runs the resulting program. Unsaved edits are included. Project headers and build flags are outside this single-file workflow. The Rust toolchain is required for Rust inputs. A partial trace warning means the displayed counts cover only part of the run.

## Settings and source handling

- `cacheExplorer.hardwarePreset` selects the simulated CPU.
- `cacheExplorer.showInlineAnnotations` controls editor hints. Editing or closing the analyzed document clears its report.
- `cacheExplorer.autoProfile` defaults to off. Only User settings can enable it. A workspace or folder can turn it off. Enabling it sends and executes supported files on save in trusted workspaces, using loopback servers only.
- `cacheExplorer.serverUrl` selects the WebSocket endpoint. Manual profiling asks for confirmation before sending source to a remote host. Use only servers you trust and control. In an SSH or container workspace, localhost refers to the extension host.

## Build from source

From `vscode-extension`, run `npm ci`, `npm run compile`, `npm test` and `npm run lint`. With the VS Code packaging tool installed, `vsce package` produces the local VSIX.
