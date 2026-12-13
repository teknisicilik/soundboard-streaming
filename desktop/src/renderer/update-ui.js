'use strict';
/* global sb, $, toast */
// In-app update: banner under the top bar + "Update aplikasi" in settings.
(function setupUpdates() {
  let st = null;
  let dismissed = '';

  function text(s) {
    switch (s.state) {
      case 'checking': return 'Mengecek update…';
      case 'latest': return `✔ Sudah versi terbaru (v${s.current})`;
      case 'available': return `Versi baru v${s.version} tersedia (sekarang v${s.current})`;
      case 'downloading': return `Mengunduh v${s.version}… ${s.progress != null ? Math.round(s.progress * 100) + '%' : ''}`;
      case 'installing': return s.portable ? 'Memasang update, aplikasi akan restart…' : 'Membuka installer, aplikasi akan restart…';
      case 'error': return '✖ ' + s.error;
      default: return `Versi v${s.current}`;
    }
  }

  function render() {
    if (!st) return;
    const busy = st.state === 'downloading' || st.state === 'installing';
    const bar = $('#updBar');
    const show = busy || (st.state === 'available' && dismissed !== st.version) || (st.state === 'error' && st.version && dismissed !== st.version);
    bar.classList.toggle('hidden', !show);
    $('#updText').textContent = (st.state === 'available' || busy ? '🔄 ' : '') + text(st) + (st.state === 'available' && st.error ? ' · ' + st.error : '');
    $('#updProgress').classList.toggle('hidden', !busy);
    $('#updProgress > div').style.width = Math.round((st.progress || 0) * 100) + '%';
    $('#updGo').classList.toggle('hidden', busy);
    $('#updLater').classList.toggle('hidden', busy);
    $('#updNotes').classList.toggle('hidden', busy || !st.notes);
    $('#stUpdStatus').textContent = text(st);
    $('#stUpdStatus').className = 'tiny ' + (st.state === 'error' ? 'warn' : 'muted');
    $('#stUpdCheck').disabled = busy || st.state === 'checking';
    $('#stUpdGo').classList.toggle('hidden', st.state !== 'available');
  }

  async function install() {
    const what = st.portable ? 'File exe akan diganti dengan versi baru' : 'Installer akan berjalan otomatis';
    if (!confirm(`Update ke v${st.version} sekarang?\n\n${what}, lalu aplikasi restart. Sound yang sedang main akan berhenti.`)) return;
    try {
      await sb.updateInstall();
    } catch (e) {
      toast(String(e), true);
    }
  }

  $('#updGo').addEventListener('click', install);
  $('#stUpdGo').addEventListener('click', install);
  $('#updLater').addEventListener('click', () => { dismissed = st.version; render(); });
  $('#updNotes').addEventListener('click', () => alert(`Apa yang baru di v${st.version}\n\n${st.notes}`));
  $('#stUpdCheck').addEventListener('click', async () => {
    dismissed = '';
    st = await sb.updateCheck();
    render();
  });
  $('#stUpdAuto').addEventListener('change', (e) => sb.updateSettings({ checkUpdates: e.target.checked }));
  sb.onUpdate((s) => { st = s; render(); });
  sb.init().then((i) => {
    st = i.update;
    $('#stUpdAuto').checked = i.library.settings.checkUpdates !== false;
    render();
  });
})();
