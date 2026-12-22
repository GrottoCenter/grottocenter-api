const path = require('node:path');
const { randomUUID } = require('node:crypto');
const media = require('../utils/media/render');

const QUEUE_NAME = 'media-thumbnail';
const QUEUE_OPTIONS = {
  retryLimit: 2,
  retryDelay: 60,
  expireInSeconds: 15 * 60,
};
const columns = ['thumbnailSmall', 'thumbnailMedium', 'thumbnailLarge'];
const currentPaths = (file) => columns.map((name) => file[name] ?? null);
const active = { isDeleted: false, redirectTo: null };
// Only blob keys belong in the download path, including during legacy imports.
const isStored = (key) =>
  key?.trim() && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(key.trim());

// Hold a short shared lock on the document so a concurrent soft delete
// cannot commit between checking visibility and publishing the file row.
// The file predicates also serialize competing attempts and hard deletes.
async function publish(file, paths, signal) {
  return sails.getDatastore().transaction(async (db) => {
    signal.throwIfAborted();
    const { rows } = await CommonService.query(
      'SELECT id FROM t_document WHERE id = $1 AND is_deleted = false AND redirect_to IS NULL FOR SHARE',
      [file.document],
      db
    );
    signal.throwIfAborted();
    if (!rows.length) return undefined;
    const updated = await TFile.updateOne({
      id: file.id,
      document: file.document,
      path: file.path,
      fileFormat: file.fileFormat.id,
      thumbnailSmall: file.thumbnailSmall,
      thumbnailMedium: file.thumbnailMedium,
      thumbnailLarge: file.thumbnailLarge,
    })
      .set({
        thumbnailSmall: paths.small,
        thumbnailMedium: paths.medium ?? null,
        thumbnailLarge: paths.large ?? null,
      })
      .usingConnection(db);
    // Either statement can wait on a lock. Throw inside the transaction
    // so a cancelled replacement rolls back before blob cleanup.
    signal.throwIfAborted();
    return updated;
  });
}

async function store(file, buffers, signal) {
  const storage = FileService.document;
  const stem = `media/v1/${file.id}-${randomUUID()}.webp`;
  const paths = Object.fromEntries(
    Object.keys(buffers).map((name) => [name, `thumbnails/${name}/${stem}`])
  );
  const uploaded = Object.values(paths);
  let updated;
  try {
    await storage.storeMediaThumbnails(buffers, paths, signal);
    signal.throwIfAborted();
    updated = await publish(file, paths, signal);
  } catch (error) {
    // A lost database response can hide a committed update. If the read
    // also fails, leave the blobs intact rather than break a published URL.
    const current = await TFile.findOne(file.id).catch((readError) => {
      sails.log.warn(
        `Media thumbnail file=${file.id} cleanup check failed:`,
        readError.message
      );
      throw error;
    });
    if (current?.thumbnailSmall !== paths.small)
      await storage.deleteThumbnails(uploaded);
    throw error;
  }
  if (!updated) {
    await storage.deleteThumbnails(uploaded);
    return;
  }
  await storage.deleteThumbnails(
    currentPaths(file).filter((key) => key?.includes(`/media/v1/${file.id}-`))
  );
  sails.log.info(
    `Media thumbnail file=${file.id} status=ready variants=${uploaded.length}`
  );
}

