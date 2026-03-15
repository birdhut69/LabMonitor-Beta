import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi } from 'vitest';
import RestoreDialog from '../RestoreDialog';
import { SnackbarProvider } from '../../contexts/SnackbarContext';

// Mock fetchWithAuth
vi.mock('../../utils/fetchWithAuth', () => ({
  fetchWithAuth: vi.fn(),
}));

const Wrapper = ({ children }) => <SnackbarProvider>{children}</SnackbarProvider>;

describe('RestoreDialog', () => {
  it('renders title and description when open', () => {
    render(<RestoreDialog open={true} onClose={vi.fn()} deviceId="dev1" />, { wrapper: Wrapper });

    expect(screen.getByText('Emergency Restore')).toBeTruthy();
    expect(screen.getByText(/emergency restore command/i)).toBeTruthy();
  });

  it('does not show dialog content visibly when closed', () => {
    const { container } = render(<RestoreDialog open={false} onClose={vi.fn()} deviceId="dev1" />, { wrapper: Wrapper });

    // MUI Dialog may still render content but hides it — verify no visible dialog
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).toBeNull();
  });

  it('shows a Restore Now button', () => {
    render(<RestoreDialog open={true} onClose={vi.fn()} deviceId="dev1" />, { wrapper: Wrapper });

    const btn = screen.getByRole('button', { name: /Restore Now/i });
    expect(btn).toBeTruthy();
    expect(btn.disabled).toBe(false);
  });

  it('calls onClose when Close button is clicked', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<RestoreDialog open={true} onClose={onClose} deviceId="dev1" />, { wrapper: Wrapper });

    await user.click(screen.getByRole('button', { name: /^Close$/i }));
    expect(onClose).toHaveBeenCalled();
  });

  it('shows "No logs yet" by default', () => {
    render(<RestoreDialog open={true} onClose={vi.fn()} deviceId="dev1" />, { wrapper: Wrapper });

    const matches = screen.getAllByText('No logs yet');
    expect(matches.length).toBeGreaterThanOrEqual(1);
  });
});
