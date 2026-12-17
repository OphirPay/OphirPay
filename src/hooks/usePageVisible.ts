import { useEffect, useState } from 'react';

/**
 * Returns whether the current page/tab is visible.
 *
 * SSR-safe: defaults to `true` when `document` is unavailable.
 * Subscribes to the `visibilitychange` event and cleans up on unmount.
 */
export function usePageVisible(): boolean {
  const [isVisible, setIsVisible] = useState<boolean>(() => {
    if (typeof document === 'undefined') return true;
    return document.visibilityState === 'visible';
  });

  useEffect(() => {
    if (typeof document === 'undefined') return;

    const handleVisibilityChange = () => {
      setIsVisible(document.visibilityState === 'visible');
    };

    // Sync in case visibility changed between initial render and effect mount.
    handleVisibilityChange();

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  return isVisible;
}

export default usePageVisible;