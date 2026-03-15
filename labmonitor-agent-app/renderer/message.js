// Use `window.electronAPI` directly (preload exposes it). Avoid redeclaring
// `electronAPI` as a const which can cause redeclaration if script evaluates twice.

// Elements will be assigned on DOM ready
let titleEl = null;
let bodyEl = null;
let copyBtn = null;
let closeBtn = null;
let card = null;

function safeGet(id) { return document.getElementById(id); }

function closeWindow() {
  try { if (window.electronAPI && window.electronAPI.closeGlobalMessage) window.electronAPI.closeGlobalMessage(); } catch (e) {}
  try { window.close(); } catch (e) {}
}

function initMessageUI() {
  titleEl = safeGet('msg-title');
  bodyEl = safeGet('msg-body');
  copyBtn = safeGet('copy-btn');
  closeBtn = safeGet('close-btn');
  card = document.querySelector('.card');

  // Robust copy handler
  async function handleCopy() {
    try {
      const currentBody = bodyEl || document.getElementById('msg-body');
      const textToCopy = currentBody ? (currentBody.innerText || currentBody.textContent || '') : '';
      if (!textToCopy || !textToCopy.trim()) {
        console.warn('No text to copy');
        if (copyBtn) { copyBtn.textContent = 'No text'; setTimeout(() => { if (copyBtn) copyBtn.textContent = 'Copy'; }, 1500); }
        return;
      }

      // Try Clipboard API
      if (navigator.clipboard && navigator.clipboard.writeText) {
        try {
          await navigator.clipboard.writeText(textToCopy);
          if (copyBtn) { copyBtn.textContent = '✓ Copied'; setTimeout(() => { if (copyBtn) copyBtn.textContent = 'Copy'; }, 1800); }
          return;
        } catch (err) {
          console.warn('Clipboard API failed:', err);
        }
      }

      // Fallback: textarea + execCommand
      const ta = document.createElement('textarea');
      ta.value = textToCopy;
      ta.style.position = 'fixed'; ta.style.left = '-9999px'; ta.style.top = '0';
      document.body.appendChild(ta);
      ta.focus(); ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) { if (copyBtn) { copyBtn.textContent = '✓ Copied'; setTimeout(() => { if (copyBtn) copyBtn.textContent = 'Copy'; }, 1800); } }
      else { throw new Error('execCommand failed'); }
    } catch (e) {
      console.error('Copy failed:', e);
      if (copyBtn) { copyBtn.textContent = '✗ Failed'; setTimeout(() => { if (copyBtn) copyBtn.textContent = 'Copy'; }, 1800); }
    }
  }

  // Attach handlers
  if (copyBtn) {
    try { copyBtn.removeAttribute('disabled'); } catch (e) {}
    copyBtn.removeEventListener('click', handleCopy);
    copyBtn.addEventListener('click', handleCopy);
  }

  if (closeBtn) {
    try { closeBtn.removeAttribute('disabled'); } catch (e) {}
    closeBtn.removeEventListener('click', closeWindow);
    closeBtn.addEventListener('click', closeWindow);
  }

  // also support icon close inside card
  const closeIcon = safeGet('close-icon');
  if (closeIcon) {
    closeIcon.removeEventListener('click', closeWindow);
    closeIcon.addEventListener('click', closeWindow);
  }

  // Prevent clicks inside card from bubbling to document (which closes dialog)
  function cardClickStop(e) { e.stopPropagation(); }
  if (card) {
    try { card.removeEventListener('click', cardClickStop); } catch (e) {}
    card.addEventListener('click', cardClickStop);
  }

  // Close when clicking outside the card (overlay)
  document.removeEventListener('click', outsideClickHandler);
  document.addEventListener('click', outsideClickHandler);

  // Expose quick focus
  if (copyBtn) try { copyBtn.focus(); } catch (e) {}

  // pause auto-close while user interacting (if auto-close toggles are present)
  try {
    const enterEls = [bodyEl, copyBtn, closeBtn];
    enterEls.forEach(el => {
      if (!el) return;
      if (typeof clearAutoClose === 'function' && typeof startAutoClose === 'function') {
        try { el.removeEventListener('mouseenter', clearAutoClose); el.removeEventListener('mouseleave', startAutoClose); } catch(e){}
        el.addEventListener('mouseenter', clearAutoClose);
        el.addEventListener('mouseleave', startAutoClose);
      }
    });
  } catch (e) {}
}

function outsideClickHandler(e) {
  try {
    const cardEl = card || document.querySelector('.card');
    if (!cardEl) return;
    if (!cardEl.contains(e.target)) {
      closeWindow();
    }
  } catch (e) {}
}

// Ensure init runs even if DOMContentLoaded already fired
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initMessageUI);
} else {
  try { initMessageUI(); } catch (e) { console.warn('initMessageUI failed:', e); }
}

// Listen for display message
if (window.electronAPI && typeof window.electronAPI.onDisplayMessage === 'function') {
  let autoCloseTimer = null;
  const AUTO_CLOSE_MS = 20000; // 20s

  function clearAutoClose() { if (autoCloseTimer) { clearTimeout(autoCloseTimer); autoCloseTimer = null; } }
  function startAutoClose() {
    clearAutoClose();
    autoCloseTimer = setTimeout(() => {
      try { window.electronAPI && window.electronAPI.closeGlobalMessage && window.electronAPI.closeGlobalMessage(); } catch (_) {}
      closeWindow();
    }, AUTO_CLOSE_MS);
  }

  window.electronAPI.onDisplayMessage((payload) => {
    try {
      console.log('[message.js] received payload:', payload);
      const { title, message } = payload || {};
      // Ensure UI initialized so buttons and handlers are attached
      if (!titleEl || !bodyEl) {
        try { initMessageUI(); } catch (_) {}
      }
      // Update elements directly; fall back to getElementById for safety
      const te = titleEl || document.getElementById('msg-title');
      const be = bodyEl || document.getElementById('msg-body');
      if (te) te.textContent = (title || 'Admin Message');
      if (be) {
        // Use innerText to preserve safe plaintext with line breaks
        be.innerText = (message != null) ? String(message) : '';
      }
      // start auto close countdown
      startAutoClose();
    } catch (e) {
      console.error('[message.js] Error applying payload:', e);
    }
  });

  // pause auto-close while user interacting
  
}

// Also support escape key to close
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeWindow();
});

// Auto-focus handled after DOMContentLoaded
