<script>
  // The phone app's only page. It puts the pieces together:
  //
  //   VaultSession  unlock screen, and locking again after the app was away   (lib/stores)
  //   BrowseFeed    the shuffled grid on the Browse tab                        (lib/stores)
  //   UploadQueue   the upload list on the Add tab                             (lib/stores)
  //   PickerChoice  which Android app "Choose files" opens                     (lib/stores)
  //   MediaViewer   full-screen viewer over either tab
  //
  // State and its rules live in the stores; this file decides what is on screen and connects
  // buttons to store methods.
  import { onDestroy, onMount, tick } from 'svelte';
  import { page } from '$app/state';
  import { pushState, replaceState } from '$app/navigation';
  import BrowseView from '$lib/components/BrowseView.svelte';
  import DeleteAllDialog from '$lib/components/DeleteAllDialog.svelte';
  import MediaViewer from '$lib/components/MediaViewer.svelte';
  import PickerAppSheet from '$lib/components/PickerAppSheet.svelte';
  import ReadAccessGate from '$lib/components/ReadAccessGate.svelte';
  import UploadView from '$lib/components/UploadView.svelte';
  import { fetchItemById, isUnauthorizedError } from '$lib/mobile/api.js';
  import { allowNextBackground, onAppLock, startAppLock } from '$lib/mobile/appLock.js';
  import { setBrowseFilter, toggleBrowseTag } from '$lib/mobile/browseFilter.js';
  import { createMediaView } from '$lib/mobile/items.js';
  import { pickNativeMedia } from '$lib/mobile/media.js';
  import { BrowseFeed } from '$lib/stores/browseFeed.svelte.js';
  import { PickerChoice } from '$lib/stores/pickerChoice.svelte.js';
  import { UploadQueue } from '$lib/stores/uploadQueue.svelte.js';
  import { VaultSession } from '$lib/stores/vaultSession.svelte.js';

  const ACCEPTED_TYPES = '.jpg,.jpeg,.png,.gif,.webp,.bmp,.tif,.tiff,.webm,.mp4,image/*,video/webm,video/mp4';
  const EXPIRED_MESSAGE = 'Your access session expired. Enter the code again.';

  // ---- 1. State ----

  const session = new VaultSession({
    onUnlock: () => {
      if (!browse.loaded) browse.loadFirstPage();
      uploads.process(); // uploads paused while the vault was locked
    },
    onLock: () => browse.clear()
  });
  const browse = new BrowseFeed({ onUnauthorized: () => session.lock(EXPIRED_MESSAGE) });
  const uploads = new UploadQueue({ canProcess: () => session.unlocked });
  const picker = new PickerChoice();

  /** Which tab is open: 'browse' (the app opens here) or 'upload' (Add). */
  let tab = $state('browse');
  let showDeleteAllDialog = $state(false);
  let fileInput;

  // ---- 2. The viewer ----
  //
  // The viewer opens through shallow routing (pushState), so the phone's Back button closes it
  // and the grid keeps its filter, order and scroll position. On Browse it moves through the
  // grid; on Add it shows the one uploaded item that was opened.

  /** The uploaded item opened from the Add tab, loaded from the server. */
  let openedUpload = $state(null);
  /** The last item shown, so closing the viewer can scroll the grid back to it. */
  let lastViewedId = null;

  const viewerId = $derived(page.state.viewerId ?? null);
  const gridIndex = $derived(viewerId && tab === 'browse' ? browse.items.findIndex((item) => item.id === viewerId) : -1);
  const viewerItem = $derived.by(() => {
    if (!viewerId || !session.unlocked) return null;
    if (tab === 'browse') return browse.items[gridIndex] ?? null;
    return openedUpload?.id === viewerId ? openedUpload : null;
  });

  function openFromGrid(index) {
    const item = browse.items[index];
    if (!item) return;
    lastViewedId = item.id;
    pushState('', { viewerId: item.id });
  }

  async function openFromUploads(id) {
    try {
      const item = createMediaView(await fetchItemById(id));
      if (!item) return;
      openedUpload = item;
      pushState('', { viewerId: id });
    } catch (error) {
      if (isUnauthorizedError(error)) {
        session.lock(EXPIRED_MESSAGE);
        return;
      }
      console.error('Could not open the uploaded item', error);
    }
  }

  /** Moves through the grid, loading the next page a few items before the end. */
  async function stepInGrid(delta) {
    const next = gridIndex + delta;
    if (next < 0) return;
    if (next >= browse.items.length - 4) {
      const loading = browse.loadNextPage();
      if (next >= browse.items.length) await loading;
    }
    const item = browse.items[next];
    if (!item) return;
    lastViewedId = item.id;
    replaceState('', { viewerId: item.id });
  }

  function closeViewer() {
    history.back();
  }

  /** A tag tapped in the viewer: close it and show Browse filtered by that tag. */
  function filterByTag(tag) {
    lastViewedId = null;
    replaceState('', {});
    tab = 'browse';
    window.scrollTo({ top: 0 });
    browse.setFilter(setBrowseFilter({ tags: [tag] }));
  }

  // After the viewer closes, bring the last item shown back into view in the grid.
  $effect(() => {
    if (viewerItem || !lastViewedId) return;
    const id = lastViewedId;
    lastViewedId = null;
    tick().then(() => document.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' }));
  });

  // ---- 3. Tabs and picking files ----

  function showBrowse() {
    tab = 'browse';
    if (session.unlocked && !browse.loaded && !browse.loading) {
      browse.loadFirstPage();
    }
  }

  function reshuffle() {
    tab = 'browse';
    browse.loadFirstPage();
  }

  /**
   * Opens the app chosen to pick files with (asking first, the first time), or the browser
   * file input when not running in the Android app.
   */
  async function pickFiles() {
    if (picker.needsChoice) {
      picker.openSheet();
      return;
    }

    try {
      const files = await pickNativeMedia(picker.current?.packageName ?? null); // null off-device
      if (files !== null) {
        if (files.length > 0) uploads.addFiles(files);
        return;
      }
    } catch (error) {
      console.error('The native media picker failed', error);
      if (picker.current?.packageName) {
        // The chosen app is gone or refused: ask again instead of quietly using another one.
        picker.forget();
        picker.openSheet();
        return;
      }
    }

    allowNextBackground(); // the file chooser sends the app to the background; do not lock
    fileInput?.click();
  }

  function onPickerChosen(choice) {
    picker.choose(choice);
    pickFiles();
  }

  function onFileInputChange(event) {
    const files = event.currentTarget?.files;
    if (!files?.length) return;
    uploads.addFiles(files);
    event.currentTarget.value = '';
  }

  async function confirmDeleteAll() {
    showDeleteAllDialog = false;
    await uploads.deleteAllFromPhone();
  }

  // ---- 4. Start and stop ----

  onMount(() => {
    startAppLock();
    const stopListeningForLock = onAppLock(() => {
      session.lock('Locked after you left the app. Enter the code to continue.');
    });

    if (session.unlocked) {
      browse.loadFirstPage();
    }

    uploads.restore().then((hadInterruptedUploads) => {
      if (hadInterruptedUploads) tab = 'upload'; // show the uploads picking up again
    });

    return stopListeningForLock;
  });

  onDestroy(() => {
    browse.clear();
    uploads.destroy();
  });
</script>

<svelte:head>
  <title>HornyGrail</title>
  <meta name="description" content="Private HornyGrail mobile gallery for browsing and uploading media." />
</svelte:head>

<div class="page">
  <header class="app-bar">
    <div class="app-bar-brand">
      <img class="app-logo" src="/brand/horny-grail-mobile.svg" alt="" width="36" height="36" />
      <h1>HornyGrail</h1>
    </div>

    {#if session.unlocked}
      <nav class="mode-tabs" aria-label="Choose a view">
        <button type="button" class:active={tab === 'browse'} aria-pressed={tab === 'browse'} onclick={showBrowse}>Browse</button>
        <button type="button" class:active={tab === 'upload'} aria-pressed={tab === 'upload'} onclick={() => (tab = 'upload')}>
          Add
          {#if uploads.activeCount > 0}
            <span class="tab-badge">{uploads.activeCount}</span>
          {:else if uploads.deletableItems.length > 0}
            <span class="tab-badge warm">{uploads.deletableItems.length}</span>
          {/if}
        </button>
      </nav>
    {/if}
  </header>

  <main class="shell">
    {#if !session.unlocked}
      <ReadAccessGate
        bind:code={session.code}
        busy={session.submitting}
        error={session.error}
        title="Unlock HornyGrail"
        copy="Enter the shared access code before browsing or opening saved media on this device."
        submitLabel="Unlock"
        onSubmit={() => session.unlock()}
      />
    {:else if tab === 'upload'}
      <div class="vault-view">
        <UploadView
          items={uploads.items}
          activeCount={uploads.activeCount}
          finishedCount={uploads.finishedCount}
          failedCount={uploads.failedCount}
          summary={uploads.summary}
          progress={uploads.progress}
          deletableCount={uploads.deletableItems.length}
          copiedLocalId={uploads.copiedLocalId}
          bind:showQueue={uploads.showList}
          onPick={pickFiles}
          phoneNotice={uploads.phoneNotice}
          pickerLabel={picker.label}
          onChangePicker={() => picker.openSheet()}
          onBack={showBrowse}
          onRequestDeleteAll={() => (showDeleteAllDialog = uploads.deletableItems.length > 0)}
          onCopyName={(item) => uploads.copyName(item)}
          onOpen={openFromUploads}
          onCancel={(localId) => uploads.cancel(localId)}
          onRetry={(localId) => uploads.retry(localId)}
          onDeleteFromPhone={(localId) => uploads.deleteFromPhone(localId)}
          onRemove={(localId) => uploads.remove(localId)}
        />
      </div>
    {:else}
      <div class="vault-view">
        <BrowseView
          loading={browse.loading}
          error={browse.error}
          items={browse.items}
          loadingMore={browse.loadingMore}
          hasMore={browse.hasMore}
          canLoadMore={browse.canLoadMore}
          tagSummary={browse.tagSummary}
          filter={browse.filter}
          onLoadMore={() => browse.loadNextPage()}
          onToggleTag={(tag) => browse.setFilter(toggleBrowseTag(tag))}
          onShowAll={() => browse.setFilter(setBrowseFilter({}))}
          onShowUntagged={() => browse.setFilter(setBrowseFilter({ untagged: true }))}
          onRefresh={reshuffle}
          onOpen={openFromGrid}
          onAdd={() => { tab = 'upload'; pickFiles(); }}
        />
      </div>
    {/if}
  </main>

  {#if viewerItem}
    <!-- From the Add tab there is one item, so no position and no ‹ ›. -->
    <MediaViewer
      item={viewerItem}
      position={tab === 'browse' ? `${gridIndex + 1} / ${browse.items.length}${browse.hasMore ? '+' : ''}` : ''}
      hasPrev={tab === 'browse' && gridIndex > 0}
      hasNext={tab === 'browse' && (gridIndex < browse.items.length - 1 || browse.hasMore)}
      onPrev={() => stepInGrid(-1)}
      onNext={() => stepInGrid(1)}
      onClose={closeViewer}
      onTag={filterByTag}
    />
  {/if}

  {#if showDeleteAllDialog}
    <div class="vault-view">
      <DeleteAllDialog
        count={uploads.deletableItems.length}
        onCancel={() => (showDeleteAllDialog = false)}
        onConfirm={confirmDeleteAll}
      />
    </div>
  {/if}

  {#if picker.sheetOpen}
    <div class="vault-view">
      <PickerAppSheet
        apps={picker.apps}
        loading={picker.appsLoading}
        current={picker.current?.packageName}
        onChoose={onPickerChosen}
        onCancel={() => (picker.sheetOpen = false)}
      />
    </div>
  {/if}

  <input
    bind:this={fileInput}
    class="hidden-input"
    type="file"
    accept={ACCEPTED_TYPES}
    multiple
    onchange={onFileInputChange}
  />
</div>

<style>
  .page {
    position: relative;
    isolation: isolate;
    min-height: 100dvh;
    padding-bottom: calc(1.5rem + env(safe-area-inset-bottom, 0px));
    background:
      radial-gradient(circle at 12% 0%, rgba(213, 102, 42, 0.12), transparent 28%),
      radial-gradient(circle at 90% 10%, rgba(29, 122, 109, 0.14), transparent 24%),
      linear-gradient(180deg, #f7f2ea 0%, #f3eee6 42%, #efe8de 100%);
  }

  .app-bar,
  .shell {
    width: min(68rem, 100%);
    margin: 0 auto;
  }

  .app-bar {
    position: sticky;
    top: 0;
    z-index: 5;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: calc(0.5rem + env(safe-area-inset-top, 0px)) 1rem 0.5rem;
    backdrop-filter: blur(14px);
    background: rgba(243, 238, 230, 0.72);
    border-bottom: 1px solid rgba(40, 29, 22, 0.05);
  }

  .app-bar-brand {
    display: flex;
    align-items: center;
    gap: 0.72rem;
    min-width: 0;
  }

  .app-logo {
    width: 2.25rem;
    height: 2.25rem;
    flex: 0 0 auto;
    filter: drop-shadow(0 7px 14px rgba(40, 29, 22, 0.12));
  }

  .app-bar h1 {
    margin: 0;
    font-family: var(--font-display);
    font-size: 1.35rem;
    font-weight: 700;
    line-height: 1;
    letter-spacing: -0.03em;
    white-space: nowrap;
  }

  .mode-tabs {
    display: flex;
    gap: 0.2rem;
    padding: 0.2rem;
    border-radius: 999px;
    background: rgba(40, 29, 22, 0.07);
  }

  .mode-tabs button {
    position: relative;
    min-height: 2.3rem;
    padding: 0 1rem;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: #5b4b40;
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }

  .mode-tabs button.active {
    background: #fffdf9;
    color: var(--text-strong);
    box-shadow: 0 2px 8px rgba(40, 29, 22, 0.1);
  }

  .tab-badge {
    margin-left: 0.3rem;
    padding: 0.05rem 0.4rem;
    border-radius: 999px;
    background: var(--accent);
    color: white;
    font-size: 0.72rem;
  }

  .tab-badge.warm {
    background: var(--accent-warm);
  }

  .shell {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 0.85rem;
    padding: 0 1rem 1.75rem;
  }

  .hidden-input {
    display: none;
  }

  @media (min-width: 720px) {
    .app-bar {
      padding: calc(1.1rem + env(safe-area-inset-top, 0px)) 1.5rem 0.9rem;
    }

    .shell {
      padding: 0 1.5rem 2.6rem;
    }
  }
</style>
