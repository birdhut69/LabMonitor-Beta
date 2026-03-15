import React from 'react';
import ReactDOM from 'react-dom/client';
import { CssBaseline } from '@mui/material';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import ErrorBoundary from './components/ErrorBoundary';

// Enable mock backend for testing by uncommenting the line below
// localStorage.setItem('USE_MOCK_BACKEND', 'true');

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary errorMessage="LabMonitor encountered an unexpected error. Please refresh the page.">
      <CssBaseline />
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </ErrorBoundary>
  </React.StrictMode>
); 