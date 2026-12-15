import { useSyncExternalStore } from 'react';

// Keep in sync with mobile.css.
export const compactQuery = '(max-width: 760px)';
function subscribe(change: () => void) {
  const media = matchMedia(compactQuery);
  media.addEventListener('change', change);
  return () => media.removeEventListener('change', change);
}
export function useCompact() {
  return useSyncExternalStore(subscribe, () => matchMedia(compactQuery).matches);
}
