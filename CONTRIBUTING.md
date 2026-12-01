# Contributing to Muxbird

Thanks for helping! Bug reports, ideas and pull requests are all welcome.

## Build from source

You need Windows 10 or 11, Rust stable (MSVC toolchain), Visual Studio 2022 Build Tools with
"Desktop development with C++", Node.js 20+ and the WebView2 runtime (part of Windows 11).

```powershell
npm install
npm run tauri dev      # run it in development
npm run tauri build -- --config "{\"bundle\":{\"createUpdaterArtifacts\":false}}"   # the installer, without the update signing key (CI signs releases: docs/signing.md)
```

## Tests

```powershell
cd src-tauri; cargo test; cd ..
npx tsc --noEmit
Get-ChildItem src\*.test.ts | ForEach-Object { node $_.FullName }
```

All of them must pass before a pull request is merged.

## Pull requests

- One change per pull request, with a short description of what and why.
- Keep the code plain TypeScript and Rust; no UI framework.
- Add a small test or self-check for new logic.
- Every new Tauri command goes into `src-tauri/build.rs` (COMMANDS) and is granted only to the `main` webview
  in `src-tauri/capabilities/default.json`, so web pages in the built-in browser can never call it.
- Never change another program's settings without the user's click and a backup.
- Don't copy code, text or art from other projects (including cmux and wmux); ideas are fine.

## Code of conduct

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).
