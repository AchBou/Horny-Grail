import { fetchRandomBrowsePage, fetchTagSummary, isAbortError, isUnauthorizedError } from '$lib/mobile/api.js';
import { getBrowseFilter } from '$lib/mobile/browseFilter.js';
import { normalizeMediaViews } from '$lib/mobile/items.js';

const PAGE_SIZE = 24;

/**
 * The Browse grid: a shuffled feed of the Grail, loaded one page at a time.
 *
 * The server shuffles once per first page and hands back a cursor; following the cursor keeps
 * the same order, so scrolling never shows an item twice. Changing the tag filter starts a new
 * shuffle limited to the matching items.
 */
export class BrowseFeed {
  /** Items shown in the grid, in order. Replaced as a whole, never changed in place. */
  items = $state.raw([]);

  /** Where the next page starts, or null when there is no next page. */
  cursor = $state(null);
  hasMore = $state(false);

  loading = $state(false);
  loadingMore = $state(false);
  error = $state(null);

  /** True once a first page arrived, so switching tabs does not reshuffle. */
  loaded = $state(false);

  /** The tag filter: `{ tags: [...] }` (items with all of them) or `{ untagged: true }`. */
  filter = $state(getBrowseFilter());

  /** Tags with counts for the chips above the grid, or null before they load. */
  tagSummary = $state(null);

  /** True when scrolling to the bottom should load another page. */
  canLoadMore = $derived(this.hasMore && Boolean(this.cursor) && !this.loading && !this.loadingMore && !this.error);

  /** Cancels the request in flight when a newer one starts. */
  #request = null;
  #onUnauthorized;

  /**
   * @param {{ onUnauthorized: () => void }} options called when the session has expired
   */
  constructor({ onUnauthorized }) {
    this.#onUnauthorized = onUnauthorized;
  }

  /** Starts a fresh shuffle (with the current filter) and refreshes the tag chips. */
  loadFirstPage() {
    return this.#loadPage(null);
  }

  /** Adds the next page to the end of the grid. Does nothing while a page is loading. */
  loadNextPage() {
    if (!this.canLoadMore) {
      return Promise.resolve();
    }
    return this.#loadPage(this.cursor);
  }

  /**
   * Shows only items matching `filter`, in a new shuffle.
   * @param {{ tags: string[], untagged: boolean }} filter
   */
  setFilter(filter) {
    this.filter = filter;
    return this.loadFirstPage();
  }

  /** Forgets everything loaded, so nothing private stays in memory behind the unlock screen. */
  clear() {
    this.#request?.abort();
    this.#request = null;
    this.items = [];
    this.cursor = null;
    this.hasMore = false;
    this.loading = false;
    this.loadingMore = false;
    this.error = null;
    this.loaded = false;
    this.tagSummary = null;
  }

  async #loadPage(cursor) {
    const request = new AbortController();
    this.#request?.abort();
    this.#request = request;

    const isFirstPage = cursor === null;
    if (isFirstPage) {
      this.items = [];
      this.cursor = null;
      this.hasMore = false;
      this.error = null;
      this.loading = true;
      void this.#loadTagSummary();
    } else {
      this.loadingMore = true;
    }

    try {
      const payload = await fetchRandomBrowsePage(cursor, PAGE_SIZE, {
        signal: request.signal,
        filter: this.filter
      });
      this.#append(payload?.items || []);
      this.cursor = payload?.cursor || null;
      this.hasMore = Boolean(payload?.hasMore);
      this.loaded = true;
    } catch (error) {
      if (isAbortError(error)) {
        return;
      }
      if (isUnauthorizedError(error)) {
        this.#onUnauthorized();
        return;
      }
      console.error('Failed to load a browse page', error);
      this.error = error?.message || 'Could not load your Grail';
    } finally {
      // An older request that was cancelled must not switch off the newer one's spinner.
      if (this.#request === request) {
        this.loading = false;
        this.loadingMore = false;
      }
    }
  }

  /** Adds items to the grid, skipping any the grid already shows. */
  #append(rawItems) {
    const seen = new Set(this.items.map((item) => item.id));
    const fresh = normalizeMediaViews(rawItems).filter((item) => {
      if (seen.has(item.id)) {
        return false;
      }
      seen.add(item.id);
      return true;
    });
    this.items = this.items.concat(fresh);
  }

  async #loadTagSummary() {
    try {
      this.tagSummary = await fetchTagSummary();
    } catch (error) {
      if (!isAbortError(error)) {
        console.warn('Failed to load tags', error);
      }
    }
  }
}
