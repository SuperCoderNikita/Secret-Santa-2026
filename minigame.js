// Family Secret Santa — Christmas chess minigame (bottom-right widget).
// Signing in here NEVER touches or reveals anyone's Secret Santa pick — it
// only checks the password. Server is the sole authority on legal chess moves.

(() => {
  const $ = (id) => document.getElementById(id);

  let token = null;
  let myName = null;
  let lobbyTimer = null;
  let gameTimer = null;

  // drag/selection state
  let selected = null; // square name, e.g. 'e2'
  let legalFrom = null; // list of legal destination squares for `selected`
  let dragGhost = null;
  let dragStart = null; // {x, y}
  let dragMoved = false;

  const PIECE_CHAR = { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚' };

  async function api(path, body) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    let data = {};
    try { data = await res.json(); } catch (e) { /* ignore */ }
    if (!res.ok) throw new Error(data.error || 'Something went wrong.');
    return data;
  }

  function showStep(stepId) {
    ['chess-login', 'chess-lobby', 'chess-game'].forEach((id) =>
      $(id).classList.toggle('hidden', id !== stepId));
  }

  function stopPolling() {
    clearInterval(lobbyTimer); lobbyTimer = null;
    clearInterval(gameTimer); gameTimer = null;
  }

  // ---------- panel open/close ----------
  function openPanel() {
    $('chess-panel').classList.remove('hidden');
    $('chess-toggle').setAttribute('aria-expanded', 'true');
    if (token) resumeAfterReopen();
  }
  function closePanel() {
    $('chess-panel').classList.add('hidden');
    $('chess-toggle').setAttribute('aria-expanded', 'false');
    stopPolling();
  }
  function resumeAfterReopen() {
    // figure out whether we're mid-game or in the lobby and restart the right poll
    api('/api/minigame/status', { token }).then(handleStatus).catch(() => {});
  }

  async function loadNames() {
    try {
      const s = await fetch('/api/state').then((r) => r.json());
      const sel = $('chess-name-select');
      sel.innerHTML = '<option value="">Select your name…</option>';
      s.family.forEach((n) => {
        const o = document.createElement('option');
        o.value = n; o.textContent = n;
        sel.appendChild(o);
      });
    } catch (e) { /* the login button will just fail with a clear error */ }
  }

  // ---------- sign in ----------
  async function chessLogin() {
    const name = $('chess-name-select').value;
    const password = $('chess-password').value;
    $('chess-login-error').textContent = '';
    if (!name || !password) { $('chess-login-error').textContent = 'Pick your name and type your password.'; return; }
    try {
      const r = await api('/api/minigame/login', { name, password });
      token = r.token;
      myName = r.name;
      $('chess-password').value = '';
      $('chess-who').textContent = myName;
      startLobbyPolling();
    } catch (e) {
      $('chess-login-error').textContent = e.message;
    }
  }

  function chessLogout() {
    token = null; myName = null;
    stopPolling();
    $('chess-password').value = '';
    $('chess-name-select').value = '';
    showStep('chess-login');
  }

  // ---------- lobby ----------
  function startLobbyPolling() {
    stopPolling();
    const poll = () => api('/api/minigame/status', { token }).then(handleStatus).catch(() => {});
    poll();
    lobbyTimer = setInterval(poll, 2000);
  }

  function handleStatus(data) {
    if (data.state === 'in_game') {
      enterGame(data);
      return;
    }
    showStep('chess-lobby');
    renderPeople(data.people, data.myChallenge);
  }

  function renderPeople(people, myChallenge) {
    const box = $('chess-people');
    box.innerHTML = '';
    people.forEach((p) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chess-person-btn' +
        (p.challengedMe ? ' challenged-me' : '') +
        (p.challengedByMe ? ' my-challenge' : '');
      btn.innerHTML = `<span>${p.name}</span><span class="badge">${
        p.challengedMe ? 'wants to play! tap to accept' : p.challengedByMe ? 'waiting…' : ''
      }</span>`;
      btn.addEventListener('click', () => challenge(p.name));
      box.appendChild(btn);
    });
    $('chess-waiting').classList.toggle('hidden', !myChallenge);
    if (myChallenge) $('chess-waiting-for').textContent = myChallenge;
  }

  async function challenge(opponent) {
    try {
      const r = await api('/api/minigame/challenge', { token, opponent });
      if (r.state === 'in_game') enterGame(r);
      else {
        $('chess-waiting').classList.remove('hidden');
        $('chess-waiting-for').textContent = r.opponent;
      }
    } catch (e) {
      $('chess-login-error').textContent = '';
      alert(e.message);
    }
  }

  // ---------- game ----------
  let currentGameId = null;

  function enterGame(data) {
    currentGameId = data.gameId;
    showStep('chess-game');
    renderGame(data);
    clearInterval(lobbyTimer); lobbyTimer = null;
    clearInterval(gameTimer);
    gameTimer = setInterval(() => {
      api('/api/minigame/game', { token, gameId: currentGameId }).then(renderGame).catch(() => {});
    }, 1300);
  }

  function statusLine(data) {
    if (data.status === 'checkmate') return `Checkmate! ${data.winner} wins! ♛`;
    if (data.status === 'stalemate') return 'Stalemate — a draw.';
    if (data.status === 'draw') return "It's a draw.";
    if (data.status === 'resigned') return `${data.winner} wins — opponent resigned.`;
    if (data.turn === data.color) return data.inCheck ? "Your move — you're in check!" : 'Your move';
    return `Waiting for ${data.opponent}…`;
  }

  function renderGame(data) {
    $('chess-status-line').textContent = statusLine(data);
    const finished = data.status !== 'ongoing';
    $('chess-resign-btn').classList.toggle('hidden', finished);
    $('chess-leave-btn').classList.toggle('hidden', !finished);

    legalFrom = data.legalMoves;
    buildBoard(data);
  }

  function squareName(row, col) {
    return 'abcdefgh'[col] + (8 - row);
  }

  function buildBoard(data) {
    const boardEl = $('chess-board');
    boardEl.innerHTML = '';
    const flip = data.color === 'b';
    const rows = flip ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
    const cols = flip ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
    const lastFrom = data.lastMove && data.lastMove.from;
    const lastTo = data.lastMove && data.lastMove.to;

    rows.forEach((r) => {
      cols.forEach((c) => {
        const sq = squareName(r, c);
        const cell = data.board[r][c];
        const div = document.createElement('div');
        div.className = 'chess-sq ' + ((r + c) % 2 === 0 ? 'light' : 'dark');
        if (sq === lastFrom || sq === lastTo) div.classList.add('last-move');
        if (sq === selected) div.classList.add('selected');
        if (selected && legalFrom && legalFrom[selected] && legalFrom[selected].includes(sq)) {
          div.classList.add('legal');
        }
        div.dataset.square = sq;

        if (cell) {
          const span = document.createElement('span');
          span.className = 'chess-piece ' + (cell.color === 'w' ? 'white' : 'black');
          span.textContent = PIECE_CHAR[cell.type];
          span.dataset.square = sq;
          div.appendChild(span);
        }
        div.addEventListener('pointerdown', (ev) => onSquarePointerDown(ev, sq, data));
        boardEl.appendChild(div);
      });
    });
  }

  // ---------- drag + tap-to-move, unified for mouse & touch ----------
  function onSquarePointerDown(ev, sq, data) {
    if (data.status !== 'ongoing' || data.turn !== data.color) return; // not my turn / game over
    ev.preventDefault();

    const cell = data.board[8 - parseInt(sq[1], 10)]['abcdefgh'.indexOf(sq[0])];

    // Case 1: a square is already selected and this is a legal destination -> move.
    if (selected && legalFrom && legalFrom[selected] && legalFrom[selected].includes(sq)) {
      submitMove(selected, sq);
      return;
    }

    // Case 2: selecting one of my own pieces that has legal moves -> start drag/selection.
    if (cell && cell.color === data.color && legalFrom && legalFrom[sq]) {
      selected = sq;
      dragMoved = false;
      dragStart = { x: ev.clientX, y: ev.clientY };
      buildBoard(data); // re-render to show highlight immediately

      const pieceEl = document.querySelector(`.chess-piece[data-square="${sq}"]`);
      const move = (moveEv) => onDragMove(moveEv, pieceEl, sq, data);
      const up = (upEv) => onDragUp(upEv, sq, data, move, up);
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up, { once: true });
      return;
    }

    // Case 3: clicked something irrelevant (empty square, opponent piece out of reach) -> clear.
    selected = null;
    buildBoard(data);
  }

  function onDragMove(ev, pieceEl, fromSq, data) {
    const dx = ev.clientX - dragStart.x, dy = ev.clientY - dragStart.y;
    if (!dragMoved && Math.hypot(dx, dy) < 5) return;
    dragMoved = true;

    if (!dragGhost) {
      dragGhost = document.createElement('span');
      dragGhost.className = 'chess-drag-ghost chess-piece ' + (pieceEl ? pieceEl.className.replace('chess-piece', '').trim() : '');
      dragGhost.textContent = pieceEl ? pieceEl.textContent : '';
      document.body.appendChild(dragGhost);
      if (pieceEl) pieceEl.classList.add('dragging');
    }
    dragGhost.style.left = ev.clientX + 'px';
    dragGhost.style.top = ev.clientY + 'px';
  }

  function onDragUp(ev, fromSq, data, moveHandler, upHandler) {
    document.removeEventListener('pointermove', moveHandler);

    const wasDrag = dragMoved;
    if (dragGhost) { dragGhost.remove(); dragGhost = null; }
    document.querySelectorAll('.chess-piece.dragging').forEach((el) => el.classList.remove('dragging'));

    if (wasDrag) {
      const el = document.elementFromPoint(ev.clientX, ev.clientY);
      const target = el && el.closest('.chess-sq');
      const toSq = target && target.dataset.square;
      if (toSq && legalFrom && legalFrom[fromSq] && legalFrom[fromSq].includes(toSq)) {
        submitMove(fromSq, toSq);
        return;
      }
      // dropped somewhere invalid — clear selection
      selected = null;
      buildBoard(data);
    }
    // a plain tap (no real drag): leave `selected` as-is so the next tap can complete the move
  }

  async function submitMove(from, to) {
    selected = null;
    try {
      const r = await api('/api/minigame/move', { token, gameId: currentGameId, from, to, promotion: 'q' });
      renderGame(r);
    } catch (e) {
      try {
        const r = await api('/api/minigame/game', { token, gameId: currentGameId });
        renderGame(r);
      } catch (_) { /* ignore */ }
    }
  }

  async function resign() {
    if (!confirm('Resign this game?')) return;
    try {
      const r = await api('/api/minigame/resign', { token, gameId: currentGameId });
      renderGame(r);
    } catch (e) { /* ignore */ }
  }

  async function leaveGame() {
    clearInterval(gameTimer); gameTimer = null;
    try { await api('/api/minigame/leave', { token }); } catch (e) { /* ignore */ }
    startLobbyPolling();
  }

  // ---------- wire up ----------
  $('chess-toggle').addEventListener('click', () => {
    const open = $('chess-panel').classList.contains('hidden');
    if (open) { loadNames(); openPanel(); } else closePanel();
  });
  $('chess-close').addEventListener('click', closePanel);
  $('chess-login-btn').addEventListener('click', chessLogin);
  $('chess-logout-btn').addEventListener('click', chessLogout);
  $('chess-resign-btn').addEventListener('click', resign);
  $('chess-leave-btn').addEventListener('click', leaveGame);
  $('chess-password').addEventListener('keydown', (e) => { if (e.key === 'Enter') chessLogin(); });
})();