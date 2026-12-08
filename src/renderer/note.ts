// Quick note popup (Ctrl+Shift+M while recording).

async function noteInit() {
  const snap = await api.invoke<Snapshot>('state:get');
  applyAppearance(snap.settings.appearance);
  if (snap.settings.lastZone) $('#where').textContent = `给 ${snap.settings.lastZone.name} 加笔记`;
  const input = $('#text') as HTMLInputElement;
  input.focus();
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') api.invoke('note:save', input.value);
    if (e.key === 'Escape') api.invoke('note:close');
  });
}

noteInit();
