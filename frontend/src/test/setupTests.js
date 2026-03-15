// Extend Vitest's expect with jest-dom matchers (toBeInTheDocument, etc.)
// jest-dom v6+ ships a vitest-compatible auto-setup entry:
import '@testing-library/jest-dom/vitest';

// jsdom does not ship MediaStream; provide a lightweight stub for tests that
// only need the shape (getTracks) rather than real media.
if (typeof globalThis.MediaStream === 'undefined') {
  globalThis.MediaStream = class MediaStream {
    constructor(tracks = []) {
      this._tracks = tracks;
    }
    getTracks() {
      return this._tracks;
    }
  };
}