module.exports = {
  QUEUE_NAME,
  QUEUE_OPTIONS,
  async start() {
    const boss = sails.enrichmentBoss;
    if (
      !boss ||
      !FileService.isCredentials ||
      ![...media.FORMATS.keys()].some(media.enabled)
    )
      return;
    await boss.createQueue(QUEUE_NAME, QUEUE_OPTIONS);
    // Bootstrap logs startup failures without taking the upload API offline.
    await media.checkRenderers();
    await boss.work(
      QUEUE_NAME,
      { batchSize: 1, localConcurrency: 1 },
      module.exports.processJob
    );
  },

  async enqueue(
    fileId,
    { boss = sails.enrichmentBoss, backfill = false, replace } = {}
  ) {
    if (!boss) {
      sails.log.warn(`Media thumbnail queue unavailable for file ${fileId}`);
      return false;
    }
    // A low-priority upsert must never demote a pending upload.
    let key = `file-${fileId}`;
    if (replace) key += '-replace';
    else if (backfill) key += '-backfill';
    const { inserted } = await boss.upsert(
      QUEUE_NAME,
      replace ? { fileId, replace } : { fileId },
      {
        singletonKey: key,
        priority: backfill ? -1 : 0,
      }
    );
    return Boolean(inserted);
  },

  async processJob(jobs) {
    for (const { data, signal } of jobs) {
      if (Number.isSafeInteger(data?.fileId) && data.fileId > 0) {
        // eslint-disable-next-line no-await-in-loop
        await module.exports.processFile(data.fileId, {
          signal,
          replace: data.replace,
        });
      }
    }
  },

  async processFile(fileId, { signal, replace } = {}) {
    if (!FileService.isCredentials) return;
    const file = await TFile.findOne(fileId).populate('fileFormat');
    const mime = file?.fileFormat?.mimeType?.trim();
    if (!isStored(file?.path) || !media.enabled(mime)) return;
    const previous = currentPaths(file);
    if (
      replace
        ? !columns.every((_, i) => previous[i] === replace[i])
        : previous.some(Boolean)
    )
      return;
    if (!(await TDocument.count({ id: file.document, ...active }))) return;

    const timeout = AbortSignal.timeout(180000);
    const job = signal ? AbortSignal.any([timeout, signal]) : timeout;
    const buffers = await media.withTemporaryDirectory(async (dir) => {
      const download = AbortSignal.any([job, AbortSignal.timeout(60000)]);
      const ok = await FileService.document.downloadToFile(
        file.path,
        path.join(dir, 'source'),
        media.MAX_SOURCE_BYTES,
        download
      );
      if (!ok) {
        sails.log.warn(`Media thumbnail file=${fileId} invalid source size`);
        return null;
      }
      try {
        return await media.render(dir, mime, { signal: job });
      } catch (error) {
        job.throwIfAborted();
        const skip = error instanceof media.InvalidMediaError;
        sails.log.warn(
          `Media thumbnail file=${fileId} render ${skip ? 'skipped' : 'failed'}:`,
          error.message
        );
        if (!skip) throw error;
        return null;
      }
    });
    if (!buffers) return;
    job.throwIfAborted();
    await store(file, buffers, job);
  },

  async backfill({
    boss,
    ids,
    type,
    dryRun = false,
    force = false,
    afterId = 0,
    limit = Infinity,
  }) {
    const formats = await TFileFormat.find().select(['id', 'mimeType']);
    const supported = formats.filter((f) => {
      const mime = f.mimeType?.trim();
      return (
        media.FORMATS.has(mime) &&
        (!type || type === (mime === 'application/pdf' ? 'pdf' : 'video'))
      );
    });
    if (
      !dryRun &&
      (!FileService.isCredentials ||
        supported.some((f) => !media.enabled(f.mimeType.trim())))
    ) {
      throw new Error(
        'Enable Azure and the selected media renderers before enqueueing. Use --type to select one.'
      );
    }
    const stats = {
      scanned: 0,
      eligible: 0,
      skipped: 0,
      enqueued: 0,
      lastId: afterId,
    };
    while (stats.eligible < limit) {
      // eslint-disable-next-line no-await-in-loop
      const files = await TFile.find({
        fileFormat: supported.map((f) => f.id),
        path: { '!=': null },
        and: [{ id: { '>': stats.lastId } }, ...(ids ? [{ id: ids }] : [])],
      })
        .select(['id', 'document', 'path', ...columns])
        .sort('id ASC')
        .limit(100);
      if (!files.length) break;
      // eslint-disable-next-line no-await-in-loop
      const docs = await TDocument.find({
        ...active,
        id: files.map((f) => f.document),
      }).select(['id']);
      const visible = new Set(docs.map((d) => d.id));
      for (const file of files) {
        stats.scanned += 1;
        stats.lastId = file.id;
        const previous = currentPaths(file);
        if (
          !visible.has(file.document) ||
          !isStored(file.path) ||
          (!force && previous.some(Boolean))
        ) {
          stats.skipped += 1;
        } else {
          stats.eligible += 1;
          if (!dryRun) {
            // eslint-disable-next-line no-await-in-loop
            const added = await module.exports.enqueue(file.id, {
              boss,
              backfill: true,
              replace: force ? previous : undefined,
            });
            if (added) stats.enqueued += 1;
          }
          if (stats.eligible >= limit) break;
        }
      }
    }
    return stats;
  },
};
