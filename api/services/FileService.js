const crypto = require('crypto');
const {
  BlobServiceClient,
  StorageSharedKeyCredential,
  BlobSASPermissions,
  generateBlobSASQueryParameters,
} = require('@azure/storage-blob');
const stream = require('stream');
const fs = require('fs');
const path = require('path');
const media = require('../utils/media/render');

// Ensure crypto is available globally for Azure SDK
if (!global.crypto) {
  global.crypto = crypto;
}

const AZURE_ACCOUNT = 'grottocenter';
const AZURE_CONTAINER_DOCUMENTS = 'documents';
const AZURE_CONTAINER_DB_SNAPSHOTS = 'db-exports';

const { AZURE_KEY = '' } = process.env;

// Local storage root for dev environment (when AZURE_KEY is not set)
const LOCAL_UPLOADS_ROOT = path.resolve(__dirname, '../../.local-uploads');
const LOCAL_DOCUMENTS_DIR = path.join(LOCAL_UPLOADS_ROOT, 'documents');
const LOCAL_DB_EXPORTS_DIR = path.join(LOCAL_UPLOADS_ROOT, 'db-exports');

let credentials = null;

if (AZURE_KEY) {
  const sharedKeyCredential = new StorageSharedKeyCredential(
    AZURE_ACCOUNT,
    AZURE_KEY
  );
  const blobServiceClient = new BlobServiceClient(
    `https://${AZURE_ACCOUNT}.blob.core.windows.net/`,
    sharedKeyCredential
  );
  credentials = {
    sharedKeyCredential,
    dbExportBlobClient: blobServiceClient.getContainerClient(
      AZURE_CONTAINER_DB_SNAPSHOTS
    ),
    documentsBlobClient: blobServiceClient.getContainerClient(
      AZURE_CONTAINER_DOCUMENTS
    ),
  };
} else {
  // Create local storage directories for dev environment
  fs.mkdirSync(LOCAL_DOCUMENTS_DIR, { recursive: true });
  fs.mkdirSync(LOCAL_DB_EXPORTS_DIR, { recursive: true });
}

const INVALID_FORMAT = 'INVALID_FORMAT';
const INVALID_NAME = 'INVALID_NAME';
const ERROR_DURING_UPLOAD_TO_AZURE = 'ERROR_DURING_UPLOAD_TO_AZURE';

// GLB models get a static poster and an interactive preview after upload.
const GLB_MIME_TYPE = 'model/gltf-binary';

class FileError extends Error {
  constructor(message, fileName) {
    super(message);
    this.fileName = fileName;
  }
}

const generateName = (fileName) => {
  const identifier = Math.random().toString().replace(/0\./, '');
  const newFileName = fileName.replace(/ /, '_');
  return `${identifier}-${newFileName}`;
};

/**
 * Get the base URL for local file serving in dev mode.
 * Uses the Sails config if available, otherwise defaults to localhost:1337.
 */
function getLocalBaseUrl() {
  const port =
    (sails && sails.config && sails.config.port) || process.env.PORT || 1337;
  return `http://localhost:${port}`;
}

function getSignedReadUrl(container, blobPath, expiresOnMs) {
  const sasQuery = generateBlobSASQueryParameters(
    {
      blobName: blobPath,
      containerName: container,
      expiresOn: new Date(Date.now() + expiresOnMs),
      permissions: BlobSASPermissions.parse('r'),
    },
    credentials.sharedKeyCredential
  );

  return `https://${AZURE_ACCOUNT}.blob.core.windows.net/${container}/${blobPath}?${sasQuery.toString()}`;
}

