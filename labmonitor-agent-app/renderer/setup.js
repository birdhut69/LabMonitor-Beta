const backendUrlInput = document.getElementById('backend-url');
const testBtn = document.getElementById('test-btn');
const saveBtn = document.getElementById('save-btn');
// index.html uses id="alert" for alerts; support both ids for compatibility
const alertBox = document.getElementById('alert-box') || document.getElementById('alert');

const uninstallBtn = document.getElementById('uninstall-btn');

let testInProgress = false;

// Get initial URL if it exists
if (backendUrlInput) {
  window.electronAPI.getBackendUrl().then(url => {
    if (url) {
      backendUrlInput.value = url;
    }
  }).catch(() => {});
}

function showAlert(message, type) {
  if (!alertBox) {
    console.warn('Alert:', message);
    return;
  }
  alertBox.textContent = message;
  try { alertBox.className = `alert ${type}`; } catch (e) {}
  alertBox.style.display = 'block';
}

function hideAlert() {
  alertBox.style.display = 'none';
}

if (testBtn) testBtn.addEventListener('click', async () => {
  if (testInProgress) return;
  testInProgress = true;
  hideAlert();
  testBtn.textContent = 'Testing...';
  testBtn.disabled = true;

  const url = backendUrlInput.value.trim();
  if (!url) {
    showAlert('Please enter a URL.', 'error');
    testBtn.textContent = 'Test Connection';
    testBtn.disabled = false;
    testInProgress = false;
    return;
  }

  try {
    const result = await window.electronAPI.testConnection(url);
    if (result.success) {
      showAlert('Connection successful!', 'success');
    } else {
      showAlert(`Connection failed: ${result.error}`, 'error');
    }
  } catch (error) {
    showAlert(`Connection failed: ${error.message}`, 'error');
  }

  testBtn.textContent = 'Test Connection';
  testBtn.disabled = false;
  testInProgress = false;
});

if (saveBtn) saveBtn.addEventListener('click', async () => {
  hideAlert();
  const url = backendUrlInput.value.trim();
  if (!url) {
    showAlert('Please enter a URL before saving.', 'error');
    return;
  }

  saveBtn.textContent = 'Saving...';
  saveBtn.disabled = true;

  try {
    await window.electronAPI.setBackendUrl(url);
    // The main process will close this window upon success
  } catch (error) {
    showAlert(`Failed to save: ${error.message}`, 'error');
    saveBtn.textContent = 'Save & Connect';
    saveBtn.disabled = false;
  }
});



if (uninstallBtn) uninstallBtn.addEventListener('click', async () => {
  hideAlert();
  const confirmation = confirm('Are you sure you want to uninstall the LabMonitor Agent? This action cannot be undone.');
  if (!confirmation) return;

  uninstallBtn.textContent = 'Uninstalling...';
  uninstallBtn.disabled = true;

  try {
    const result = await window.electronAPI.uninstallAgent();
    if (!result.success) {
      showAlert(`Uninstall failed: ${result.error}`, 'error');
      uninstallBtn.textContent = 'Uninstall Agent';
      uninstallBtn.disabled = false;
    }
  } catch (error) {
    showAlert(`Uninstall failed: ${error.message}`, 'error');
    uninstallBtn.textContent = 'Uninstall Agent';
    uninstallBtn.disabled = false;
  }
});
