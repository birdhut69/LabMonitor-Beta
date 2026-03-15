/**
 * LabMonitor Agent - Login Page Handler
 * Handles admin authentication with brute-force protection
 */

// Track failed attempts for UI feedback.
// NOTE: The real rate-limiting is enforced in the main process (verifyAuth IPC handler
// returns 'admin_locked' when threshold is exceeded). This client-side counter is
// supplementary UI feedback and uses sessionStorage to survive page reloads.
let failedAttempts = parseInt(sessionStorage.getItem('_loginFailedAttempts') || '0', 10);
let lockedUntil = parseInt(sessionStorage.getItem('_loginLockedUntil') || '0', 10);
let lockoutInterval = null;
let isExitAuth = false; // Track if this is for exit authorization
const MAX_ATTEMPTS = 5;
const LOCKOUT_DURATION = 60000; // 1 minute lockout

function _persistLoginState() {
  try {
    sessionStorage.setItem('_loginFailedAttempts', String(failedAttempts));
    sessionStorage.setItem('_loginLockedUntil', String(lockedUntil));
  } catch (e) { /* sessionStorage may not be available */ }
}

document.addEventListener('DOMContentLoaded', async () => {
  const passwordInput = document.getElementById('password');
  const toggleBtn = document.getElementById('toggle-password-visibility');
  if (toggleBtn && passwordInput) {
    toggleBtn.addEventListener('click', () => {
      const pressed = toggleBtn.getAttribute('aria-pressed') === 'true';
      if (!pressed) {
        passwordInput.type = 'text';
        toggleBtn.setAttribute('aria-pressed', 'true');
        toggleBtn.title = 'Hide password';
        const sr = toggleBtn.querySelector('.sr-only'); if (sr) sr.textContent = 'Hide password';
      } else {
        passwordInput.type = 'password';
        toggleBtn.setAttribute('aria-pressed', 'false');
        toggleBtn.title = 'Show password';
        const sr = toggleBtn.querySelector('.sr-only'); if (sr) sr.textContent = 'Show password';
      }
      passwordInput.focus();
    });
  }
  const statusDiv = document.getElementById('status');
  const okButton = document.getElementById('ok');
  const cancelButton = document.getElementById('cancel');
  const lockoutInfo = document.getElementById('lockout-info');
  const lockoutCountdown = document.getElementById('lockout-countdown');
  const loginTitle = document.getElementById('login-title');
  const loginMessage = document.getElementById('login-message');

  // Fetch login context to determine if this is for exit or dashboard access
  try {
    if (window.electronAPI && window.electronAPI.getLoginContext) {
      const context = await window.electronAPI.getLoginContext();
      if (context) {
        isExitAuth = context.isExitAuth;
        if (context.title) loginTitle.textContent = context.title;
        if (context.message) loginMessage.textContent = context.message;
        if (isExitAuth) {
          okButton.textContent = '🚪 Exit Agent';
        }
      }
    }
  } catch (e) {
    console.error('Failed to get login context:', e);
  }

  // Focus password input on load
  passwordInput.focus();

  // Handle Enter key
  passwordInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleLogin();
    }
  });

  // Login button click
  okButton.addEventListener('click', handleLogin);

  // Cancel button - close window
  cancelButton.addEventListener('click', () => {
    if (window.electronAPI && window.electronAPI.closeWindow) {
      window.electronAPI.closeWindow();
    } else {
      window.close();
    }
  });

  function showLockout(seconds) {
    if (lockoutInfo) {
      lockoutInfo.classList.add('show');
    }
    passwordInput.disabled = true;
    okButton.disabled = true;
    
    // Start countdown
    if (lockoutInterval) clearInterval(lockoutInterval);
    let remaining = seconds;
    
    function updateCountdown() {
      if (lockoutCountdown) {
        lockoutCountdown.textContent = remaining;
      }
      if (remaining <= 0) {
        hideLockout();
      }
      remaining--;
    }
    
    updateCountdown();
    lockoutInterval = setInterval(updateCountdown, 1000);
  }

  function hideLockout() {
    if (lockoutInterval) {
      clearInterval(lockoutInterval);
      lockoutInterval = null;
    }
    if (lockoutInfo) {
      lockoutInfo.classList.remove('show');
    }
    passwordInput.disabled = false;
    okButton.disabled = false;
    lockedUntil = 0;
    failedAttempts = 0;
    _persistLoginState();
    statusDiv.textContent = 'You can try again now.';
    statusDiv.style.color = '#10b981';
    passwordInput.focus();
  }

  async function handleLogin() {
    const password = passwordInput.value;
    
    // Check if locked out
    const now = Date.now();
    if (lockedUntil && now < lockedUntil) {
      const remaining = Math.ceil((lockedUntil - now) / 1000);
      showError(`Too many attempts. Try again in ${remaining} seconds.`);
      return;
    }

    // Validate input
    if (!password || password.trim().length === 0) {
      showError('Please enter a password.');
      passwordInput.focus();
      return;
    }

    // Disable button during verification
    okButton.disabled = true;
    okButton.textContent = 'Verifying...';
    statusDiv.textContent = '';
    statusDiv.style.color = 'var(--text-muted)';

    try {
      // Call main process to verify password
      const result = await window.electronAPI.verifyAuth(password);
      
      if (result.success) {
        // Success - reset attempts
        failedAttempts = 0;
        lockedUntil = 0;
        _persistLoginState();
        statusDiv.style.color = '#10b981';
        statusDiv.textContent = '✓ Login successful';
        
        // Window will be closed by main process
      } else {
        // Failed attempt
        failedAttempts++;
        _persistLoginState();
        
        if (result.error === 'no_password') {
          showError('No admin password set. Please run setup first.');
        } else if (result.error === 'admin_locked') {
          lockedUntil = now + LOCKOUT_DURATION;
          _persistLoginState();
          showLockout(60);
        } else {
          const remaining = MAX_ATTEMPTS - failedAttempts;
          if (remaining <= 0) {
            lockedUntil = now + LOCKOUT_DURATION;
            _persistLoginState();
            showLockout(60);
          } else if (remaining <= 2) {
            showError(`Invalid password. ${remaining} attempts remaining.`);
            statusDiv.classList.add('warning');
          } else {
            showError('Invalid password. Please try again.');
          }
        }
        
        passwordInput.value = '';
        passwordInput.focus();
      }
    } catch (error) {
      console.error('Login error:', error);
      showError('Login failed. Please try again.');
    } finally {
      okButton.disabled = false;
      okButton.textContent = '🔓 Login';
    }
  }

  function showError(message) {
    statusDiv.style.color = '#ef4444';
    statusDiv.classList.remove('warning');
    statusDiv.textContent = message;
  }

  // Check lockout status periodically
  setInterval(() => {
    if (lockedUntil && Date.now() >= lockedUntil && !lockoutInterval) {
      hideLockout();
    }
  }, 1000);
});
