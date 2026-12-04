import { createMobileReadSession, describeAccessError } from '$lib/mobile/api.js';
import { clearReadSession, getReadSession, saveReadSession } from '$lib/mobile/readSession.js';

/**
 * Is the Grail unlocked on this phone?
 *
 * The passphrase is exchanged for a one-hour session token (see mobile/readSession.js). Browse
 * and uploads both use that token, so everything private waits behind this one switch.
 *
 * The page passes two callbacks: what to start after unlocking (load the grid, resume uploads)
 * and what to drop after locking (the grid's items, so nothing private stays in memory).
 */
export class VaultSession {
  /** True while a session token is saved. */
  unlocked = $state(false);

  /** The passphrase as the person types it on the unlock screen. */
  code = $state('');
  submitting = $state(false);
  error = $state('');

  #onUnlock;
  #onLock;

  /**
   * @param {{ onUnlock?: () => void, onLock?: () => void }} [callbacks]
   */
  constructor({ onUnlock = () => {}, onLock = () => {} } = {}) {
    this.#onUnlock = onUnlock;
    this.#onLock = onLock;
    this.unlocked = Boolean(getReadSession());
  }

  /** Sends the typed passphrase and, when it is right, keeps the session token. */
  async unlock() {
    this.submitting = true;
    this.error = '';

    try {
      const session = await createMobileReadSession(this.code.trim());
      saveReadSession(session);
      this.unlocked = true;
      this.code = '';
      this.#onUnlock();
    } catch (error) {
      console.error('Failed to unlock the Grail', error);
      this.error = describeAccessError(error, 'Could not unlock the app');
    } finally {
      this.submitting = false;
    }
  }

  /**
   * Forgets the session token and shows the unlock screen with `message`.
   * Called when the app comes back after a while, or when the server says the session expired.
   *
   * @param {string} message
   */
  lock(message) {
    clearReadSession();
    this.unlocked = false;
    this.error = message;
    this.#onLock();
  }
}
