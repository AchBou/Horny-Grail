<script module>
	// Sound stays as the user last set it, so unmuting once carries on to the next videos.
	const sound = $state({ muted: true });

	// Autoplay: photos stay for `seconds`, videos play to the end, then the next item shows.
	// The photo time is remembered between visits; autoplay itself stops when the viewer closes.
	const SECONDS_KEY = 'grail.autoplaySeconds';
	const AUTOPLAY_STEPS = [3, 5, 8, 12, 20];
	const autoplay = $state({ on: false, seconds: 5 });
</script>

<script>
	import { onMount } from 'svelte';
	import { fileUrlFor } from '$lib/media.js';

	/**
	 * Full-screen dark viewer for one item. ←/→ or a swipe move, Esc closes.
	 * @type {{
	 *   item: import('$lib/models/image.js').ImageItem,
	 *   hasPrev?: boolean,
	 *   hasNext?: boolean,
	 *   onPrev?: () => void,
	 *   onNext?: () => void,
	 *   onClose: () => void,
	 *   onTag?: (tag: string) => void,
	 *   label?: string,
	 *   nextLabel?: string
	 * }}
	 */
	let {
		item,
		hasPrev = false,
		hasNext = false,
		onPrev,
		onNext,
		onClose,
		onTag,
		label = '',
		nextLabel = 'Next'
	} = $props();

	let failed = $state(false);
	let imageReady = $state(false);
	let swipeStart = null;

	$effect(() => {
		item.id;
		failed = false;
		imageReady = false;
	});

	// Next item, or stop at the end of what there is to show.
	function advance() {
		if (hasNext) onNext?.();
		else autoplay.on = false;
	}

	// Photos wait until they have loaded so a slow one still gets its full time; a file that
	// fails to load is skipped quickly.
	$effect(() => {
		if (!autoplay.on) return;
		let delay = null;
		if (failed) delay = 1500;
		else if (item.kind !== 'video' && imageReady) delay = autoplay.seconds * 1000;
		if (delay === null) return;
		const timer = setTimeout(advance, delay);
		return () => clearTimeout(timer);
	});

	function toggleAutoplay() {
		autoplay.on = !autoplay.on;
	}

	function nextSeconds() {
		const at = AUTOPLAY_STEPS.indexOf(autoplay.seconds);
		autoplay.seconds = AUTOPLAY_STEPS[(at + 1) % AUTOPLAY_STEPS.length];
		try {
			localStorage.setItem(SECONDS_KEY, String(autoplay.seconds));
		} catch {
			// Private windows may refuse storage; the choice just lasts this visit.
		}
	}

	function onKeydown(event) {
		if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			onClose();
		} else if (event.key === 'ArrowRight' && hasNext) {
			event.preventDefault();
			onNext?.();
		} else if (event.key === 'ArrowLeft' && hasPrev) {
			event.preventDefault();
			onPrev?.();
		} else if ((event.key === 'p' || event.key === 'P') && onNext) {
			event.preventDefault();
			toggleAutoplay();
		}
	}

	function onPointerDown(event) {
		if (event.pointerType === 'mouse') return;
		swipeStart = { x: event.clientX, y: event.clientY };
	}

	function onPointerUp(event) {
		if (!swipeStart) return;
		const dx = event.clientX - swipeStart.x;
		const dy = event.clientY - swipeStart.y;
		swipeStart = null;
		if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
		if (dx < 0 && hasNext) onNext?.();
		if (dx > 0 && hasPrev) onPrev?.();
	}

	onMount(() => {
		const previous = document.body.style.overflow;
		document.body.style.overflow = 'hidden';
		try {
			const saved = Number(localStorage.getItem(SECONDS_KEY));
			if (AUTOPLAY_STEPS.includes(saved)) autoplay.seconds = saved;
		} catch {
			// Keep the default.
		}
		return () => {
			document.body.style.overflow = previous;
			autoplay.on = false;
		};
	});
</script>

<svelte:window onkeydown={onKeydown} />

