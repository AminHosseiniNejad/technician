import './legacyStorage'; // first: settings saved as technician.* move to tagzon.*
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { installApi, isMock } from './api/client';
import { App } from './App';
import './styles.css';
import './theme-engineering.css';
import { applyTheme } from './theme';

applyTheme();

async function boot() {
  if (isMock) {
    // Loaded only in mock mode, so the demo data stays out of the production bundle.
    const { mockApi } = await import('./api/mock');
    installApi(mockApi);
  }
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void boot();
