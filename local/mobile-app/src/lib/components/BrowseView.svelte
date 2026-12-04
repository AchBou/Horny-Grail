<script>
  import { nearViewport } from '$lib/actions/nearViewport.js';

  /**
   * The Browse tab: tag chips over a 3-column grid that loads more as you scroll.
   * @type {{
   *   loading: boolean,
   *   error: string | null,
   *   items: any[],
   *   loadingMore: boolean,
   *   hasMore: boolean,
   *   canLoadMore: boolean,
   *   tagSummary?: { tags: { tag: string, count: number }[], total: number, untagged: number } | null,
   *   filter: { tags: string[], untagged: boolean },
   *   onLoadMore: () => void,
   *   onToggleTag: (tag: string) => void,
   *   onShowAll: () => void,
   *   onShowUntagged: () => void,
   *   onRefresh: () => void,
   *   onOpen: (index: number) => void,
   *   onAdd: () => void
   * }}
   */
  let {
    loading, error, items, loadingMore, hasMore, canLoadMore, tagSummary = null, filter,
    onLoadMore, onToggleTag, onShowAll, onShowUntagged, onRefresh, onOpen, onAdd
  } = $props();

  const isFiltered = $derived(filter.untagged || filter.tags.length > 0);
</script>

<div class="browse-bar">
  <button class="shuffle-button" type="button" onclick={onRefresh} aria-label="Shuffle" title="Shuffle">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 4h4v4M4 20 20 4M20 16v4h-4M15 15l5 5M4 4l5 5" /></svg>
  </button>
{#if tagSummary && (tagSummary.tags.length > 0 || isFiltered)}
  <nav class="tag-bar" aria-label="Filter by tag">
    <button class="tag-chip" class:selected={!isFiltered} type="button" aria-pressed={!isFiltered} onclick={onShowAll}>
      All <span class="tag-count">{tagSummary.total}</span>
    </button>
    {#if tagSummary.untagged > 0 || filter.untagged}
      <button class="tag-chip dashed" class:selected={filter.untagged} type="button" aria-pressed={filter.untagged} onclick={onShowUntagged}>
        Untagged <span class="tag-count">{tagSummary.untagged}</span>
      </button>
    {/if}
    {#each tagSummary.tags as entry (entry.tag)}
      {@const selected = filter.tags.includes(entry.tag)}
      <button class="tag-chip" class:selected type="button" aria-pressed={selected} onclick={() => onToggleTag(entry.tag)}>
        {entry.tag} <span class="tag-count">{entry.count}</span>
      </button>
    {/each}
  </nav>
{/if}
</div>

{#if loading}
  <section class="gallery-grid skeleton-grid" aria-label="Loading gallery">
    {#each Array(8) as _}
      <div class="skeleton-card"></div>
    {/each}
  </section>
{:else if error}
  <section class="empty-state">
    <h2>Could not load the gallery.</h2>
    <p>{error}</p>
    <button class="primary-button" type="button" onclick={onRefresh}>Try Again</button>
  </section>
{:else if items.length === 0 && isFiltered}
  <section class="empty-state">
    <h2>{filter.untagged ? 'Everything is tagged.' : 'Nothing has all of these tags.'}</h2>
    <button class="primary-button" type="button" onclick={onShowAll}>Show everything</button>
  </section>
{:else if items.length === 0}
  <section class="empty-state">
    <h2>Your Grail is empty.</h2>
    <p>Add a few files from your phone and they will appear here.</p>
    <button class="primary-button" type="button" onclick={onAdd}>
      Add Media
    </button>
  </section>
{:else}
  <section class="gallery-grid" aria-label="Randomized gallery">
    {#each items as item, index (item.id)}
      <button class="gallery-card" type="button" data-id={item.id} onclick={() => onOpen(index)}>
        <img src={item.thumbnailUrl} alt={item.kind === 'video' ? 'Video thumbnail' : 'Image thumbnail'} loading="lazy" />
        {#if item.kind === 'video'}
          <span class="video-badge" aria-label="Video">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" /></svg>
          </span>
        {/if}
      </button>
    {/each}
  </section>

  {#if loadingMore}
    <p class="footer-note">Loading more...</p>
  {:else if !hasMore}
    <p class="footer-note">End of this mix.</p>
  {/if}

  <div use:nearViewport={{ enabled: canLoadMore, onNear: onLoadMore }} class="scroll-sentinel" aria-hidden="true"></div>
{/if}

<style>
  .footer-note,
  .empty-state p {
    color: var(--text-body);
    line-height: 1.38;
    font-size: 0.98rem;
  }


  .gallery-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 3px;
    margin-inline: -0.6rem;
  }

  .gallery-card,
  .skeleton-card {
    position: relative;
    overflow: hidden;
    border-radius: 4px;
    background: #2b231e;
  }

  .gallery-card {
    display: block;
    width: 100%;
    border: 0;
    padding: 0;
    cursor: pointer;
  }

  .gallery-card img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }





  .gallery-card,
  .skeleton-card {
    aspect-ratio: 4 / 5;
  }

  .gallery-card {
    text-decoration: none;
  }

  .gallery-card:active img {
    transform: scale(0.985);
  }

  .gallery-card img {
    transition: transform 160ms ease;
  }

  .skeleton-grid {
    pointer-events: none;
  }

  .skeleton-card {
    background: linear-gradient(110deg, rgba(255, 255, 255, 0.4), rgba(255, 255, 255, 0.88), rgba(255, 255, 255, 0.4));
    background-size: 220% 100%;
    animation: shimmer 1.4s linear infinite;
  }

  .empty-state {
    display: grid;
    place-items: center;
    gap: 0.7rem;
    min-height: 14rem;
    padding: 1.7rem 1rem;
    border-radius: 1.25rem;
    background: rgba(255, 255, 255, 0.7);
    text-align: center;
    border: 1px solid var(--stroke-soft);
  }

  .footer-note {
    text-align: center;
  }

  .browse-bar {
    position: sticky;
    top: var(--app-bar-height, 0px);
    z-index: 4;
    display: flex;
    align-items: center;
    gap: 0.4rem;
    margin: 0 -1rem;
    padding: 0.35rem 1rem 0.45rem;
    background: rgba(243, 238, 230, 0.92);
    backdrop-filter: blur(12px);
  }

  .shuffle-button {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 2.3rem;
    height: 2.3rem;
    border: 1px solid var(--stroke-strong);
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.7);
    color: #33261f;
    cursor: pointer;
  }

  .shuffle-button svg,
  .video-badge svg {
    width: 1.05rem;
    height: 1.05rem;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .video-badge {
    position: absolute;
    top: 0.3rem;
    left: 0.3rem;
    display: inline-flex;
    padding: 0.2rem;
    border-radius: 999px;
    background: rgba(0, 0, 0, 0.6);
    color: white;
  }

  .video-badge svg {
    width: 0.8rem;
    height: 0.8rem;
    fill: currentColor;
    stroke: none;
  }

  .tag-bar {
    display: flex;
    min-width: 0;
    gap: 0.4rem;
    overflow-x: auto;
    padding: 0.1rem 0.05rem;
    scrollbar-width: none;
  }

  .tag-chip {
    flex: 0 0 auto;
    padding: 0.42rem 0.75rem;
    font: inherit;
    font-size: 0.82rem;
    font-weight: 600;
    color: inherit;
    background: rgba(255, 255, 255, 0.65);
    border: 1px solid var(--stroke-soft);
    border-radius: 999px;
    cursor: pointer;
    white-space: nowrap;
  }

  .tag-chip.dashed:not(.selected) {
    border-style: dashed;
  }

  .tag-chip.selected {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }

  .tag-count {
    margin-left: 0.15rem;
    font-weight: 500;
    opacity: 0.7;
  }

  .scroll-sentinel {
    width: 100%;
    height: 1px;
  }

  @media (min-width: 720px) {

    .gallery-grid {
      grid-template-columns: repeat(5, minmax(0, 1fr));
    }
}

  @keyframes shimmer {
    to {
      background-position: -220% 0;
    }
  }
</style>