<div class="viewer" role="dialog" aria-modal="true" aria-label="Viewer">
	<div class="stage" role="presentation" onpointerdown={onPointerDown} onpointerup={onPointerUp} onpointercancel={() => (swipeStart = null)}>
		{#key item.id}
			{#if failed}
				<p class="failed">This file could not be loaded.</p>
			{:else if item.kind === 'video'}
				<!-- svelte-ignore a11y_media_has_caption -->
				<video
					class="media"
					src={fileUrlFor(item)}
					controls
					autoplay
					loop={!autoplay.on}
					playsinline
					bind:muted={sound.muted}
					onended={() => autoplay.on && advance()}
					onerror={() => (failed = true)}
				></video>
			{:else}
				<img
					class="media"
					src={fileUrlFor(item)}
					alt=""
					onload={() => (imageReady = true)}
					onerror={() => (failed = true)}
				/>
			{/if}
		{/key}
	</div>

	{#if autoplay.on && imageReady && !failed && item.kind !== 'video'}
		{#key `${item.id}-${autoplay.seconds}`}
			<div class="autoplay-progress" style={`animation-duration: ${autoplay.seconds}s`} aria-hidden="true"></div>
		{/key}
	{/if}

	<div class="top-bar">
		{#if label}<span class="label">{label}</span>{/if}
		{#if onNext}
			{#if autoplay.on}
				<button
					type="button"
					class="pill"
					onclick={nextSeconds}
					title="Time per photo; videos play to the end"
					aria-label={`Photo time ${autoplay.seconds} seconds, change`}
				>{autoplay.seconds}s</button>
			{/if}
			<button
				type="button"
				class="round"
				class:active={autoplay.on}
				onclick={toggleAutoplay}
				title={autoplay.on ? 'Stop autoplay (P)' : 'Autoplay (P)'}
				aria-label={autoplay.on ? 'Stop autoplay' : 'Autoplay'}
				aria-pressed={autoplay.on}
			>
				{#if autoplay.on}
					<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6v12M15 6v12" /></svg>
				{:else}
					<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l11 7-11 7z" /></svg>
				{/if}
			</button>
		{/if}
		<button type="button" class="round" onclick={onClose} title="Close (Esc)" aria-label="Close">
			<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
		</button>
	</div>

	{#if onPrev}
		<button type="button" class="nav prev" onclick={onPrev} disabled={!hasPrev} title="Previous (←)" aria-label="Previous">
			<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
		</button>
	{/if}
	{#if onNext}
		<button type="button" class="nav next" onclick={onNext} disabled={!hasNext} title="{nextLabel} (→)" aria-label={nextLabel}>
			<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
		</button>
	{/if}

	{#if item.tags.length > 0}
		<nav class="tags" aria-label="Tags">
			{#each item.tags as tag (tag)}
				{#if onTag}
					<button type="button" class="tag" onclick={() => onTag(tag)}>{tag}</button>
				{:else}
					<a class="tag" href={`/browse?tags=${encodeURIComponent(tag)}`}>{tag}</a>
				{/if}
			{/each}
		</nav>
	{/if}
</div>

<style>
	.viewer {
		position: fixed;
		inset: 0;
		z-index: 100;
		background: #0b0d10;
		color: #f3f4f6;
	}

	.stage {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		touch-action: pan-y;
	}

	.media {
		max-width: 100%;
		max-height: 100%;
		object-fit: contain;
		display: block;
	}

	.failed {
		color: #9ca3af;
	}

	.top-bar {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 10px;
		padding: 12px;
		pointer-events: none;
	}

	.top-bar > * {
		pointer-events: auto;
	}

	.label {
		margin-right: auto;
		padding: 6px 12px;
		border-radius: 999px;
		background: rgba(0, 0, 0, 0.55);
		font-size: 0.85rem;
		font-weight: 600;
	}

	button {
		font: inherit;
		cursor: pointer;
	}

	svg {
		width: 22px;
		height: 22px;
		fill: none;
		stroke: currentColor;
		stroke-width: 2;
		stroke-linecap: round;
		stroke-linejoin: round;
	}

	.round,
	.nav {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border: none;
		color: #f3f4f6;
		background: rgba(0, 0, 0, 0.55);
	}

	.round {
		width: 44px;
		height: 44px;
		border-radius: 50%;
	}

	.nav {
		position: absolute;
		top: 50%;
		transform: translateY(-50%);
		width: 48px;
		height: 72px;
		border-radius: 12px;
	}

	.pill {
		height: 36px;
		padding: 0 14px;
		border: none;
		border-radius: 999px;
		background: rgba(0, 0, 0, 0.55);
		color: #f3f4f6;
		font-size: 0.85rem;
		font-weight: 700;
	}

	.round.active {
		background: rgba(231, 76, 60, 0.85);
	}

	.autoplay-progress {
		position: absolute;
		top: 0;
		left: 0;
		height: 3px;
		width: 100%;
		background: rgba(231, 76, 60, 0.9);
		transform-origin: left;
		animation-name: autoplay-fill;
		animation-timing-function: linear;
		animation-fill-mode: both;
		z-index: 1;
	}

	@keyframes autoplay-fill {
		from {
			transform: scaleX(0);
		}
		to {
			transform: scaleX(1);
		}
	}

	.pill:hover,
	.round:hover,
	.nav:hover:not(:disabled) {
		background: rgba(255, 255, 255, 0.2);
	}

	.nav:disabled {
		opacity: 0.2;
		cursor: default;
	}

	.prev {
		left: 12px;
	}

	.next {
		right: 12px;
	}

	.tags {
		position: absolute;
		left: 50%;
		bottom: 70px;
		transform: translateX(-50%);
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 6px;
		max-width: calc(100% - 140px);
		pointer-events: none;
	}

	.tag {
		pointer-events: auto;
		padding: 5px 12px;
		border: 1px solid rgba(255, 255, 255, 0.25);
		border-radius: 999px;
		background: rgba(0, 0, 0, 0.55);
		color: #f3f4f6;
		font-size: 0.82rem;
		font-weight: 600;
		text-decoration: none;
	}

	.tag:hover {
		background: rgba(231, 76, 60, 0.85);
		border-color: transparent;
	}

	/* Phones: swipe instead of side buttons, which would cover the picture. */
	@media (hover: none) and (max-width: 768px) {
		.nav {
			display: none;
		}

		.tags {
			max-width: calc(100% - 24px);
		}
	}
</style>