module.exports = {
  INVALID_FORMAT,
  INVALID_NAME,
  ERROR_DURING_UPLOAD_TO_AZURE,

  isCredentials: !!credentials,

  /**
   * Test-only: Retrieve the current module-level credentials object.
   * Used by tests to save original credentials before injecting mocks.
   * @returns {object|null}
   */
  getCredentialsForTest() {
    return credentials;
  },

  /**
   * Test-only: Override the module-level credentials object.
   * Allows integration tests to inject a mock blob client without
   * reimplementing create/delete. Call with `null` to restore original.
   * @param {object|null} mockCredentials
   */
  setCredentialsForTest(mockCredentials) {
    credentials = mockCredentials;
    this.isCredentials = !!mockCredentials;
  },

  /**
   * Get the container client for CSV import reports.
   * Reuses documents container with prefix isolation.
   * In dev mode (no credentials), returns a local filesystem adapter.
   * @returns {import('@azure/storage-blob').ContainerClient|object|null}
   */
  getReportsContainerClient() {
    if (!credentials) {
      // Return a local adapter that mimics the ContainerClient interface
      return {
        containerName: AZURE_CONTAINER_DOCUMENTS,
        getBlockBlobClient(blobPath) {
          const localPath = path.join(LOCAL_DOCUMENTS_DIR, blobPath);
          return {
            url: `${getLocalBaseUrl()}/local-uploads/documents/${blobPath}`,
            async upload(content, _byteLength, _options) {
              fs.mkdirSync(path.dirname(localPath), { recursive: true });
              fs.writeFileSync(localPath, content);
              sails.log.info(`[Local Storage] Report saved: ${localPath}`);
            },
          };
        },
      };
    }
    return credentials.documentsBlobClient;
  },

  document: {
    getUrl(filePath) {
      if (!credentials) {
        return `${getLocalBaseUrl()}/local-uploads/documents/${filePath}`;
      }
      // The documents container allow anonymous access
      return `https://${AZURE_ACCOUNT}.blob.core.windows.net/${AZURE_CONTAINER_DOCUMENTS}/${filePath}`;
    },

    // File is a multer object : https://github.com/expressjs/multer#file-information
    /**
     *
     * @param {*} file
     * @param {*} idDocument
     * @param {*} fetchResult
     * @param {*} isValidated
     * @param {*} connection
     * @param {number|null} pdfPageOffset checked by the caller (#1936)
     * @param {boolean} isPanorama resolved by the caller (#2007)
     * @throws {FileError}
     * @returns
     */
    // eslint-disable-next-line consistent-return
    async create(
      file,
      idDocument,
      fetchResult = false,
      isValidated = true,
      connection = null,
      pdfPageOffset = null,
      isPanorama = false
    ) {
      const name = file.originalname;
      const pathName = generateName(name);
      const lastDot = name.lastIndexOf('.');
      if (lastDot <= 0 || lastDot === name.length - 1) {
        throw new FileError(INVALID_NAME, name);
      }
      const extension = name.slice(lastDot + 1).toLowerCase();

      let formatQuery = TFileFormat.find({ extension }).limit(1);
      if (connection) {
        formatQuery = formatQuery.usingConnection(connection);
      }
      const foundFormat = await formatQuery;
      if (foundFormat.length === 0) {
        throw new FileError(INVALID_FORMAT, name);
      }
      const { mimeType } = foundFormat[0];

      if (!credentials) {
        // Dev mode: store file locally
        const localPath = path.join(LOCAL_DOCUMENTS_DIR, pathName);
        fs.writeFileSync(localPath, file.buffer);
        sails.log.info(
          `[Local Storage] Document saved: ${localPath} (${mimeType}, ${file.size} bytes)`
        );
      } else {
        sails.log.info(`Uploading ${name} to Azure Blob...`);
        try {
          const blockBlobClient =
            credentials.documentsBlobClient.getBlockBlobClient(pathName);
          await blockBlobClient.uploadData(file.buffer, {
            blobHTTPHeaders: { blobContentType: mimeType },
          });
        } catch (err) {
          throw new FileError(ERROR_DURING_UPLOAD_TO_AZURE, name);
        }
      }

      let thumbnailPaths = { small: null, medium: null, large: null };
      const fileMimeType = foundFormat[0].mimeType;
      if (credentials && ThumbnailService.isProcessable(fileMimeType)) {
        try {
          thumbnailPaths = await ThumbnailService.generate(
            file.buffer,
            pathName,
            credentials.documentsBlobClient
          );
        } catch (err) {
          sails.log.error('Thumbnail generation failed:', err);
          // Continue — thumbnails are optional
        }
      }

      const param = {
        dateInscription: new Date(),
        fileName: name,
        document: idDocument,
        fileFormat: foundFormat[0].id,
        path: pathName,
        isValidated,
        thumbnailSmall: thumbnailPaths.small,
        thumbnailMedium: thumbnailPaths.medium,
        thumbnailLarge: thumbnailPaths.large,
        pdfPageOffset,
        isPanorama,
      };
      let createQuery = TFile.create(param);
      if (connection) {
        createQuery = createQuery.usingConnection(connection);
      }
      const createdFile = await createQuery.fetch();

      // Transactional callers must enqueue the returned file id after commit.
      // The worker cannot see an uncommitted row.
      if (!connection && fileMimeType === GLB_MIME_TYPE) {
        try {
          await GlbProcessingQueueService.enqueue(createdFile.id);
        } catch (err) {
          sails.log.error(
            'GLB processing enqueue failed for file',
            createdFile.id,
            err
          );
        }
      }

      if (!connection && credentials && media.enabled(fileMimeType?.trim())) {
        await MediaThumbnailQueueService.enqueue(createdFile.id).catch((err) =>
          sails.log.error(
            `Media thumbnail enqueue failed for file ${createdFile.id}`,
            err
          )
        );
      }

      if (fetchResult) {
        return createdFile;
      }
    },

    /**
     * Download a stored document file.
     * @param {string} filePath - The blob path of the file
     * @param {number} [maxBytes] - Skip downloads larger than this limit
     * @returns {Promise<Buffer|null>} null when over the limit
     */
    async download(filePath, maxBytes = Infinity) {
      if (!credentials) {
        const localPath = path.join(LOCAL_DOCUMENTS_DIR, filePath);
        if ((await fs.promises.stat(localPath)).size > maxBytes) return null;
        return fs.promises.readFile(localPath);
      }
      const blob = credentials.documentsBlobClient.getBlockBlobClient(filePath);
      if (maxBytes === Infinity) return blob.downloadToBuffer();
      const { contentLength, etag } = await blob.getProperties();
      if (!Number.isSafeInteger(contentLength) || contentLength > maxBytes)
        return null;
      return blob.downloadToBuffer(0, contentLength, {
        conditions: { ifMatch: etag },
      });
    },

    // The media worker only runs with Azure storage. Recheck the length while
    // streaming so legacy files cannot exceed the job's temporary disk budget.
    async downloadToFile(filePath, destination, maxBytes, signal) {
      const blob = credentials.documentsBlobClient.getBlockBlobClient(filePath);
      const { contentLength, etag } = await blob.getProperties({
        abortSignal: signal,
      });
      if (
        !Number.isSafeInteger(contentLength) ||
        contentLength <= 0 ||
        contentLength > maxBytes
      )
        return false;
      const response = await blob.download(0, contentLength, {
        conditions: { ifMatch: etag },
        abortSignal: signal,
      });
      let received = 0;
      const limit = new stream.Transform({
        transform(chunk, encoding, done) {
          received += chunk.length;
          if (received > contentLength)
            return done(new Error('Media download exceeded declared size'));
          return done(null, chunk);
        },
      });
      await stream.promises.pipeline(
        response.readableStreamBody,
        limit,
        fs.createWriteStream(destination, { flags: 'wx', mode: 0o600 }),
        { signal }
      );
      if (received !== contentLength)
        throw new Error('Incomplete media download');
      return true;
    },

    // Use attempt-specific paths. Wait for all writes, even on failure, before
    // the caller starts cleanup. A timed-out upload may have reached Azure.
    async storeMediaThumbnails(buffers, paths, signal) {
      const writes = await Promise.allSettled(
        Object.entries(buffers).map(async ([name, buffer]) => {
          await credentials.documentsBlobClient
            .getBlockBlobClient(paths[name])
            .uploadData(buffer, {
              abortSignal: signal,
              blobHTTPHeaders: { blobContentType: 'image/webp' },
            });
        })
      );
      const failure = writes.find((write) => write.status === 'rejected');
      if (failure) throw failure.reason;
    },

    async deleteThumbnails(paths) {
      if (!credentials) return;
      await Promise.all(
        paths
          .filter((key) => key?.startsWith('thumbnails/'))
          .map(async (key) => {
            try {
              await credentials.documentsBlobClient
                .getBlockBlobClient(key)
                .delete({ deleteSnapshots: 'include' });
            } catch (err) {
              if (err.statusCode !== 404)
                sails.log.warn('Failed to delete thumbnail', key, err.message);
            }
          })
      );
    },

    async storeModelPreview(buffer, previewPath) {
      if (!credentials) {
        const target = path.join(LOCAL_DOCUMENTS_DIR, previewPath);
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        return fs.promises.writeFile(target, buffer);
      }
      return credentials.documentsBlobClient
        .getBlockBlobClient(previewPath)
        .uploadData(buffer, {
          blobHTTPHeaders: { blobContentType: GLB_MIME_TYPE },
        });
    },

    // A validated original may itself be the preview. Only our generated
    // names can be removed here, even if a stale record reaches cleanup.
    async deleteModelPreview(previewPath, originalPath) {
      if (
        !previewPath ||
        previewPath === originalPath ||
        !/^model-previews\/v\d+\/\d+-[a-f0-9-]+\.glb$/.test(previewPath)
      )
        return;
      try {
        if (credentials) {
          await credentials.documentsBlobClient
            .getBlockBlobClient(previewPath)
            .deleteIfExists({ deleteSnapshots: 'include' });
        } else {
          await fs.promises.rm(path.join(LOCAL_DOCUMENTS_DIR, previewPath), {
            force: true,
          });
        }
      } catch (error) {
        sails.log.warn(
          'Failed to remove model preview',
          previewPath,
          error.message
        );
      }
    },

    /**
     * Store the thumbnails of a document file from a preview image, with the
     * same paths and variants as image thumbnails. Thumbnails are only stored
     * in Azure, as for images.
     * @param {Buffer} imageBuffer - The preview image
     * @param {string} filePath - The blob path of the original file
     * @returns {Promise<{small: string|null, medium: string|null, large: string|null, hadError: boolean}>}
     */
    async storeThumbnails(imageBuffer, filePath) {
      if (!credentials) {
        return { small: null, medium: null, large: null, hadError: false };
      }
      return ThumbnailService.generate(
        imageBuffer,
        filePath,
        credentials.documentsBlobClient
      );
    },

    // An undefined property leaves the stored value unchanged: fileName,
    // pdfPageOffset (#1936) and isPanorama (#2007).
    async update(file, connection = null) {
      const values = Object.fromEntries(
        ['fileName', 'pdfPageOffset', 'isPanorama']
          .filter((key) => file[key] !== undefined)
          .map((key) => [key, file[key]])
      );
      let query =
        Object.keys(values).length > 0
          ? TFile.updateOne(file.id).set(values)
          : TFile.findOne(file.id);
      if (connection) {
        query = query.usingConnection(connection);
      }
      return query;
    },

    // Deletes the TFile row only, so it can join the caller's transaction.
    // Storage cannot be rolled back: remove it with deleteStorage() once that
    // transaction has committed. Resolves to undefined if the row is gone.
    async deleteRecord(file, connection = null) {
      if (!connection)
        return sails
          .getDatastore()
          .transaction((db) => this.deleteRecord(file, db));
      await sails
        .sendNativeQuery('SELECT id FROM t_file WHERE id=$1 FOR UPDATE', [
          file.id,
        ])
        .usingConnection(connection);
      await JPointFilePosition.destroy({ file: file.id }).usingConnection(
        connection
      );
      return TFile.destroyOne(file.id).usingConnection(connection);
    },

    // Remove the original and its derivatives after permanent deletion.
    async deleteStorage(record) {
      await this.deleteModelPreview(record.modelPreviewPath, record.path);
      if (!credentials) {
        // Dev mode: delete from local filesystem
        const localPath = path.join(LOCAL_DOCUMENTS_DIR, record.path);
        if (fs.existsSync(localPath)) {
          fs.unlinkSync(localPath);
          sails.log.info(`[Local Storage] Document deleted: ${localPath}`);
        }
      } else {
        const blockBlobClient =
          credentials.documentsBlobClient.getBlockBlobClient(record.path);
        try {
          await blockBlobClient.delete({ deleteSnapshots: 'include' });
        } finally {
          await this.deleteThumbnails([
            record.thumbnailSmall,
            record.thumbnailMedium,
            record.thumbnailLarge,
          ]);
        }
      }
    },

    async delete(file) {
      const destroyedRecord = await this.deleteRecord(file);
      if (destroyedRecord) {
        await this.deleteStorage(destroyedRecord);
      }
      return destroyedRecord;
    },
  },

  // Avatars of cavers and organizations (#1730). They are stored in the
  // documents container, which allows anonymous reads, under `avatars/`.
  avatar: {
    getUrl(filePath) {
      return module.exports.document.getUrl(filePath);
    },

    /**
     * Store an already encoded avatar image.
     * @param {Buffer} buffer - The image to store
     * @param {string} blobPath - e.g. 'avatars/cavers/12-abcd.webp'
     * @param {string} mimeType - The content type served with the image
     * @throws {FileError} ERROR_DURING_UPLOAD_TO_AZURE
     */
    async upload(buffer, blobPath, mimeType) {
      if (!credentials) {
        const localPath = path.join(LOCAL_DOCUMENTS_DIR, blobPath);
        fs.mkdirSync(path.dirname(localPath), { recursive: true });
        fs.writeFileSync(localPath, buffer);
        sails.log.info(`[Local Storage] Avatar saved: ${localPath}`);
        return;
      }
      try {
        await credentials.documentsBlobClient
          .getBlockBlobClient(blobPath)
          .uploadData(buffer, {
            blobHTTPHeaders: { blobContentType: mimeType },
          });
      } catch (err) {
        sails.log.error(`Avatar upload of ${blobPath} failed:`, err);
        throw new FileError(ERROR_DURING_UPLOAD_TO_AZURE, blobPath);
      }
    },

    /**
     * Remove a stored avatar. Idempotent: an image already gone is not an
     * error. A storage failure is thrown, so the caller can keep the path
     * recorded for a later retry (AvatarService).
     * @param {string} blobPath
     */
    async delete(blobPath) {
      if (!credentials) {
        fs.rmSync(path.join(LOCAL_DOCUMENTS_DIR, blobPath), { force: true });
        return;
      }
      await credentials.documentsBlobClient
        .getBlockBlobClient(blobPath)
        .deleteIfExists({ deleteSnapshots: 'include' });
    },
  },

  dbExport: {
    getUrl(filePath, expiresOnMs) {
      if (!credentials) {
        return `${getLocalBaseUrl()}/local-uploads/db-exports/${filePath}`;
      }
      return getSignedReadUrl(
        AZURE_CONTAINER_DB_SNAPSHOTS,
        filePath,
        expiresOnMs
      );
    },

    async getMetadata() {
      if (!credentials) {
        const metadataPath = path.join(
          LOCAL_DB_EXPORTS_DIR,
          'exportMetadata.json'
        );
        if (!fs.existsSync(metadataPath)) {
          sails.log.warn(
            `[Local Storage] DB export metadata not found: ${metadataPath}`
          );
          return null;
        }
        const data = fs.readFileSync(metadataPath, 'utf8');
        return JSON.parse(data);
      }
      const metadataBlobClient =
        credentials.dbExportBlobClient.getBlockBlobClient(
          'exportMetadata.json'
        );
      const response = await metadataBlobClient.download();
      let data = '';
      for await (const chunk of response.readableStreamBody) data += chunk;
      return JSON.parse(data);
    },

    async setMetadata(archiveSize) {
      if (!credentials) {
        const metadataPath = path.join(
          LOCAL_DB_EXPORTS_DIR,
          'exportMetadata.json'
        );
        const dataStr = JSON.stringify({
          lastUpdate: new Date().toISOString(),
          size: archiveSize,
        });
        fs.writeFileSync(metadataPath, dataStr);
        sails.log.info(
          `[Local Storage] DB export metadata saved: ${metadataPath}`
        );
        return null;
      }
      const metadataBlobClient =
        credentials.dbExportBlobClient.getBlockBlobClient(
          'exportMetadata.json'
        );
      const dataStr = JSON.stringify({
        lastUpdate: new Date().toISOString(),
        size: archiveSize,
      });
      await metadataBlobClient.upload(dataStr, dataStr.length);
      return null;
    },

    /**
     * Open an upload of a DB export file.
     * Destroying the stream with an error aborts the upload: the previous
     * file is left in place.
     * @returns {{ stream: stream.PassThrough, done: Promise<void> }} `done`
     * settles when the file is fully written, or rejects if the upload fails.
     */
    upload(filename, mimeType) {
      const aStream = new stream.PassThrough();

      if (!credentials) {
        // Dev mode: write to a temporary local file, renamed once complete
        const localPath = path.join(LOCAL_DB_EXPORTS_DIR, filename);
        const tmpPath = `${localPath}.tmp`;
        const done = stream.promises
          .pipeline(aStream, fs.createWriteStream(tmpPath))
          .then(() => {
            fs.renameSync(tmpPath, localPath);
            sails.log.info(
              `[Local Storage] DB export saved: ${localPath} (${mimeType})`
            );
          })
          .catch((err) => {
            fs.rmSync(tmpPath, { force: true });
            throw err;
          });
        return { stream: aStream, done };
      }

      const ONE_MEGABYTE = 1024 * 1024;
      const BUFFER_SIZE = 2 * ONE_MEGABYTE;
      const MAX_BUFFERS = 3;

      const blockBlobClient =
        credentials.dbExportBlobClient.getBlockBlobClient(filename);
      // The block list is only committed once the stream ends successfully
      const done = blockBlobClient
        .uploadStream(aStream, BUFFER_SIZE, MAX_BUFFERS, {
          blobHTTPHeaders: { blobContentType: mimeType },
        })
        .then(() => undefined)
        .catch((err) => {
          sails.log.error('[FileService] DB export upload failed', err);
          throw new FileError(ERROR_DURING_UPLOAD_TO_AZURE, filename);
        });
      return { stream: aStream, done };
    },
  },
};
