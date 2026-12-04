// A Svelte action for infinite scroll: put it on an empty element under a list, and it calls
// `onNear` when that element comes within `margin` pixels of the screen.
//
//   <div use:nearViewport={{ enabled: feed.canLoadMore, onNear: () => feed.loadNextPage() }}></div>
//
// IntersectionObserver only reports changes. When a page of items is too short to push the
// element off screen, nothing would change and the next page would never load; so the action
// also checks the position itself whenever `enabled` turns back on (after each page arrives).

const DEFAULT_MARGIN_PX = 260;

/**
 * @param {HTMLElement} node
 * @param {{ enabled: boolean, onNear: () => void, margin?: number }} options
 */
export function nearViewport(node, options) {
  let current = options;

  const observer = new IntersectionObserver(
    ([entry]) => {
      if (entry?.isIntersecting && current.enabled) {
        current.onNear();
      }
    },
    { rootMargin: `${options.margin ?? DEFAULT_MARGIN_PX}px 0px` }
  );
  observer.observe(node);

  function checkPosition() {
    const margin = current.margin ?? DEFAULT_MARGIN_PX;
    if (current.enabled && node.getBoundingClientRect().top <= window.innerHeight + margin) {
      current.onNear();
    }
  }

  return {
    update(next) {
      current = next;
      checkPosition();
    },
    destroy() {
      observer.disconnect();
    }
  };
}
