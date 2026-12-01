<script>
  /**
   * @type {{
   *   apps: { packageName: string, label: string, icon?: string }[],
   *   loading: boolean,
   *   current: string | null | undefined,
   *   onChoose: (choice: { packageName: string | null, label: string }) => void,
   *   onCancel: () => void
   * }}
   */
  let { apps, loading, current, onChoose, onCancel } = $props();
</script>

<div class="dialog-backdrop" role="presentation" onclick={(event) => event.currentTarget === event.target && onCancel()}>
  <dialog open class="picker-sheet" aria-labelledby="picker-title">
    <p class="eyebrow">Choose files with</p>
    <h2 id="picker-title">Open with</h2>
    <p class="picker-copy">Your choice is remembered. Change it anytime under Choose files.</p>
    <ul class="picker-list">
      <li>
        <button type="button" class:current={current === null} onclick={() => onChoose({ packageName: null, label: 'Files' })}>
          <span class="picker-icon files-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>
          </span>
          <span class="picker-text"><strong>Files</strong><small>Android's file browser</small></span>
        </button>
      </li>
      {#each apps as app (app.packageName)}
        <li>
          <button type="button" class:current={current === app.packageName} onclick={() => onChoose({ packageName: app.packageName, label: app.label })}>
            {#if app.icon}
              <img class="picker-icon" src={`data:image/png;base64,${app.icon}`} alt="" />
            {:else}
              <span class="picker-icon" aria-hidden="true"></span>
            {/if}
            <span class="picker-text"><strong>{app.label}</strong></span>
          </button>
        </li>
      {/each}
      {#if loading}
        <li class="picker-loading">Looking for apps…</li>
      {/if}
    </ul>
    <button class="secondary-button" type="button" onclick={onCancel}>Cancel</button>
  </dialog>
</div>

<style>
  .dialog-backdrop {
    position: fixed;
    inset: 0;
    z-index: 20;
    display: grid;
    align-items: end;
    justify-items: center;
    padding: 1rem;
    background: rgba(18, 13, 10, 0.62);
    backdrop-filter: blur(8px);
  }

  .picker-sheet {
    position: static;
    display: grid;
    gap: 0.8rem;
    width: min(100%, 26rem);
    max-height: 80vh;
    margin: 0;
    padding: 1.2rem;
    overflow-y: auto;
    border: 1px solid rgba(255, 249, 243, 0.14);
    border-radius: 1.2rem;
    background: #241b17;
    color: #fff9f3;
    box-shadow: 0 24px 70px rgba(12, 8, 5, 0.42);
  }

  .picker-sheet h2 {
    margin: -0.45rem 0 0;
    font-family: var(--font-display);
    font-size: 1.55rem;
    line-height: 1;
  }

  .picker-copy {
    margin: 0;
    color: rgba(255, 249, 243, 0.7);
    font-size: 0.84rem;
    line-height: 1.45;
  }

  .picker-list {
    display: grid;
    gap: 0.4rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .picker-list button {
    display: flex;
    align-items: center;
    gap: 0.8rem;
    width: 100%;
    min-height: 3.4rem;
    padding: 0.5rem 0.75rem;
    border: 1px solid rgba(255, 249, 243, 0.12);
    border-radius: 0.9rem;
    background: rgba(255, 249, 243, 0.05);
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .picker-list button.current {
    border-color: rgba(255, 200, 150, 0.6);
    background: rgba(255, 200, 150, 0.12);
  }

  .picker-icon {
    flex: none;
    width: 2.3rem;
    height: 2.3rem;
    border-radius: 0.6rem;
  }

  .files-icon {
    display: grid;
    place-items: center;
    background: rgba(138, 180, 248, 0.2);
    color: #a8c7fa;
  }

  .files-icon svg {
    width: 1.3rem;
    height: 1.3rem;
    fill: none;
    stroke: currentColor;
    stroke-linejoin: round;
    stroke-width: 1.7;
  }

  .picker-text {
    display: grid;
    gap: 0.1rem;
  }

  .picker-text small {
    color: rgba(255, 249, 243, 0.6);
    font-size: 0.75rem;
  }

  .picker-loading {
    padding: 0.6rem 0.75rem;
    color: rgba(255, 249, 243, 0.6);
    font-size: 0.84rem;
  }
</style>
