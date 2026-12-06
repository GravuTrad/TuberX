# Startup and engine lifecycle (issue #5 / ISC-98)

## Design

The main process shows the window shell before synchronous database initialization. It loads the renderer only after the IPC handlers are registered. `renderer shell mounted` is reported as soon as Vue mounts, independently of animation frames. A separate frame opportunity opens the background gate; if a mounted window is minimized or frames are throttled, the main process opens the gate after ten seconds. A renderer that never mounts does not release automatic work. `ready-to-show` and `renderer loaded` remain separate diagnostic events. User-initiated diagnostics do not wait on this gate.

`tools:status` reads metadata without starting programs. A version from a build manifest is advisory until its executable digest matches; even matching bytes do not prove runtime health. A previous successful probe and a successful execution in this session are distinguished in Settings. Explicit **Verify tools** performs real probes. Probes are serialized and shared per file identity, not per aggregate request. An automatic update uses a confirmed version from the registry or a real probe if necessary. Cache persistence is best effort. A failure during a media download is not automatically a failure of the executable itself. Successful directly observed process executions can establish evidence of runtime health.

The file fingerprint is a cheap change detector (path, size, timestamps, inode and, for yt-dlp, the `_internal` directory stamp). It is not a recursive integrity check of all runtime dependencies; a modification to a nested dependency may require an explicit diagnostic to discover. Do not treat either a fingerprint or the local manifest as a security boundary.

Restored metadata operations, the initial app/engine update checks and subscription checks use a background-only gate and priority queue. New background tasks yield while the download/metadata queue is active, including at the execution microtask boundary. Repeated automatic app/subscription checks are coalesced. On shutdown, queued background work is discarded and active queue controllers are aborted without starting more downloads. Unfinished rows and partial files are retained for restart rather than being explicitly cancelled during shutdown. Interactive operations are not queued behind background work. Engine network requests and archive extraction have bounded timeouts. Closing the scheduler also aborts its signal for engine and subscription operations. Already-running background tasks are not preempted by interactive work; there is no hard real-time priority guarantee. The portable launcher extraction takes place before Electron and must be measured externally.

## Build manifest

`afterPack` generates `resources/bin/tool-manifest.json` from the exact binaries copied into the package (macOS: `Contents/Resources/bin`). On a native build host it runs each binary's version command during packaging, not at application startup. The manifest contains the relative path, byte size, version and SHA-256 digest of each successfully observed executable.

For a cross-build, prepare a sidecar on a compatible native machine with the *same* binary directory, for example on Windows x64:

```sh
node scripts/tool-manifest.cjs resources/bin/win32 win32
```

Copy the sidecar with the exact binaries to the packaging host. The hook keeps entries only when the copied executable's size and digest match. Without the sidecar (or with mismatched bytes), it omits the entry instead of guessing. Signing after the hook may also change executable bytes; a runtime digest mismatch falls back to a real version probe after readiness when the updater needs it. Native Windows and macOS package builds, cross-builds, and signed artifacts must be tested before release. This change does not add a release CI or alter signing.

## Engine activation and rollback

The downloaded archive is still checked using the existing release checksum verification. The extracted candidate is moved into a new immutable generation under `userData/bin/yt-dlp-versions/<uuid>` and validated **at that final path** before committing a small active-generation pointer. The pointer is flushed before replacement; a failed validation or pointer replacement does not delete the previous active engine. A successful validation directly supplies the registry with the version and matching fingerprint. New operations resolve the committed generation; operations that already captured an older absolute path can keep using it. Resolution falls back to the recorded previous generation if the active executable is absent, then the existing user/bundled paths. This is not a promise of recovery from every disk/power failure or later corruption.

Old generation directories are deliberately retained to avoid deleting an executable or its Python runtime while an operation may still use it. This draft does not introduce automatic garbage collection: disk usage can grow with updates. Before release, decide and test a safe retention policy. For manual maintenance, close TuberX and ensure no yt-dlp process is running, then preserve the `active` and `previous` IDs in `userData/bin/yt-dlp.active.json` and remove only retired generation directories. Do not remove the whole bin directory or edit the pointer casually.

## Validation checklist before merge

1. Apply on the actual 0.3.15 commit, install locked dependencies, run `bun run typecheck`, `bun test` and `bun scripts/i18n-check.ts`.
2. Package and launch Windows installer and portable variants, and the signed macOS variant. Validate the generated manifest against the packaged executable outputs. Test native builds, cross-builds with a valid sidecar, no sidecar and a stale sidecar.
3. Use a fresh profile, a valid cache, deleted/corrupt/read-only cache, missing tools and updated/replaced tools. Confirm that startup itself does not spawn a full set of version probes; an unknown yt-dlp version may still require a deferred updater probe.
4. Exercise simultaneous Settings verification and engine update, queue restoration with multiple unfinished rows, manual retry/cancel/removal during restoration, deep links before/after renderer readiness, renderer reload, close before readiness, and automatic subscription/app updates.
5. Simulate an interrupted or failed engine validation, locked pointer and missing active generation. Keep a download running across engine replacement and verify it retains its previous engine path. Test Windows file-lock and rename behavior on NTFS; validate disk retention strategy.
6. Compare v0.3.14, v0.3.15 and this draft under the same Defender configuration, storage, settings and queue. Separate double-click-to-process-start (especially portable extraction), Electron ready, window show, renderer shell ready, first interactive action, spawn return time, and event-loop stalls. Use repeated cold and warm starts; report median and p95, not a single run. ISC-98's two-second target is not established by static analysis.
7. Run the existing release gate and download/transcode regression tests. Introduce a utility process or asynchronous logging only if measurements still show relevant blocking. Database initialization remains synchronous (now timed and after shell creation); the shell may not be fully responsive until that work finishes.
