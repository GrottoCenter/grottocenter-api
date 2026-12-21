# Phase 0 | PDF and video thumbnails

Measured on 2026-12-21 from `5195bc36` for [#2129 and #1963](https://github.com/GrottoCenter/grottocenter-api/issues/2129#issuecomment-7923300497).
These measurements predate the implementation. See [the operating guide](media-thumbnails.md) for the selected dependencies and deployment steps.

## Recommendation

- Proceed with one pg-boss media queue and one job per process at a time. Start a short-lived child for each conversion, including Sharp encoding. Keep database and storage access in the parent. Allow only the temporary input and outputs to cross the boundary.
- Prefer [PDFium WASM](https://github.com/hyzyla/pdfium) 3.0.1 for a Node ZIP deployment **if the target has sufficient memory**. It installed through npm, rendered both real PDFs and needed no external PDF executable. The largest observed fresh job used 414 MiB. Keep Poppler as a lower-memory alternative when the deployment can supply native dependencies and fonts.
- Prefer a versioned, checksum-verified FFmpeg build. The same `ffmpeg-static@5.3.0` installation yielded 6.1.1 on Windows and 7.0.2 on Linux. A separate [Linux x64 FFmpeg 9.1 build](https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/tag/autobuild-2026-12-21-12-44) passed all 11 video checks after a ZIP round trip. Pin the source and verify the digest in CI. Make sure a reproducible copy remains available when the upstream build rotates.
- Keep the renderers independently disabled until on-host tests pass. No Azure rollout or package selection is implied by these measurements.

## What was measured

Windows x64 with Node 24.22.1 and Ubuntu 24.04 x64 with Node 24.14.0 in a WSL2 user namespace (4 logical CPUs, about 7.7 GiB RAM). Linux used an isolated Ubuntu root filesystem, a clean npm install of the API dependencies and then a temporary lockfile with the two candidate packages. The probe ZIP included the API code, GLB helper and dependencies. It was extracted before running the measurements. The temporary install resolved Sharp 0.35.6 and pg-boss 12.40.0. The kit exercised rendering locally with networking disabled on Linux.

The prototype reused `ThumbnailService.resize()` at quality 80. It selected widths 480, 1280 and 1920 including equality, with a native small fallback. The selection change exists only in the probe. Conversions were capped at 3072 px on the long edge and checked against 12 MP. PDFium converted RGBA to an opaque PNG. Poppler rendered only page 1 using `pdftoppm -f 1 -l 1 -singlefile -scale-to 3072 -png`. FFmpeg used a local file, explicit demuxer, two decoder threads and one output frame near 1 s with a retry at 0 s.

Times include fresh Node startup, local reads, rendering, encoding, validation and writing sample output. They exclude Azure transfer, pg-boss and database time. Linux RSS was sampled about every 15 ms across the process tree. Summing RSS can count shared pages more than once, especially during child startup. Short peaks can also be missed. These are sample observations under varying WSL load.

### Public Grottocenter files

The two PDF rows per document show the range of two fresh Linux runs. The WebP column gives the combined size of all generated variants in KiB.

| Document | Source | Engine | Wall time | Peak RSS | Intermediate dimensions | WebP |
| --- | ---: | --- | ---: | ---: | --- | ---: |
| [235648 survey](https://api.grottocenter.org/api/v1/documents/235648) | 1.41 MiB | PDFium | 3.02-3.29 s | 273-277 MiB | 3071 x 1859 | 340 |
| 235648 | 1.41 MiB | Poppler | 3.26-3.98 s | 114-118 MiB | 3072 x 1860 | 359 |
| [235639 issue, 23 pages](https://api.grottocenter.org/api/v1/documents/235639) | 97.35 MiB | PDFium | 2.34-3.48 s | 413-414 MiB | 2384 x 3071 | 631 |
| 235639 | 97.35 MiB | Poppler | 4.50-5.71 s | 141 MiB | 2385 x 3072 | 711 |
| [235649 MP4](https://api.grottocenter.org/api/v1/documents/235649) | 3.45 MiB | FFmpeg 7.0.2 | 0.50 s | 96 MiB | 478 x 850 | 10.5 |
| 235649 | 3.45 MiB | FFmpeg 9.1 | 0.66 s | 114 MiB | 478 x 850 | 10.5 |

Both small survey previews showed the full drawing. Fine labels require a larger view. The 478 px clip confirms that the current image width rule would produce no poster. Both FFmpeg builds returned the native 478 x 850 WebP with the proposed fallback.

### Coverage and repeated jobs

- 22 expected outcomes on each OS. Each PDF engine accepted a vector drawing, rotated raster scan, 12:1 drawing and multipage PDF. Each rejected the encrypted and corrupt files. The multipage first-page WebP matched the single-page control byte for byte. The rotated scan retained a white corner and the expected marker location.
- FFmpeg handled MP4, 90 and 180 degree rotations, 4K, 320 and 480 px widths, AVI and MPEG. Audio-only and corrupt MP4s failed as expected. The 0.2 s clip needed a seek to zero. Rotated frames matched the rotated control pixels on both platforms. The newer Linux build also passed the video matrix and real MP4. Its 4K case took 2.29 s and peaked at 214 MiB.
- Repeating a rotated scan 20 times in one Node process increased PDFium plus Sharp end-of-job RSS from 241 to 554 MiB. Poppler plus Sharp went from 102 to 347 MiB in the parent. The video parent went from 92 to 240 MiB. This does not establish a memory leak. With **20 independent PDFium jobs**, individual process-tree peaks stayed at **272-280 MiB** and each process exited.
- A local Node HTTP probe over a Unix socket measured a simple thumbnail variant lookup. Its p95 was 1.06 ms idle, 1.64 ms during the real survey conversion plus synthetic textured GLB and image processing, and 1.12 ms with 4K video plus GLB and image processing. The combined run peaked at 581 MiB. This is a scheduling smoke test only. Full Sails routes, live uploads, queue latency and production headroom remain unmeasured.

### Packaging and isolation

| Candidate | Observed packaging | Distribution notes |
| --- | --- | --- |
| PDFium | 14 MiB installed, 5.7 MiB ZIP | MIT wrapper, preserve bundled third-party notices and check the WASM components |
| Poppler | Linux 24.02.0 via Ubuntu packages, Windows 23.13.0 via MiKTeX | System installation required in this test. Ubuntu package includes GPL terms |
| ffmpeg-static | Linux 77 MiB binary, 29 MiB ZIP | GPLv3 license file shipped with Linux build. Binary fetched during installation |
| FFmpeg 9.1 | Linux 140 MiB binary, 59 MiB ZIP | Tested build identifies as LGPL v3 or later. Check [FFmpeg distribution requirements](https://ffmpeg.org/legal.html) for the exact build |

Verified the archive `ffmpeg-n9.1-55-g7b14643730-linux64-lgpl-9.1.tar.xz` against GitHub SHA-256 `caf70d7316a58f1e471ab2b826f00a7fdec1fdc6eacf3f65b4e8072cd40bef99`. The extracted binary kept its executable bit through zip/unzip. The Linux smoke test ran with no network interfaces connected. Real-file probes dropped effective capabilities and set no-new-privileges. A forced 50 ms external timeout stopped each CLI or Node probe. No scratch directories remained from completed conversions. Test files and raw outputs are excluded from Git.

## Checks required before production

1. Run the deployed ZIP under the target Azure identity and runtime. Verify executable permissions, shared libraries, fonts, scratch space, cold startup, native-size WebP URLs and original downloads. [Azure ZIP deployment](https://learn.microsoft.com/en-us/azure/app-service/deploy-zip) assumes a ready-to-run artifact by default.
2. Enforce CPU, RSS, file and output budgets, kill the entire process tree on cancellation, and verify isolation from application secrets, other files and outbound connections. A subprocess alone is insufficient. Use a separate constrained host if these controls cannot be enforced. See [OWASP rendering guidance](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Document_and_Media_Rendering_Cheat_Sheet.html).
3. Measure the live API baseline, response latency and total peak under simultaneous uploads, GLB and media processing. Include failure and cancellation paths. Set limits from the actual instance budget. The existing 100 MiB upload cap alone cannot protect the host.
4. Verify the pinned build and redistribution materials in the release pipeline. No deployment, access policy change, queue operation or backfill was performed during this study.
