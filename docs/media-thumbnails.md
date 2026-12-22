# PDF and video thumbnails

Covers [PDF page 1](https://github.com/GrottoCenter/grottocenter-api/issues/2129) and [video posters](https://github.com/GrottoCenter/grottocenter-api/issues/1963). See the [phase 0 measurements](media-thumbnails-phase-0.md) for sizing and the [frontend issue](https://github.com/GrottoCenter/grottocenter-front/issues/1720) for display and fallback behavior.

## API behavior

The upload stores the original first. For Azure-backed documents, the API can enqueue a job as soon as the file row commits, including attachments awaiting moderation. A caller that passes a transaction to `FileService.document.create` must enqueue eligible file IDs after that transaction commits. The current transactional import only writes CSV and JSON. Local storage and links have no media jobs.

Read the document again to see the result. The API keeps the original `completePath`, the existing file visibility rules and the nullable `thumbnails` object. A pending edit reads current thumbnail paths for the same document, file ID and source path. No approval or metadata change is needed. Anyone with a blob URL may be able to read it directly, as with the original. A random path is no access control.

- PDFium renders physical page 1 on white, respecting rotation and ignoring `pdfPageOffset`.
- FFmpeg extracts a display-oriented frame near 1 s from MP4, AVI or MPEG program streams. It retries at 0 s if the seek yielded no frame. A poster says nothing about browser playback. Unsupported codecs, encrypted documents, invalid media and audio-only clips can have no poster.
- Sharp writes WebP at quality 80 for widths 480, 1280 and 1920 px, including exact matches. Below 480 px the small variant keeps the native width. Missing variants are null. The existing image and GLB size rules stay unchanged.

## Build and verification

Use Node 24 and `npm ci`. PDFium WASM is pinned through npm. Linux CI and deployment use [the build script](../scripts/build-thumbnail-ffmpeg.sh) to compile a statically linked decoder without network support and install `bin/ffmpeg` and its license. The cache key includes the Ubuntu release, architecture and build script. The action checks for a dynamic loader or shared libraries even on cache hits.

On a cache miss the script downloads the source from ffmpeg.org and falls back to the [MacPorts mirror](https://distfiles.macports.org/ffmpeg/) if the download or SHA-256 check fails. Both sources must match the same pinned digest. When upgrading, check availability on both sites and update the version and checksum together. MacPorts is a third party and can remove old versions. Keep the matching source, build script, license and PDFium third-party notices available with any redistribution. Review [FFmpeg's license checklist](https://ffmpeg.org/legal.html) when changing the build.

Linux hosts need `/usr/bin/prlimit` from util-linux at runtime. It caps each renderer at 30 CPU seconds and 48 MiB per output file and disables core dumps. Missing limits prevent rendering. With a compiler, make, curl, xz, nasm and zlib development headers, run from the repository root.

```sh
bash scripts/build-thumbnail-ffmpeg.sh
bin/ffmpeg -hide_banner -protocols
node node_modules/mocha/bin/mocha.js --forbid-pending test/integration/2_utils/mediaThumbnail.test.js
```

For local testing, `FFMPEG_PATH` can point to an absolute executable path with the fd protocol and the required scale filter options. Windows developers can point it to ffmpeg.exe. Without a binary the video tests skip, so use `--forbid-pending` for artifact checks. The deployment workflow tests the extracted ZIP before upload.

## Limits and failure handling

The shared pg-boss instance runs one `media-thumbnail` job per API process at a time. Multiple instances multiply the possible peak. The GLB worker and synchronous image uploads can run concurrently.

| Resource | Limit |
| --- | --- |
| Source | 100 MiB, checked before and during download, conditional on the original ETag |
| Time | 60 s download, 30 s combined rendering and encoding, 180 s job signal, 15 min pg-boss expiry |
| Raster | 3072 px long edge for PDF, 3072 px video bounds, 12 MP intermediate, 16 MP video decode, 48 MiB extracted frame |
| Children | Two video decoder threads, single filter and encoder threads, Sharp concurrency 1, 128 MiB V8 old space, 512 MiB Linux RSS watchdog per child |

The parent owns Azure and database access. It launches short-lived processes directly, passes a minimal environment, uses a private temporary directory and waits for child exit before removing it. FFmpeg reads a seekable descriptor. The encoder uses Node permissions with native addons, reads dependencies and job files, and writes under the job directory.

The RSS check samples every 100 ms and can miss peaks. V8 limits exclude native allocations. Neither a child process nor Node permissions provide a complete security boundary for untrusted input. Before enabling jobs, verify host-enforced CPU, memory, temporary storage and process limits, filesystem isolation, secret isolation and egress restrictions for the renderers. If the web host cannot enforce them, keep the switches off and move rendering to a constrained worker host first.

On the Linux test host used in [phase 0](media-thumbnails-phase-0.md), two runs from extracted ZIPs rendered [the 97 MiB PDF](https://api.grottocenter.org/api/v1/documents/235639) in 3.7 s and 24.3 s during integration testing. Both produced all three variants. These times exclude queueing and storage. Measure the margin against the 30 s deadline under load before enabling PDFs or increasing concurrency.

Queue outages leave uploads usable. Before registering the worker, the API runs a version check for each enabled renderer through the same process limits. If a check fails, startup logs an error and the media worker stays offline. Fix the host and restart the API before resuming the queue.

Storage, database, process launch and timeout failures propagate to pg-boss for two retries with a 60 s delay. Invalid sizes and unreadable media are skipped without retries. Renderer errors include up to 2 KiB of child stderr. A full backfill can retry skipped inputs.

Each attempt uploads to unique keys under `thumbnails/<size>/media/v1/`. The worker locks the active parent briefly and conditionally updates all three paths together. Competing attempts verify the original file, document, format, path and previous variants. Losers remove their uploads. A failed commit acknowledgment triggers a read before cleanup. If the database stays unavailable or the process crashes, unreferenced blobs may remain. Verify references and rule out in-flight work before any manual cleanup.

Soft deletion preserves published derivatives and blocks new publication. Only moderators and administrators can preview a deleted document's pending edits. A restored document can be backfilled. Permanent deletion includes pending files and removes their derivatives on a best-effort basis. A permanent merge returns HTTP 409 before changing either document if the source's current pending edit references an unvalidated attachment. Otherwise it moves validated files to the target and removes leftover unvalidated files and their derivatives.

## Rollout and backfill

No additional SQL migration is required beyond the [GLB branch prerequisites](glb-previews.md). Both switches default to disabled. Configure the same values on every instance consuming the queue and on the CLI host.

1. With both switches off, test the deployed artifact under the target Azure identity. Check executable bits, linked libraries, fonts, scratch space, cold starts, cancellation and the isolation requirements above. Measure API latency and total peak RSS during concurrent uploads, GLB and media processing.
2. Enable `VIDEO_THUMBNAILS_ENABLED=true` first and restart the application through the deployment process. Confirm the worker has registered. Test a few file IDs, including a short clip. Check original downloads, HTTP status, WebP content type and dimensions of public variants, and moderation visibility.
3. Enable `PDF_THUMBNAILS_ENABLED=true` independently after verifying memory headroom. Repeat on a survey and a large scanned document. A PDF that consistently hits the 30 s render deadline can occupy the worker for up to 90 s across the initial attempt and two retries, plus time spent downloading and waiting between attempts. Monitor queue depth, retries, skipped renders, cleanup warnings, disk, RSS and latency before increasing batch sizes.
4. To pause a renderer, disable its switch on every instance and restart. Existing URLs remain valid. Disabled jobs can be skipped while the other renderer runs. Backfill after re-enabling to cover skips, missed enqueues and restorations.

The CLI loads Sails without workers. Use the same Azure datastore settings as the API or set `DATABASE_URL` (local Postgres can use `?sslmode=disable`). Dry runs only read the database. Enqueueing requires Azure storage credentials, the selected switches and an initialized queue.

```sh
node scripts/backfill-media-thumbnails.js --dry-run --type video --limit 25
node scripts/backfill-media-thumbnails.js --type video --ids 42,83
node scripts/backfill-media-thumbnails.js --type pdf --after-id 100 --limit 25
node scripts/backfill-media-thumbnails.js --type pdf --ids 105 --force
```

Use **file IDs**. Omit `--type` for both formats. The scan pages by ascending ID, counts eligible files toward `--limit` and reports `scanned`, `eligible`, `skipped`, `enqueued` and `lastId`. Resume with `--after-id` set to the last scanned ID. Enqueued counts new low-priority jobs, excluding coalesced requests. The CLI does not wait for completion. Any existing variant normally skips the file. Only use `--force` with explicit `--ids` to replace a known set. Existing paths remain live until the replacement commits.
