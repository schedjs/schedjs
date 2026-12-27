import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../packages/registry/src/app.css';
import { AdminApp } from './AdminApp.js';
import { parseAppConfig, scrubTokenFromUrl } from './config.js';

const parsed = parseAppConfig(window.location.search);

// ?token= must not stay in browser history — scrub it before rendering.
if (new URLSearchParams(window.location.search).has('token')) {
  window.history.replaceState(null, '', scrubTokenFromUrl(window.location.href));
}

// Token only from ?token= (in memory; scrubbed from the URL). The legacy
// localStorage `sched-token` (Lit morda era) is deliberately NOT read: a stale
// key silently logged the browser in as `dev (no auth)` system admin instead of
// showing the sign-in form. Normal auth = cookie session from the login form.
const token = parsed.token;

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <AdminApp config={{ apiBase: parsed.apiBase, token, refreshMs: parsed.refreshMs, appBase: parsed.appBase }} />
    </StrictMode>,
  );
}
