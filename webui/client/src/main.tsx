import { Access } from './app/Access';
import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { queryClient } from './api/queryClient';
import { App } from './app/App';
import { applyTheme, isDarkMode } from './app/theme';
import { initI18n } from './i18n/store';
import './ui/theme.css';
import './app/app.css';
import './app/mobile.css';

// Set the theme before the first paint, so a dark page does not flash light.
applyTheme(isDarkMode());

void initI18n();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Access>
        <App />
      </Access>
    </QueryClientProvider>
  </StrictMode>,
);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker
    .register(`${import.meta.env.BASE_URL}sw.js`)
    .catch((error: unknown) => console.warn('Offline page unavailable', error));
}
