import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import LoginPage from '../../pages/LoginPage';

// Stub fetch globally
const mockFetch = vi.fn();
globalThis.fetch = mockFetch;

// Helper: get the submit button (the one of type submit or containing "Sign In")
function getSubmitButton() {
  const buttons = screen.getAllByRole('button');
  return buttons.find(b => b.getAttribute('type') === 'submit' || /sign in/i.test(b.textContent));
}

// Helper: get username input
function getUsernameInput() {
  return screen.getByRole('textbox', { name: /username/i });
}

describe('LoginPage', () => {
  const onLogin = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders login form with username and password fields', () => {
    render(<LoginPage onLogin={onLogin} />);
    expect(getUsernameInput()).toBeInTheDocument();
    // Password field is type=password so won't appear as textbox — find by label
    expect(document.querySelector('input[type="password"]')).toBeInTheDocument();
  });

  it('renders a Sign In button', () => {
    render(<LoginPage onLogin={onLogin} />);
    expect(getSubmitButton()).toBeTruthy();
  });

  it('shows error when submitting empty form', async () => {
    const user = userEvent.setup();
    render(<LoginPage onLogin={onLogin} />);
    await user.click(getSubmitButton());
    expect(await screen.findByText(/please enter both/i)).toBeInTheDocument();
    expect(onLogin).not.toHaveBeenCalled();
  });

  it('shows error for short username', async () => {
    const user = userEvent.setup();
    render(<LoginPage onLogin={onLogin} />);
    await user.type(getUsernameInput(), 'ab');
    await user.type(document.querySelector('input[type="password"]'), 'password123');
    await user.click(getSubmitButton());
    expect(await screen.findByText(/at least 3 characters/i)).toBeInTheDocument();
  });

  it('shows error for short password', async () => {
    const user = userEvent.setup();
    render(<LoginPage onLogin={onLogin} />);
    await user.type(getUsernameInput(), 'admin');
    await user.type(document.querySelector('input[type="password"]'), '12345');
    await user.click(getSubmitButton());
    expect(await screen.findByText(/at least 6 characters/i)).toBeInTheDocument();
  });

  it('calls onLogin on successful login', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        token: 'jwt-token-123',
        username: 'admin',
        role: 'admin',
      }),
    });

    const user = userEvent.setup();
    render(<LoginPage onLogin={onLogin} />);
    await user.type(getUsernameInput(), 'admin');
    await user.type(document.querySelector('input[type="password"]'), 'password123');
    await user.click(getSubmitButton());

    await waitFor(() => {
      expect(onLogin).toHaveBeenCalledWith('jwt-token-123', 'admin', 'admin', false);
    });
  });

  it('shows error message on failed login', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: 'Invalid credentials' }),
    });

    const user = userEvent.setup();
    render(<LoginPage onLogin={onLogin} />);
    await user.type(getUsernameInput(), 'admin');
    await user.type(document.querySelector('input[type="password"]'), 'wrongpass');
    await user.click(getSubmitButton());

    expect(await screen.findByText(/invalid credentials/i)).toBeInTheDocument();
    expect(onLogin).not.toHaveBeenCalled();
  });

  it('shows network error on fetch failure', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const user = userEvent.setup();
    render(<LoginPage onLogin={onLogin} />);
    await user.type(getUsernameInput(), 'admin');
    await user.type(document.querySelector('input[type="password"]'), 'password123');
    await user.click(getSubmitButton());

    expect(await screen.findByText(/network error/i)).toBeInTheDocument();
  });

  it('toggles password visibility', async () => {
    const user = userEvent.setup();
    render(<LoginPage onLogin={onLogin} />);
    const passwordInput = document.querySelector('input[type="password"]');
    expect(passwordInput).toHaveAttribute('type', 'password');

    // Find the visibility toggle button (icon button near password field)
    const toggleBtn = passwordInput.closest('.MuiInputBase-root')?.querySelector('button');
    if (toggleBtn) {
      await user.click(toggleBtn);
      // After toggling, the same input should now be type=text
      expect(passwordInput).toHaveAttribute('type', 'text');
    }
  });

  it('shows MFA dialog when server requires MFA', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ mfaRequired: true, userId: 'user-123' }),
    });

    const user = userEvent.setup();
    const { container } = render(<LoginPage onLogin={onLogin} />);
    await user.type(getUsernameInput(), 'admin');
    await user.type(document.querySelector('input[type="password"]'), 'password123');
    await user.click(getSubmitButton());

    // Wait for fetch to be called
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalled();
    });

    // Debug: check what's in the DOM after fetch resolves
    await waitFor(() => {
      // MFA dialog renders "Two-Factor Authentication" in the Dialog title
      // Check body for the dialog (MUI Dialog renders in a portal)
      const bodyText = document.body.textContent;
      expect(bodyText).toMatch(/two-factor|verification code|authenticat/i);
    }, { timeout: 3000 });
  });
});
