const statusEl = document.getElementById('options-vault-status');
const alertEl = document.getElementById('options-alert');
const autolockSelect = document.getElementById('opt-autolock');
const saveBtn = document.getElementById('btn-save-autolock');
const resetInput = document.getElementById('reset-confirm-input');
const resetBtn = document.getElementById('btn-reset-vault');

function showAlert(message, isError = false) {
  alertEl.textContent = message;
  alertEl.classList.toggle('is-error', isError);
  alertEl.classList.remove('hidden');
}

async function loadOptionsState() {
  const res = await chrome.runtime.sendMessage({ type: 'AV_GET_STATE', payload: {} });
  if (!res || !res.ok) {
    statusEl.textContent = 'Unavailable';
    return;
  }

  if (!res.initialized) {
    statusEl.textContent = 'Not initialized';
  } else if (res.unlocked) {
    statusEl.textContent = 'Vault Unlocked';
    statusEl.style.color = '#34d399';
  } else {
    statusEl.textContent = 'Vault Locked';
    statusEl.style.color = '#fbbf24';
  }

  autolockSelect.value = String(res.settings?.autoLockMinutes ?? 15);
}

saveBtn.addEventListener('click', async () => {
  const res = await chrome.runtime.sendMessage({
    type: 'AV_UPDATE_SETTINGS',
    payload: { autoLockMinutes: Number(autolockSelect.value) },
  });
  if (res && res.ok) {
    showAlert('Auto-lock timeout updated.');
  } else {
    showAlert((res && res.error) || 'Unlock your vault in the popup before changing settings.', true);
  }
});

resetBtn.addEventListener('click', async () => {
  if (resetInput.value.trim() !== 'RESET') {
    showAlert('Type RESET in the confirmation box to erase all vault data.', true);
    return;
  }

  const res = await chrome.runtime.sendMessage({
    type: 'AV_RESET_VAULT',
    payload: { confirmation: 'RESET_AUTOVAULT' },
  });

  if (res && res.ok) {
    resetInput.value = '';
    showAlert('Vault erased. Re-open the AutoVault popup to set up a new Master Password.');
    await loadOptionsState();
  } else {
    showAlert((res && res.error) || 'Failed to reset vault.', true);
  }
});

loadOptionsState();
