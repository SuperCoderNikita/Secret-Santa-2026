// Family Secret Santa — front-end logic.
// Picks are assigned randomly by the server; this file just handles sign-in and the reveal.

(() => {
  const $ = (id) => document.getElementById(id);
  const steps = ['step-name', 'step-result'];

  let family = [];

  // ---------- helpers ----------
  async function api(path, body) {
    const opts = body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {};
    const res = await fetch(path, opts);
    let data = {};
    try { data = await res.json(); } catch (e) { /* ignore */ }
    if (!res.ok) throw new Error(data.error || 'Something went wrong.');
    return data;
  }

  function show(stepId) {
    steps.forEach((s) => $(s).classList.toggle('hidden', s !== stepId));
  }

  // ---------- snow ----------
  function makeSnow() {
    const flakes = ['❄', '❅', '❆', '•'];
    const box = $('snow');
    for (let i = 0; i < 40; i++) {
      const f = document.createElement('span');
      f.className = 'flake';
      f.textContent = flakes[Math.floor(Math.random() * flakes.length)];
      f.style.left = Math.random() * 100 + 'vw';
      f.style.fontSize = 10 + Math.random() * 18 + 'px';
      f.style.animationDuration = 8 + Math.random() * 12 + 's';
      f.style.animationDelay = -Math.random() * 20 + 's';
      f.style.setProperty('--drift', (Math.random() * 80 - 40) + 'px');
      f.style.opacity = 0.4 + Math.random() * 0.6;
      box.appendChild(f);
    }
  }

  // ---------- status / progress ----------
  function updateLoginButton() {
    $('login-btn').disabled = !($('name-select').value && $('password').value);
  }

  function renderNames(opened) {
    const sel = $('name-select');
    const current = sel.value; // keep the selection when the list refreshes
    sel.innerHTML = '<option value="">Select your name…</option>';
    family.forEach((n) => {
      const opt = document.createElement('option');
      opt.value = n;
      opt.textContent = opened.includes(n) ? n + ' ✓' : n;
      sel.appendChild(opt);
    });
    if (family.includes(current)) sel.value = current;
    updateLoginButton();
  }

  async function refreshState() {
    try {
      const s = await api('/api/state');
      family = s.family;
      const done = s.opened.length;
      $('progress-bar').style.width = (done / family.length) * 100 + '%';
      $('progress-text').textContent =
        done === family.length
          ? '🎉 Everyone has their Secret Santa! Happy gifting!'
          : `${done} of ${family.length} have found out their Secret Santa`;
      if (!$('step-name').classList.contains('hidden')) renderNames(s.opened);
    } catch (e) {
      $('progress-text').textContent = "Can't reach the server right now…";
    }
  }

  // ---------- sign in ----------
  async function signIn(ev) {
    ev.preventDefault();
    const name = $('name-select').value;
    const password = $('password').value;
    if (!name || !password) return;
    $('name-error').textContent = '';
    $('login-btn').disabled = true;
    try {
      const r = await api('/api/login', { name, password });
      $('password').value = '';
      showResult(r);
      refreshState();
    } catch (e) {
      $('name-error').textContent = e.message;
      $('password').select();
      updateLoginButton();
    }
  }

  // ---------- reveal ----------
  function showResult(r) {
    $('gift-box').classList.remove('open', 'hidden');
    $('reveal').classList.add('hidden');
    $('result-name').textContent = r.receiver;
    if (r.extra) {
      $('extra-name').textContent = r.extra;
      $('extra-box').classList.remove('hidden');
    } else {
      $('extra-box').classList.add('hidden');
    }
    show('step-result');
  }

  function reveal() {
    $('gift-box').classList.add('open');
    setTimeout(() => {
      $('gift-box').classList.add('hidden');
      $('reveal').classList.remove('hidden');
    }, 600);
  }

  function reset() {
    // clear everything sensitive from the page
    $('result-name').textContent = '';
    $('extra-name').textContent = '';
    $('password').value = '';
    $('name-select').value = '';
    $('reveal').classList.add('hidden');
    show('step-name');
    updateLoginButton();
    refreshState();
  }

  // ---------- wire up ----------
  $('login-form').addEventListener('submit', signIn);
  $('name-select').addEventListener('change', () => { $('name-error').textContent = ''; updateLoginButton(); });
  $('password').addEventListener('input', () => { $('name-error').textContent = ''; updateLoginButton(); });
  $('reveal-btn').addEventListener('click', reveal);
  $('done-btn').addEventListener('click', reset);

  makeSnow();
  refreshState();
  setInterval(() => {
    if (!$('step-name').classList.contains('hidden')) refreshState();
  }, 10000);
})();