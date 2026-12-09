import React from 'react';
import { createRoot } from 'react-dom/client';
import { AllCommunityModule, ModuleRegistry } from 'ag-grid-community';
import './i18n';
import { App } from './App';
import './style.css';

ModuleRegistry.registerModules([AllCommunityModule]);

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Missing #root element');

createRoot(rootEl).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
