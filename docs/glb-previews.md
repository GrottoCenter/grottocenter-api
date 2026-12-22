# Interactive GLB previews

The document API returns `files[].modelPreviewUrl` for interactive viewing.
Keep `completePath` for downloading the original and `thumbnails` for the
static poster. An original that passes validation can serve as its own preview.
A null URL covers pending, unprocessed, unsupported and failed models. Do not
automatically open a large original when the preview is missing or fails.

## Deployment

1. Apply `sql/9_56_2026_12_18_glb_model_preview.sql` manually before merging
   the API into `develop`. It adds a nullable column to `t_file`.
2. Wait for the deployment to finish so that only the new workers consume
   the existing `glb-thumbnail` queue. Existing jobs containing only `fileId`
   remain valid.
3. From the API environment, inspect eligible files and enqueue the two
   reported scans first. The script accepts file IDs, not document IDs.

```sh
node scripts/backfill-glb-previews.js --dry-run
node scripts/backfill-glb-previews.js --ids 14680,14831
```

4. Check documents 234805 and 234902. Fetch the preview from the browser,
   verify its textures and camera controls, then check the original download
   and static thumbnail. Document 234901 (file 14801) is a textured control.
5. Enqueue the remaining models before enabling automatic preview selection
   in the frontend.

```sh
node scripts/backfill-glb-previews.js
```

The script pages through validated GLB files on active documents and submits
low-priority jobs. Pending uploads keep their original priority. The script
does not start a worker. It reports eligible files, skipped files and newly
queued jobs. Check the API logs to confirm processing.

After a queue outage, run `--dry-run` to check the eligible count and use
`--ids` to target the affected files. A full rerun retries every eligible
file without a preview, including previously rejected models. Each retry
can download up to 100 MiB and start a worker even if the same unsupported
extension or invalid scene will fail again. Check the API logs for file IDs
and rejection reasons before repeating a large batch.

Use `--force --ids 14680,14831` to replace current previews. The previous
URL stays available until the new upload is published. Only generated blobs
under `model-previews/` are eligible for cleanup. A cleanup failure is logged
and may leave an unreferenced blob. Bump the queue service's version when
changing the output policy. Use `--force` to revalidate reused originals.

## Processing limits

V1 handles self-contained GLB 2.0 files with dense accessors, non-overlapping
buffer views and embedded JPEG or PNG images. It skips extensions and external
resources. The 100 MiB download limit applies to both the poster and the
interactive preview. For legacy files above this limit, the worker skips
both steps. Existing posters and original downloads remain available.

The manifest limit is 4 MiB and the declared accessor budget is 64 MiB.
The longest input edge is 8192 pixels.
The worker reduces images to fit a 1024-pixel edge and a combined 128 MiB
RGBA8 texture budget with mipmaps. Those estimates exclude browser decoding,
framebuffers and other application resources. They do not predict whether
a particular device will render the model.

The poster renderer accepts an estimated 224 MiB of model data, including the
source, embedded image copies, decoded accessors and rasterizer geometry. The
budget is checked before decoding and against the decoded geometry. It leaves
room for frame buffers, native decoding and the runtime under the 512 MiB RSS
watchdog. The poster shares a 32 MiB decoded texture budget across materials.
Non-progressive JPEGs use shrink-on-load and can have up to 8192 × 8192 input
pixels. Other formats, including progressive JPEGs, are limited to 4096 × 4096
input pixels. When the renderer skips a texture, it uses the material's base
color factor and logs a warning for the poster.

The queue runs the poster and interactive preview sequentially in separate
short-lived Node processes and persists each independently. The supervisor
passes a minimal environment and uses a private temporary directory. Each
operation has a two-minute deadline. On Linux, `/usr/bin/prlimit` caps CPU
time and output file size, and the supervisor samples each child's resident
memory against a 512 MiB limit. Deploy Linux workers with `prlimit` from
util-linux and verify memory headroom on representative models. A startup
probe checks the launcher before the queue consumes jobs. Launch, unexpected
process exit and storage failures have two retries. Invalid models and
transformations that exceed their own memory or time budgets are logged and
skipped. Local storage supports interactive previews without Azure credentials.
Static poster generation still requires Azure.

Uploads outside a transaction enqueue automatically. A caller creating a GLB
inside a transaction must request the created row and call
`GlbProcessingQueueService.enqueue(file.id)` after a successful commit.
Do not enqueue rolled-back rows.
