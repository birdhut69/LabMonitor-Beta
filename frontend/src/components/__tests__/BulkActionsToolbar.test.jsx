import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import BulkActionsToolbar from '../BulkActionsToolbar';

const devices = [
  { _id: 'd1', name: 'PC-01', isOnline: true },
  { _id: 'd2', name: 'PC-02', isOnline: true },
  { _id: 'd3', name: 'PC-03', isOnline: false },
];

function renderToolbar(overrides = {}) {
  const defaults = {
    selectedCount: 2,
    selectedDevices: ['d1', 'd2'],
    devices,
    groups: [{ _id: 'g1', name: 'Lab A' }],
    onClearSelection: vi.fn(),
    onBulkCommand: vi.fn().mockResolvedValue({ message: 'OK', count: 2 }),
    onAssignGroup: vi.fn().mockResolvedValue({}),
    onRefreshGroups: vi.fn(),
    role: 'admin',
  };
  return { ...render(<BulkActionsToolbar {...defaults} {...overrides} />), defaults };
}

// Helper: find a button inside a Tooltip by looking at aria-label on IconButton
function getTooltipButton(label) {
  const allLabelled = screen.getAllByLabelText(label);
  // Return the actual button element (not the wrapper span)
  for (const el of allLabelled) {
    if (el.tagName === 'BUTTON') return el;
    const btn = el.querySelector('button');
    if (btn) return btn;
  }
  return allLabelled[0];
}

describe('BulkActionsToolbar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('returns null when selectedCount is 0', () => {
    const { container } = render(
      <BulkActionsToolbar
        selectedCount={0}
        selectedDevices={[]}
        devices={devices}
        groups={[]}
        onClearSelection={vi.fn()}
        onBulkCommand={vi.fn()}
        onAssignGroup={vi.fn()}
        role="admin"
      />
    );
    expect(container.innerHTML).toBe('');
  });

  it('shows selection count chip', () => {
    renderToolbar();
    expect(screen.getByText('2 selected')).toBeInTheDocument();
  });

  it('shows online count chip when some devices are offline', () => {
    renderToolbar({ selectedDevices: ['d1', 'd3'], selectedCount: 2 });
    expect(screen.getByText('1 online')).toBeInTheDocument();
  });

  it('renders Lock Devices button for admin', () => {
    renderToolbar({ role: 'admin' });
    const lockBtn = getTooltipButton(/Lock Devices/i);
    expect(lockBtn).toBeTruthy();
  });

  it('calls onBulkCommand when lock is clicked', async () => {
    const user = userEvent.setup();
    const { defaults } = renderToolbar();
    const lockBtn = getTooltipButton(/Lock Devices/i);
    await user.click(lockBtn);
    expect(defaults.onBulkCommand).toHaveBeenCalledWith(
      'lock_screen',
      {},
      ['d1', 'd2']
    );
  });

  it('renders clear selection button', () => {
    renderToolbar();
    const clearBtn = getTooltipButton(/Clear Selection/i);
    expect(clearBtn).toBeTruthy();
  });

  it('calls onClearSelection when clear button is clicked', async () => {
    const user = userEvent.setup();
    const { defaults } = renderToolbar();
    const clearBtn = getTooltipButton(/Clear Selection/i);
    await user.click(clearBtn);
    expect(defaults.onClearSelection).toHaveBeenCalled();
  });

  it('renders send message button for teacher+', () => {
    renderToolbar();
    const msgBtn = getTooltipButton(/Send Message/i);
    expect(msgBtn).toBeTruthy();
  });

  it('disables action buttons when no online devices selected', () => {
    renderToolbar({
      selectedDevices: ['d3'],
      selectedCount: 1,
    });
    const lockBtn = getTooltipButton(/Lock Devices/i);
    if (lockBtn) {
      expect(lockBtn.disabled).toBe(true);
    }
  });

  it('renders for teacher role with limited actions', () => {
    renderToolbar({ role: 'teacher' });
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    const msgBtn = getTooltipButton(/Send Message/i);
    expect(msgBtn).toBeTruthy();
    // Lock should not appear for teachers
    const lockLabels = screen.queryAllByLabelText(/Lock Devices/i);
    expect(lockLabels.length).toBe(0);
  });
});
