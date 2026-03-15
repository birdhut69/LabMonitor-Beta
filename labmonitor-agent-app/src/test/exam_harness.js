// Lightweight harness to test ExamManager without full Electron UI
const ExamManager = require('../services/examManager');

// Fake window object with minimal methods used by ExamManager
const fakeWindow = {
  _kiosk: false,
  _alwaysOnTop: false,
  destroyed: false,
  setKiosk(v) { this._kiosk = !!v; console.log('fakeWindow.setKiosk', v); },
  setAlwaysOnTop(v) { this._alwaysOnTop = !!v; console.log('fakeWindow.setAlwaysOnTop', v); },
  isDestroyed() { return this.destroyed; },
  on() {},
  removeListener() {}
};

(async () => {
  console.log('Starting exam harness');
  const mgr = new ExamManager({ mainWindow: fakeWindow, logger: console });

  console.log('Enabling exam mode (block chrome, discord)');
  await mgr.enableExamMode({ blockApplications: ['chrome', 'discord'] });

  console.log('Exam state persisted:', mgr.store.get('examMode'));

  console.log('Waiting 5s to observe watchdog/clipboard operations...');
  await new Promise(r => setTimeout(r, 5000));

  console.log('Disabling exam mode');
  await mgr.disableExamMode();

  console.log('Exam state after disable:', mgr.store.get('examMode'));
  console.log('Harness complete');
  process.exit(0);
})();
