import { fetchItemById, isAbortError, isUnauthorizedError } from '$lib/mobile/api.js';
import { deleteNativeMedia } from '$lib/mobile/media.js';
import { runUploadFlow } from '$lib/mobile/uploadFlow.js';
import { CANCELLABLE_STATUSES, isDeletableFromPhone, uploadProgress } from '$lib/mobile/uploadDisplay.js';
import { createUploadQueueProcessor } from '$lib/mobile/uploadQueueController.js';
import { loadPersistedUploadQueue, persistUploadQueue } from '$lib/mobile/uploadQueueStore.js';

// Android's Downloads provider deletes one file per confirmation; the gallery (MediaStore)
// can delete many files behind a single confirmation.
const DOWNLOADS_PROVIDER = 'com.android.providers.downloads.documents';

// What a phone delete did to a row. These go in `phoneNote`, apart from the upload message.
const PHONE_WAITING = { error: null, phoneNote: 'Waiting for Android confirmation', phoneNoteTone: 'pending' };
const PHONE_DELETED = { sourceUri: null, phoneNote: 'Removed from phone', phoneNoteTone: 'success', error: null };
const PHONE_KEPT = { phoneNote: 'Kept on phone', phoneNoteTone: 'warning', error: null };
const NOTICE_SECONDS = 8;

/** One sentence per outcome of a phone delete, for the notice at the top of Add. */
function describePhoneDelete({ deleted, kept, failed }) {
  const parts = [];
  if (deleted > 0) {
    parts.push(`${deleted} ${deleted === 1 ? 'file' : 'files'} removed from your phone. ${deleted === 1 ? 'It stays' : 'They stay'} safe in the Grail.`);
  }
  if (kept > 0) {
    parts.push(`${kept} kept on the phone (Android's confirmation was cancelled).`);
  }
  if (failed > 0) {
    parts.push(`${failed} could not be removed; see ${failed === 1 ? 'its row' : 'their rows'}.`);
  }
  if (parts.length === 0) {
    return null;
  }
  return { text: parts.join(' '), tone: failed > 0 ? 'error' : deleted > 0 ? 'success' : 'warning' };
}

const OUTCOME_TEXT = {
  duplicate: 'Already in your Grail',
  repaired: 'Saved and repaired',
  uploaded: 'Saved to your Grail'
};

