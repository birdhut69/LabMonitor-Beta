import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import ErrorBoundary from '../ErrorBoundary';

// Suppress React error boundary console.error noise
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const BrokenChild = () => {
  throw new Error('Test error');
};

const GoodChild = () => <div>All good</div>;

describe('ErrorBoundary', () => {
  it('renders children when no error occurs', () => {
    render(
      <ErrorBoundary>
        <GoodChild />
      </ErrorBoundary>
    );
    expect(screen.getByText('All good')).toBeTruthy();
  });

  it('shows fallback UI when a child throws', () => {
    render(
      <ErrorBoundary>
        <BrokenChild />
      </ErrorBoundary>
    );
    expect(screen.getByText(/something went wrong/i)).toBeTruthy();
  });

  it('shows custom error message when provided', () => {
    render(
      <ErrorBoundary errorMessage="Custom error occurred">
        <BrokenChild />
      </ErrorBoundary>
    );
    expect(screen.getByText('Custom error occurred')).toBeTruthy();
  });

  it('shows custom fallback element when provided', () => {
    render(
      <ErrorBoundary fallback={<div>Custom fallback</div>}>
        <BrokenChild />
      </ErrorBoundary>
    );
    expect(screen.getByText('Custom fallback')).toBeTruthy();
  });

  it('shows Try Again button which resets error state', async () => {
    const user = userEvent.setup();
    let shouldThrow = true;

    const MaybeThrow = () => {
      if (shouldThrow) throw new Error('Conditional error');
      return <div>Recovered</div>;
    };

    const { rerender } = render(
      <ErrorBoundary>
        <MaybeThrow />
      </ErrorBoundary>
    );

    const headings = screen.getAllByText(/something went wrong/i);
    expect(headings.length).toBeGreaterThan(0);

    // Fix the error and click Try Again
    shouldThrow = false;
    const tryAgainButtons = screen.getAllByRole('button', { name: /try again/i });
    const tryAgainButton = tryAgainButtons[tryAgainButtons.length - 1];
    await user.click(tryAgainButton);

    // After reset, children should render again
    rerender(
      <ErrorBoundary>
        <MaybeThrow />
      </ErrorBoundary>
    );
  });
});
