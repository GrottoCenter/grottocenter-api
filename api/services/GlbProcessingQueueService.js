const { randomUUID } = require('crypto');
const glbRenderer = require('../utils/glbRenderer');
const glbPreview = require('../utils/glbPreview');
const { GlbRenderError } = require('../utils/glbValidation');
const { checkGlbWorker } = require('../utils/runGlbWorker');

// Keep the existing queue and {fileId} payload across deployments.
const QUEUE_NAME = 'glb-thumbnail';
const QUEUE_OPTIONS = {
  retryLimit: 2,
  retryDelay: 60,
  expireInSeconds: 15 * 60,
};
const VERSION = 'v1';
const prefix = (id) => `model-previews/${VERSION}/${id}-`;
const ready = (file) =>
  file.modelPreviewPath &&
  (file.modelPreviewPath === file.path ||
    file.modelPreviewPath.startsWith(prefix(file.id)));

async function generateThumbnails(file, glb) {
  let png;
  try {
    png = await glbRenderer.renderGlbInWorker(glb, {
      onTextureSkipped: () =>
        sails.log.warn(
          `GLB ${file.id} poster used base colors for textures outside image limits or that could not be decoded`
        ),
    });
  } catch (error) {
    if (!(error instanceof GlbRenderError)) throw error;
    sails.log.error(`GLB ${file.id} cannot render poster:`, error.message);
    return;
  }
  const thumbnails = await FileService.document.storeThumbnails(png, file.path);
  if (thumbnails.hadError)
    throw new Error(`Thumbnail upload failed for file ${file.id}`);
  await TFile.updateOne({ id: file.id, path: file.path }).set({
    thumbnailSmall: thumbnails.small,
    thumbnailMedium: thumbnails.medium,
    thumbnailLarge: thumbnails.large,
  });
}

async function generatePreview(file, glb) {
  const storage = FileService.document;
  let result;
  try {
    result = await glbPreview.generatePreviewInWorker(glb);
  } catch (error) {
    if (!(error instanceof GlbRenderError)) throw error;
    sails.log.warn(`GLB ${file.id} preview skipped:`, error.message);
    return;
  }
  // Each attempt owns its upload. A concurrent loser can safely delete its
  // own blob without deleting the winning job's preview.
  const path = result ? `${prefix(file.id)}${randomUUID()}.glb` : file.path;
  if (result) await storage.storeModelPreview(result, path);
  let updated;
  try {
    updated = await TFile.updateOne({
      id: file.id,
      path: file.path,
      modelPreviewPath: file.modelPreviewPath,
    }).set({ modelPreviewPath: path });
  } catch (error) {
    // An interrupted query can still have committed. Verify before cleanup.
    const current = await TFile.findOne(file.id);
    if (current?.modelPreviewPath !== path)
      await storage.deleteModelPreview(path, file.path);
    throw error;
  }
  if (!updated) {
    await storage.deleteModelPreview(path, file.path);
    return;
  }
  await storage.deleteModelPreview(file.modelPreviewPath, file.path);
  sails.log.info(
    `GLB ${file.id} preview ready (${result ? result.length : glb.length} bytes)`
  );
}

module.exports = {
  QUEUE_NAME,
  QUEUE_OPTIONS,

  async start() {
    const boss = sails.enrichmentBoss;
    if (!boss) {
      sails.log.warn(
        'GlbProcessingQueueService: pg-boss not available, skipping'
      );
      return;
    }
    await boss.createQueue(QUEUE_NAME, QUEUE_OPTIONS);
    await checkGlbWorker();
    await boss.work(QUEUE_NAME, module.exports.processJob);
  },

  async enqueue(
    fileId,
    { boss = sails.enrichmentBoss, backfill = false, replacePath } = {}
  ) {
    if (!boss) {
      sails.log.warn(
        'GlbProcessingQueueService: queue unavailable, skipping enqueue'
      );
      return false;
    }
    // Upsert rewrites both priority and payload. Keep backfills from demoting
    // pending uploads or overwriting the path targeted by a forced replacement.
    // Two instances can process the same file concurrently and duplicate work,
    // but the conditional update publishes only one preview.
    let singletonKey = `file-${fileId}`;
    if (replacePath) singletonKey += '-replace';
    else if (backfill) singletonKey += '-backfill';
    const { inserted } = await boss.upsert(
      QUEUE_NAME,
      replacePath ? { fileId, replacePath } : { fileId },
      { singletonKey, priority: backfill ? -1 : 0 }
    );
    return Boolean(inserted);
  },

  async processJob(jobs) {
    for (const { id, data } of jobs) {
      if (!data?.fileId) {
        sails.log.warn(`GLB job ${id} has no file id, skipping`);
      } else {
        // eslint-disable-next-line no-await-in-loop
        await module.exports.processFile(data.fileId, data.replacePath);
      }
    }
  },

  async processFile(fileId, replacePath) {
    const file = await TFile.findOne(fileId).populate('fileFormat');
    if (!file?.path || file.fileFormat?.mimeType !== 'model/gltf-binary')
      return;
    const poster =
      FileService.isCredentials &&
      (!file.thumbnailSmall || !file.thumbnailMedium || !file.thumbnailLarge);
    const preview =
      !ready(file) || (replacePath && replacePath === file.modelPreviewPath);
    if (!poster && !preview) return;
    const glb = await FileService.document.download(
      file.path,
      glbPreview.MAX_SOURCE_BYTES
    );
    if (!glb) {
      sails.log.warn(`GLB ${fileId} exceeds the download limit`);
      return;
    }

    // One download and at most one expensive worker at a time per API instance.
    // Persist each success before starting the next step. Storage failures
    // trigger a bounded retry only after both operations had a chance to run.
    let posterError;
    if (poster) {
      try {
        await generateThumbnails(file, glb);
      } catch (error) {
        posterError = error;
      }
    }
    if (preview) await generatePreview(file, glb);
    if (posterError) throw posterError;
  },

  async backfill({ boss, ids, dryRun = false, force = false }) {
    const format = await TFileFormat.findOne({ extension: 'glb' });
    if (!format) throw new Error('Missing GLB file format');
    const stats = { eligible: 0, skipped: 0, enqueued: 0 };
    let cursor = 0;
    // Keyset pagination stays stable while running workers publish results.
    for (;;) {
      // eslint-disable-next-line no-await-in-loop
      const files = await TFile.find({
        fileFormat: format.id,
        isValidated: true,
        path: { '!=': null },
        and: [{ id: { '>': cursor } }, ...(ids ? [{ id: ids }] : [])],
      })
        .select(['id', 'path', 'document', 'modelPreviewPath'])
        .sort('id ASC')
        .limit(100);
      if (!files.length) return stats;
      // Waterline cannot project a singular populate. Fetch the visible
      // document ids for the page without loading metadata or pending edits.
      // eslint-disable-next-line no-await-in-loop
      const documents = await TDocument.find({
        id: files.map((f) => f.document),
        isDeleted: false,
      }).select(['id']);
      const active = new Set(documents.map((d) => d.id));
      for (const file of files) {
        cursor = file.id;
        if (!active.has(file.document) || (!force && ready(file))) {
          stats.skipped += 1;
        } else {
          stats.eligible += 1;
          if (!dryRun) {
            // eslint-disable-next-line no-await-in-loop
            const added = await module.exports.enqueue(file.id, {
              boss,
              backfill: true,
              replacePath: force ? file.modelPreviewPath : undefined,
            });
            if (added) stats.enqueued += 1;
          }
        }
      }
    }
  },
};