function newLocalId() {
  return `upload-${crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
}

/**
 * Copies a picked file into memory. Files from the picker can stop being readable later
 * (cloud providers, recent-file lists), and the upload may run long after the pick.
 */
async function copyPickedFile(file) {
  const copy = new File([await file.arrayBuffer()], file.name, {
    type: file.type,
    lastModified: file.lastModified
  });
  Object.defineProperty(copy, 'nativeSourcePath', { value: file.nativeSourcePath || null });
  Object.defineProperty(copy, 'nativeSourceUri', { value: file.nativeSourceUri || null });
  return copy;
}

/** The shape of a new row in the queue, before its file is copied. */
function newQueueItem(file) {
  return {
    localId: newLocalId(),
    file,
    name: file.name,
    size: file.size,
    previewUrl: URL.createObjectURL(file),
    status: 'preparing',
    message: '',
    error: null,
    id: null,
    ext: null,
    outcome: null,
    thumbnailUrl: null,
    sourceUri: file.nativeSourceUri || null,
    integrity: null,
    controller: new AbortController()
  };
}

/** The server's thumbnail for an uploaded item, shown in the queue row instead of the local preview. */
async function fetchThumbnailUrl(id) {
  if (!id) {
    return null;
  }
  try {
    const media = await fetchItemById(id);
    return typeof media?.thumbnailUrl === 'string' ? media.thumbnailUrl : null;
  } catch (error) {
    console.warn('Could not load the uploaded thumbnail', error);
    return null;
  }
}

/**
 * The Add screen's upload queue.
 *
 * Each picked file becomes a row that moves through the upload flow (mobile/uploadFlowCore.js)
 * one at a time. The queue is saved to IndexedDB, so uploads survive the app being closed, and
 * once a file is safely in the Grail it can be deleted from the phone.
 *
 * Every change to the rows goes through #setItems, which also schedules the save.
 */
export class UploadQueue {
  /** The rows, oldest first. Replaced as a whole, never changed in place. */
  items = $state.raw([]);

  /** Whether the list under the summary is open. */
  showList = $state(false);

  /** The row whose name was just copied, for a short "Copied" pill. */
  copiedLocalId = $state(null);

  /** What the last phone delete did, `{ text, tone }`, shown at the top of Add for a while. */
  phoneNotice = $state(null);

  activeCount = $derived(this.items.filter((item) => CANCELLABLE_STATUSES.has(item.status)).length);
  finishedCount = $derived(this.items.filter((item) => item.status === 'complete' || item.status === 'duplicate').length);
  failedCount = $derived(this.items.filter((item) => item.status === 'failed').length);
  deletableItems = $derived(this.items.filter(isDeletableFromPhone));

  /** Average progress of all rows, 0 to 100. */
  progress = $derived(
    this.items.length > 0
      ? Math.round(this.items.reduce((sum, item) => sum + uploadProgress(item), 0) / this.items.length)
      : 0
  );

  /** One line for the summary bar. */
  summary = $derived(
    this.activeCount > 0
      ? `${this.activeCount} saving`
      : this.failedCount > 0
        ? `${this.failedCount} need attention`
        : this.finishedCount > 0
          ? `${this.finishedCount} saved`
          : 'Ready'
  );

  #processor;
  #restored = false;
  #saveTimer = null;
  #saveChain = Promise.resolve();
  #copiedTimer = null;
  #noticeTimer = null;

  /**
   * @param {{ canProcess: () => boolean }} options uploads wait while this returns false
   *   (the Grail is locked, so there is no session to upload with)
   */
  constructor({ canProcess }) {
    this.#processor = createUploadQueueProcessor({
      getItems: () => this.items,
      getItem: (localId) => this.#find(localId),
      updateItem: (localId, patch) => this.#update(localId, patch),
      runFlow: runUploadFlow,
      resolveThumbnail: fetchThumbnailUrl,
      outcomeText: (outcome) => OUTCOME_TEXT[outcome] || '',
      isAbortError,
      isUnauthorizedError,
      canProcess
    });
  }

  /**
   * Loads the queue saved by a previous run. Rows that were interrupted mid-upload go back in
   * line and start again. Returns true when there were interrupted rows.
   */
  async restore() {
    try {
      const saved = await loadPersistedUploadQueue();
      const interrupted = saved.some((item) => item.wasInterrupted);

      this.#restored = true;
      this.#setItems(saved.map(({ wasInterrupted, ...item }) => ({
        ...item,
        controller: new AbortController(),
        previewUrl: URL.createObjectURL(item.file)
      })));
      this.showList = this.items.length > 0;

      if (interrupted) {
        this.process();
      }
      return interrupted;
    } catch (error) {
      this.#restored = true;
      console.error('Failed to restore the upload queue', error);
      return false;
    }
  }

  /** Uploads the next rows in line. Safe to call any time; it runs one upload at a time. */
  process() {
    return this.#processor.process();
  }

  /**
   * Adds picked files to the queue and starts uploading them.
   * @param {FileList | File[]} fileList
   */
  async addFiles(fileList) {
    const rows = Array.from(fileList || []).map(newQueueItem);
    if (rows.length === 0) {
      return;
    }

    this.showList = true;
    this.#setItems(this.items.concat(rows));

    for (const row of rows) {
      if (this.#find(row.localId)?.status !== 'preparing') {
        continue; // cancelled or removed while waiting
      }

      try {
        const file = await copyPickedFile(row.file);
        if (this.#find(row.localId)?.status !== 'preparing') {
          continue;
        }
        URL.revokeObjectURL(row.previewUrl);
        this.#update(row.localId, {
          file,
          size: file.size,
          previewUrl: URL.createObjectURL(file),
          status: 'queued'
        });
      } catch (error) {
        console.error('Failed to copy a picked file', error);
        this.#update(row.localId, {
          status: 'failed',
          error: 'Try choosing the file from device storage instead of a cloud or recent-file provider.',
          message: 'Could not read this file'
        });
      }
    }

    this.process();
  }

  retry(localId) {
    this.#update(localId, {
      status: 'queued',
      error: null,
      message: '',
      outcome: null,
      controller: new AbortController()
    });
    this.process();
  }

  cancel(localId) {
    this.#find(localId)?.controller?.abort();
    this.#update(localId, { status: 'cancelled', error: null, message: 'Cancelled' });
  }

  /** Takes a row out of the queue (the file stays wherever it is). */
  remove(localId) {
    const row = this.#find(localId);
    row?.controller?.abort();
    if (row?.previewUrl) {
      URL.revokeObjectURL(row.previewUrl);
    }
    this.#setItems(this.items.filter((item) => item.localId !== localId));
  }

  /** Copies a row's file name, and shows "Copied" on it for a moment. */
  async copyName(row) {
    try {
      await navigator.clipboard.writeText(row.name);
      this.copiedLocalId = row.localId;
      clearTimeout(this.#copiedTimer);
      this.#copiedTimer = setTimeout(() => {
        this.copiedLocalId = null;
      }, 1400);
    } catch (error) {
      console.error('Failed to copy the file name', error);
      this.#update(row.localId, { message: 'Filename could not be copied on this device.' });
    }
  }

  /** Deletes one saved file from the phone. Android asks the person to confirm. */
  async deleteFromPhone(localId) {
    const row = this.#find(localId);
    if (!row?.sourceUri) {
      return;
    }

    this.#update(localId, PHONE_WAITING);
    try {
      const result = await deleteNativeMedia(row.sourceUri);
      this.#markDeleted([row], result?.deleted);
      this.#showPhoneNotice({ deleted: result?.deleted ? 1 : 0, kept: result?.deleted ? 0 : 1, failed: 0 });
    } catch (error) {
      console.error('Could not delete the file from the phone', error);
      this.#markDeleteFailed([row], error, 'Could not delete this file from phone');
      this.#showPhoneNotice({ deleted: 0, kept: 0, failed: 1 });
    }
  }

  /**
   * Deletes every saved file that is still on the phone. Gallery files go in one Android
   * confirmation; Downloads files need one each.
   */
  async deleteAllFromPhone() {
    const rows = [...this.deletableItems];
    if (rows.length === 0) {
      return;
    }

    const counts = { deleted: 0, kept: 0, failed: 0 };
    for (const row of rows) {
      this.#update(row.localId, PHONE_WAITING);
    }

    const downloads = rows.filter((row) => row.sourceUri.includes(DOWNLOADS_PROVIDER));
    const gallery = rows.filter((row) => !row.sourceUri.includes(DOWNLOADS_PROVIDER));

    for (const row of downloads) {
      try {
        const result = await deleteNativeMedia(row.sourceUri);
        this.#markDeleted([row], result?.deleted);
        counts[result?.deleted ? 'deleted' : 'kept'] += 1;
      } catch (error) {
        console.error('Could not delete a Downloads file from the phone', error);
        this.#markDeleteFailed([row], error, 'Could not delete this file from phone');
        counts.failed += 1;
      }
    }

    if (gallery.length > 0) {
      try {
        const result = await deleteNativeMedia(gallery.map((row) => row.sourceUri));
        this.#markDeleted(gallery, result?.deleted);
        counts[result?.deleted ? 'deleted' : 'kept'] += gallery.length;
      } catch (error) {
        console.error('Could not delete files from the phone', error);
        this.#markDeleteFailed(gallery, error, 'Could not delete these files from phone');
        counts.failed += gallery.length;
      }
    }

    this.#showPhoneNotice(counts);
  }

  /** Stops uploads and frees previews when the page goes away. */
  destroy() {
    clearTimeout(this.#saveTimer);
    clearTimeout(this.#copiedTimer);
    clearTimeout(this.#noticeTimer);
    for (const row of this.items) {
      row.controller?.abort();
      if (row.previewUrl) {
        URL.revokeObjectURL(row.previewUrl);
      }
    }
  }

  #markDeleted(rows, deleted) {
    for (const row of rows) {
      this.#update(row.localId, deleted ? PHONE_DELETED : PHONE_KEPT);
    }
  }

  #markDeleteFailed(rows, error, fallback) {
    for (const row of rows) {
      this.#update(row.localId, { phoneNote: 'Still on phone', phoneNoteTone: 'error', error: error?.message || fallback });
    }
  }

  #showPhoneNotice(counts) {
    this.phoneNotice = describePhoneDelete(counts);
    clearTimeout(this.#noticeTimer);
    this.#noticeTimer = setTimeout(() => {
      this.phoneNotice = null;
    }, NOTICE_SECONDS * 1000);
  }

  #find(localId) {
    return this.items.find((item) => item.localId === localId);
  }

  #update(localId, patch) {
    this.#setItems(this.items.map((item) => (item.localId === localId ? { ...item, ...patch } : item)));
  }

  #setItems(next) {
    this.items = next;
    this.#scheduleSave();
  }

  /**
   * Saves the queue shortly after it changes. Status updates come in bursts, so saves are
   * grouped, and they run one after another so an older save never lands last.
   */
  #scheduleSave() {
    if (!this.#restored) {
      return; // never overwrite the saved queue before it has been read
    }

    clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout(() => {
      const snapshot = this.items.map((item) => ({ ...item, controller: null, previewUrl: null }));
      this.#saveChain = this.#saveChain
        .catch(() => {})
        .then(() => persistUploadQueue(snapshot))
        .catch((error) => console.error('Failed to save the upload queue', error));
    }, 80);
  }
}
