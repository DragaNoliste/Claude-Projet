import { StrictMode, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { Root } from './Root';

const root = createRoot(document.getElementById('root')!);
const show = (Screen: ComponentType) =>
  root.render(
    <StrictMode>
      <Screen />
    </StrictMode>,
  );

// "cloud" mode (npm run dev:cloud / build:cloud) is the Supabase version under construction. The normal build,
// served by the local server, does not include it.
if (import.meta.env.MODE === 'cloud') void import('./cloud/CloudRoot').then((m) => show(m.CloudRoot));
else show(Root);
