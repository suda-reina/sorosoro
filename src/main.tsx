import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Analytics } from '@vercel/analytics/react';
import App from './App';
import { stripUrlQuery } from './analytics';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    {/* Vercel Web Analytics (page views only). The query string is stripped
        before sending so invite codes in join links are never recorded.
        On non-Vercel hosting the script simply fails to load and the app
        is unaffected. */}
    <Analytics
      beforeSend={(event) => ({ ...event, url: stripUrlQuery(event.url) })}
    />
  </StrictMode>,
);
