import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi } from 'vitest';
import ConfirmActionModal from '../ConfirmActionModal';

describe('ConfirmActionModal', () => {
  it('renders and calls onConfirm when confirmed', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onClose = vi.fn();

    render(
      <ConfirmActionModal
        open={true}
        onClose={onClose}
        actionName="reboot"
        deviceName="TestDevice"
        onConfirm={onConfirm}
      />
    );

    // Ensure title is present
    screen.getByText(/Confirm reboot/i);
    const confirmButton = screen.getByRole('button', { name: /Yes, reboot/i });
    await user.click(confirmButton);

    expect(onConfirm).toHaveBeenCalled();
    // onClose is called by the component after confirm
    expect(onClose).toHaveBeenCalled();
  });
});
