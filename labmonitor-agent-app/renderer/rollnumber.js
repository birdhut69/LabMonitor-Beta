(function(){
  const input = document.getElementById('roll-input');
  const submitBtn = document.getElementById('submit-btn');
  const cancelBtn = document.getElementById('cancel-btn');
  const promptLabel = document.getElementById('prompt-label');
  const statusArea = document.getElementById('status-area');

  function setStatus(msg, isError) {
    statusArea.textContent = msg || '';
    statusArea.style.color = isError ? '#b00020' : '#666';
  }

  // Listen for main process to instruct showing the overlay and prompt
  if (window.electronAPI && window.electronAPI.onShowInputOverlay) {
    window.electronAPI.onShowInputOverlay((info) => {
      try {
        promptLabel.textContent = info.prompt || 'Enter your Name or Roll Number';
        input.placeholder = info.placeholder || 'Name / Roll Number';
        input.value = '';
        setStatus('');
        submitBtn.disabled = false;
        input.focus();
      } catch (e) {}
    });
  }

  // Listen for assign-result from main process (success/failure/pending)
  if (window.electronAPI && window.electronAPI.onAssignResult) {
    window.electronAPI.onAssignResult((res) => {
      try {
        if (res && res.pending) {
          setStatus('Submitting...', false);
          submitBtn.disabled = true;
          return;
        }
        if (res && res.success === true) {
          setStatus('✓ Registered successfully!', false);
          statusArea.style.color = '#2e7d32';
          submitBtn.disabled = true;
          cancelBtn.disabled = true;
          // Window will auto-close from main process
        } else if (res && res.success === false) {
          setStatus(res.error || 'Registration failed. Try again.', true);
          submitBtn.disabled = false;
        }
      } catch (e) {}
    });
  }

  // Prevent cancelling before submission
  try { cancelBtn.disabled = true; } catch (e) {}

  submitBtn.addEventListener('click', async () => {
    const val = (input.value || '').trim();
    if (!val) { setStatus('Please enter your name or roll number', true); return; }
    setStatus('Submitting...', false);
    submitBtn.disabled = true;
    try {
      window.electronAPI.submitRollNumber({ rollNumber: val });
    } catch (err) {
      setStatus('Submission failed: ' + (err && err.message ? err.message : String(err)), true);
      submitBtn.disabled = false;
    }
  });

  cancelBtn.addEventListener('click', () => {
    try { window.close(); } catch (e) {}
  });

  // Press Enter to submit
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitBtn.click();
  });
})();
