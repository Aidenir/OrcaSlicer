import { useEffect } from 'react';

import { EventStream, eventsUrl } from './events';
import { refreshJobs, useJobs } from './jobs';

/** Keeps the stores that follow the server's events up to date while the app is mounted. */
export function useServerEvents(): void {
  useEffect(() => {
    const stream = new EventStream({ url: eventsUrl() });
    const unsubscribe = stream.subscribe((event) => useJobs.getState().apply(event));
    const unsync = stream.onSync(() => {
      refreshJobs().catch(() => {
        // The server went away again; the next connection syncs.
      });
    });
    stream.start();
    return () => {
      unsubscribe();
      unsync();
      stream.stop();
    };
  }, []);
}
