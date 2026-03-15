import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider, useAuth } from '../../contexts/AuthContext';

// Mock dependencies
vi.mock('../../utils/errorHandling', () => ({
  logError: vi.fn(),
}));
vi.mock('../../utils/fetchWithAuth', () => ({
  fetchWithAuth: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock('../../services/tokenStore', () => {
  let _token = null;
  return {
    default: {
      getToken: vi.fn(() => _token),
      setToken: vi.fn((t) => { _token = t; }),
      clearToken: vi.fn(() => { _token = null; }),
    },
  };
});

import tokenStore from '../../services/tokenStore';

// Helper to build a fake JWT with a given payload
function fakeJwt(payload) {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = btoa(JSON.stringify(payload));
  return `${header}.${body}.fakesig`;
}

// Consumer component that exposes auth context values for testing
function AuthConsumer() {
  const auth = useAuth();
  return (
    <div>
      <span data-testid="authenticated">{String(auth.isAuthenticated)}</span>
      <span data-testid="role">{auth.role}</span>
      <span data-testid="username">{auth.user?.username || ''}</span>
      <button onClick={auth.logout}>Logout</button>
      <button onClick={() => auth.changeRole('teacher')}>ChangeRole</button>
    </div>
  );
}

function renderWithAuth(token = null) {
  // Set up token before rendering
  if (token) {
    tokenStore.getToken.mockReturnValue(token);
    localStorage.setItem('user', JSON.stringify({ username: 'admin' }));
  } else {
    tokenStore.getToken.mockReturnValue(null);
    localStorage.removeItem('user');
  }

  return render(
    <MemoryRouter>
      <AuthProvider>
        <AuthConsumer />
      </AuthProvider>
    </MemoryRouter>
  );
}

describe('AuthContext', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    tokenStore.clearToken();
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('starts unauthenticated when no stored token', () => {
    renderWithAuth();
    expect(screen.getByTestId('authenticated').textContent).toBe('false');
    expect(screen.getByTestId('role').textContent).toBe('assistant');
  });

  it('initializes authenticated from stored token and user', () => {
    const jwt = fakeJwt({ role: 'admin', username: 'admin' });
    renderWithAuth(jwt);
    expect(screen.getByTestId('authenticated').textContent).toBe('true');
    expect(screen.getByTestId('role').textContent).toBe('admin');
  });

  it('derives role from JWT payload, not localStorage', () => {
    const jwt = fakeJwt({ role: 'superadmin' });
    localStorage.setItem('role', 'assistant'); // stale value
    renderWithAuth(jwt);
    expect(screen.getByTestId('role').textContent).toBe('superadmin');
  });

  it('defaults role to assistant when JWT has no role', () => {
    const jwt = fakeJwt({ username: 'noRole' });
    renderWithAuth(jwt);
    expect(screen.getByTestId('role').textContent).toBe('assistant');
  });

  it('clears state and navigates on logout', async () => {
    const jwt = fakeJwt({ role: 'admin' });
    renderWithAuth(jwt);
    expect(screen.getByTestId('authenticated').textContent).toBe('true');

    await act(async () => {
      screen.getByText('Logout').click();
    });

    await waitFor(() => {
      expect(screen.getByTestId('authenticated').textContent).toBe('false');
      expect(screen.getByTestId('role').textContent).toBe('assistant');
    });
  });

  it('useAuth throws when used outside AuthProvider', () => {
    // Suppress console.error for expected render error
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() =>
      render(
        <MemoryRouter>
          <AuthConsumer />
        </MemoryRouter>
      )
    ).toThrow(/useAuth must be used within an AuthProvider/);
    consoleSpy.mockRestore();
  });

  it('hasPermission works with role hierarchy', () => {
    let authRef;
    function Capture() {
      authRef = useAuth();
      return null;
    }

    const jwt = fakeJwt({ role: 'admin' });
    tokenStore.getToken.mockReturnValue(jwt);
    localStorage.setItem('user', JSON.stringify({ username: 'admin' }));

    render(
      <MemoryRouter>
        <AuthProvider>
          <Capture />
        </AuthProvider>
      </MemoryRouter>
    );

    expect(authRef.hasPermission('assistant')).toBe(true);
    expect(authRef.hasPermission('teacher')).toBe(true);
    expect(authRef.hasPermission('admin')).toBe(true);
    expect(authRef.hasPermission('superadmin')).toBe(false);
  });

  it('handles corrupted stored data gracefully', () => {
    localStorage.setItem('user', 'not-json');
    tokenStore.getToken.mockReturnValue('not.a.jwt');

    // Should not throw
    renderWithAuth();
    expect(screen.getByTestId('authenticated').textContent).toBe('false');
  });
});
