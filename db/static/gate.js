/* API-key gate. Loaded before any page script on the pages that show archive
 * data, so nothing renders until a key checks out.
 *
 * The server is the real gate -- every data endpoint returns 401/403 without a
 * valid key, so this cannot be bypassed by editing the DOM. What this adds is
 * that the page does not flash its furniture at someone who has no key, and
 * that the key rides along automatically afterwards:
 *   - fetch() of any '/api/...' path gets an X-API-Key header and is sent to
 *     the API base (window.DB_API)
 *   - window.keyedDownload(path, filename) fetches a file the same way and
 *     saves it from a blob, so the key never goes into a URL, a log or the
 *     browser history. Elements with data-dl="/api/..." data-file="name"
 *     download that way when clicked.
 *
 * Every page loads this, /usage included.
 *
 * Where things live:
 *   window.DB_API   API base. '' when the app serves itself (local, or over an
 *                   SSH tunnel); 'https://api.saisho.ai/db' on www.saisho.ai.
 *   window.DB_BASE  page base. '' locally; '/db' on www.saisho.ai.
 * deploy_saisho.sh sets both before this script loads.
 */
(function () {
  const STORE = 'alphaforge_api_key';
  const API = (window.DB_API || '').replace(/\/+$/, '');
  window.DB_BASE = (window.DB_BASE || '').replace(/\/+$/, '');
  let apiKey = null;
  try { apiKey = localStorage.getItem(STORE); } catch (e) { apiKey = null; }

  // Hide everything until a key checks out.
  const style = document.createElement('style');
  style.textContent = `
    body > *:not(#gate) { visibility: hidden !important; }
    body.gate-open > *:not(#gate) { visibility: visible !important; }
    #gate { position: fixed; inset: 0; z-index: 9999; display: grid; place-items: center;
            background: var(--bg-primary, #fff); padding: 24px; }
    #gate .box { width: min(420px, 100%); background: var(--bg-card, #fff);
                 border: 1px solid var(--border, rgba(0,0,0,.12));
                 border-radius: var(--radius-card, 18px); padding: 28px;
                 box-shadow: var(--shadow-card, 0 8px 24px rgba(0,0,0,.06)); }
    #gate h1 { font-size: 1.25rem; font-weight: 600; letter-spacing: -.02em; margin-bottom: 8px; }
    #gate p { font-size: .8125rem; color: var(--text-secondary, #5c5c61); line-height: 1.5; margin-bottom: 18px; }
    #gate input { width: 100%; background: var(--bg-secondary, #f5f5f7);
                  border: 1px solid var(--border, rgba(0,0,0,.12)); border-radius: 10px;
                  padding: 11px 14px; font-family: ui-monospace, monospace; font-size: .85rem;
                  color: var(--text-primary, #1d1d1f); outline: none; }
    #gate input:focus { border-color: var(--accent-blue, #0d6a7d); }
    #gate .row { display: flex; gap: 10px; align-items: center; margin-top: 14px; }
    #gate .msg { font-size: .78rem; margin-top: 10px; min-height: 1.2em; }
    #gate .msg.bad { color: var(--accent-red, #c0392b); }
  `;
  document.head.appendChild(style);

  // Send every API call to the API base, carrying the key in a header.
  const rawFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    if (typeof input === 'string' && input.startsWith('/api/')) {
      input = API + input;
      if (apiKey) {
        init = Object.assign({}, init);
        init.headers = Object.assign({}, init.headers, { 'X-API-Key': apiKey });
      }
    }
    return rawFetch(input, init);
  };

  // Downloads cannot carry a header as a plain link, so fetch with the key and
  // save the response from a blob.
  window.keyedDownload = async function (path, filename) {
    const r = await window.fetch(path);
    if (!r.ok) { alert('Download failed (' + r.status + ').'); return; }
    let name = filename;
    if (!name) {
      const cd = r.headers.get('Content-Disposition') || '';
      const m = cd.match(/filename="?([^";]+)"?/);
      name = m ? m[1] : 'download';
    }
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };
  document.addEventListener('click', (e) => {
    const el = e.target.closest && e.target.closest('[data-dl]');
    if (!el) return;
    e.preventDefault();
    window.keyedDownload(el.dataset.dl, el.dataset.file);
  });

  let resolveReady;
  window.authReady = new Promise((r) => { resolveReady = r; });

  async function check(key) {
    try {
      const r = await rawFetch(API + '/api/auth', { headers: { 'X-API-Key': key } });
      if (r.ok) return (await r.json()).owner || 'Unknown';
      if (r.status === 403) return null;
      return null;
    } catch (e) { return null; }
  }

  function unlock(owner) {
    document.body.classList.add('gate-open');
    const g = document.getElementById('gate');
    if (g) g.remove();
    window.API_OWNER = owner;
    const slot = document.getElementById('gate-owner');
    if (slot) {
      slot.innerHTML = `${owner} · <a href="#" id="gate-signout" style="color:inherit">sign out</a>`;
      document.getElementById('gate-signout').addEventListener('click', (e) => {
        e.preventDefault();
        try { localStorage.removeItem(STORE); } catch (err) { /* private mode */ }
        location.reload();
      });
    }
    resolveReady(owner);
  }

  function prompt(message) {
    const g = document.createElement('div');
    g.id = 'gate';
    g.innerHTML = `
      <div class="box">
        <h1>API key required</h1>
        <p>This archive is restricted. Enter a key to continue — the same key the
           prediction app uses. It is stored in this browser only.</p>
        <input id="gate-input" type="password" placeholder="alphaforge-…" autocomplete="off"
               spellcheck="false" autofocus>
        <div class="row">
          <button id="gate-go" class="btn" style="min-height:40px;padding:0 22px;border:0;
                  border-radius:980px;background:var(--accent-blue,#0d6a7d);
                  color:var(--accent-on,#fff);font:inherit;font-size:.9rem;cursor:pointer">Continue</button>
        </div>
        <div class="msg ${message ? 'bad' : ''}" id="gate-msg">${message || ''}</div>
      </div>`;
    document.body.appendChild(g);
    const input = g.querySelector('#gate-input');
    const go = async () => {
      const v = input.value.trim();
      if (!v) return;
      g.querySelector('#gate-msg').className = 'msg';
      g.querySelector('#gate-msg').textContent = 'Checking…';
      const owner = await check(v);
      if (!owner) {
        g.querySelector('#gate-msg').className = 'msg bad';
        g.querySelector('#gate-msg').textContent = 'That key was not accepted.';
        input.select();
        return;
      }
      apiKey = v;
      try { localStorage.setItem(STORE, v); } catch (e) { /* private mode: session only */ }
      unlock(owner);
    };
    g.querySelector('#gate-go').addEventListener('click', go);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    input.focus();
  }

  async function start() {
    if (apiKey) {
      const owner = await check(apiKey);
      if (owner) { unlock(owner); return; }
      try { localStorage.removeItem(STORE); } catch (e) { /* ignore */ }
      apiKey = null;
      prompt('The stored key is no longer valid.');
      return;
    }
    prompt('');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
