import { useEffect } from 'react';

import { EventStream, eventsUrl } from './events';
import { refreshJobs, useJobs } from './jobs';
import { PRESETS_KEY } from './presets';
import { applyProjectEvent } from './projects';
import { queryClient } from './queryClient';

/** Keeps the stores that follow the server's events up to date while the app is mounted. */
export function useServerEvents(): void {
  useEffect(() => {
    const stream = new EventStream({ url: eventsUrl() });
    const unsubscribe = stream.subscribe((event) => {
      useJobs.getState().apply(event);
      if (event.type === 'presets.changed') {
        void queryClient.invalidateQueries({ queryKey: PRESETS_KEY });
        void queryClient.invalidateQueries({ queryKey: ['preset-config'] });
      }
      if (event.type === 'bambu.status' && (event.data as { patch?: { slots?: unknown } })?.patch?.slots)
        void queryClient.invalidateQueries({ queryKey: ['bambu-devices'] });
      applyProjectEvent(event.type, event.data);
    });
    const unsync = stream.onSync(() => {
      refreshJobs().catch(() => {
        // The server went away again; the next connection syncs.
      });
      // Events may have been missed while away.
      void queryClient.invalidateQueries();
    });
    stream.start();
    return () => {
      unsubscribe();
      unsync();
      stream.stop();
    };
  }, []);
}
