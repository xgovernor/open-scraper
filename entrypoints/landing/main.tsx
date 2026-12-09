import React from 'react';
import { createRoot } from 'react-dom/client';
import { Landing } from './Landing';
import './style.css';

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Missing #root element');

createRoot(rootEl).render(
  <React.StrictMode>
    <Landing />
  </React.StrictMode>
);
