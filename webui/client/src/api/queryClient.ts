import { QueryClient } from '@tanstack/react-query';

/** The app's one query cache, shared with the event stream, which invalidates what the server changed. */
export const queryClient = new QueryClient();
