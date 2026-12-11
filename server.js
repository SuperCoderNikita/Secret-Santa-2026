// Family Secret Santa server — GitHub-backed storage.
// Run: node server.js

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const { Chess } = require('chess.js');

// ====== FAMILY SETTINGS ======
const FAMILY = {
  Dad: '5622',
  Mom: '8732',
  Nikita: '1354',
  Oliver: '1253',
  Liza: '9865',
  Grandma: '1345',
};

const EXTRA = 'Archie';
// =============================

const NAMES = Object.keys(FAMILY);
const PORT = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY || '';

// GitHub settings — configured in Render Environment.
const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const GITHUB_OWNER = process.env.GITHUB_OWNER;
const GITHUB_REPO = process.env.GITHUB_REPO;
const GITHUB_BRANCH = process.env.GITHUB_BRANCH || 'main';

if (NAMES.length < 2) {
  throw new Error('Need at least 2 family members.');
}

for (const n of NAMES) {
  if (typeof FAMILY[n] !== 'string' || FAMILY[n].length < 4) {
    throw new Error(`Password for ${n} must be at least 4 characters.`);
  }
}

if (!GITHUB_TOKEN || !GITHUB_OWNER || !GITHUB_REPO) {
  throw new Error(
    'Missing GitHub settings. Check GITHUB_TOKEN, GITHUB_OWNER and GITHUB_REPO in Render.'
  );
}

// ---------- encryption ----------

function encrypt(name, password, payload) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(password, salt, 32);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

  cipher.setAAD(Buffer.from(name));

  const data = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ]);

  return {
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}

function decrypt(name, password, box) {
  try {
    const key = crypto.scryptSync(
      password,
      Buffer.from(box.salt, 'base64'),
      32
    );

    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(box.iv, 'base64')
    );

    decipher.setAAD(Buffer.from(name));
    decipher.setAuthTag(Buffer.from(box.tag, 'base64'));

    const out = Buffer.concat([
      decipher.update(Buffer.from(box.data, 'base64')),
      decipher.final(),
    ]);

    return JSON.parse(out.toString('utf8'));
  } catch (e) {
    return null;
  }
}

// ---------- state generation ----------

function derangement(names) {
  for (;;) {
    const t = [...names];

    for (let i = t.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1);
      [t[i], t[j]] = [t[j], t[i]];
    }

    if (t.every((r, i) => r !== names[i])) return t;
  }
}

function generateState() {
  const targets = derangement(NAMES);
  const bonusGiver = NAMES[crypto.randomInt(NAMES.length)];
  const boxes = {};

  NAMES.forEach((giver, i) => {
    boxes[giver] = encrypt(giver, FAMILY[giver], {
      receiver: targets[i],
      extra: giver === bonusGiver ? EXTRA : null,
    });
  });

  return { version: 2, boxes, opened: {} };
}

// ---------- GitHub storage ----------

const GITHUB_FILE_URL =
  `https://api.github.com/repos/${encodeURIComponent(GITHUB_OWNER)}` +
  `/${encodeURIComponent(GITHUB_REPO)}/contents/data.json`;

function githubRequest(method, url, body) {
  return new Promise((resolve, reject) => {
    const options = {
      method,
      headers: {
        'Authorization': `Bearer ${GITHUB_TOKEN}`,
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'Secret-Santa-App',
      },
    };

    if (body) {
      options.headers['Content-Type'] = 'application/json';
    }

    const req = https.request(url, options, (res) => {
      let data = '';

      res.on('data', (chunk) => {
        data += chunk;
      });

      res.on('end', () => {
        let result;

        try {
          result = data ? JSON.parse(data) : {};
        } catch (e) {
          return reject(new Error('GitHub returned an invalid response.'));
        }

        if (res.statusCode < 200 || res.statusCode >= 300) {
          const message = result.message || `HTTP ${res.statusCode}`;
          return reject(new Error(`GitHub API error: ${message}`));
        }

        resolve(result);
      });
    });

    req.on('error', reject);

    req.setTimeout(15000, () => {
      req.destroy(new Error('GitHub request timed out.'));
    });

    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function validateState(s) {
  const sameNames =
    s &&
    s.version === 2 &&
    s.boxes &&
    Object.keys(s.boxes).sort().join('|') ===
      [...NAMES].sort().join('|');

  if (!sameNames) {
    throw new Error(
      'GitHub data.json is invalid or has a different family list. No data was changed.'
    );
  }

  if (
    !s.opened ||
    typeof s.opened !== 'object' ||
    Array.isArray(s.opened)
  ) {
    throw new Error('GitHub data.json has an invalid opened section.');
  }

  for (const name of NAMES) {
    const box = s.boxes[name];

    if (!box || !box.salt || !box.iv || !box.tag || !box.data) {
      throw new Error(`The encrypted data for ${name} is incomplete.`);
    }
  }

  return s;
}

async function loadStateFromGitHub() {
  const url = `${GITHUB_FILE_URL}?ref=${encodeURIComponent(GITHUB_BRANCH)}`;
  const file = await githubRequest('GET', url);

  if (!file.content || !file.sha) {
    throw new Error('GitHub data.json is missing content or a file SHA.');
  }

  const json = Buffer.from(
    file.content.replace(/\s/g, ''),
    'base64'
  ).toString('utf8');

  const savedState = validateState(JSON.parse(json));

  console.log('Loaded Secret Santa data from GitHub.');
  return savedState;
}

async function saveStateToGitHub(newState) {
  let file = null;

  try {
    file = await githubRequest(
      'GET',
      `${GITHUB_FILE_URL}?ref=${encodeURIComponent(GITHUB_BRANCH)}`
    );
  } catch (e) {
    if (!e.message.includes('Not Found')) {
      throw e;
    }
  }

  const content = Buffer.from(
    JSON.stringify(newState, null, 2)
  ).toString('base64');

  const body = {
    message: 'Update Secret Santa data',
    content,
    branch: GITHUB_BRANCH,
  };

  // Only include SHA when updating an existing file.
  if (file && file.sha) {
    body.sha = file.sha;
  }

  await githubRequest('PUT', GITHUB_FILE_URL, body);

  console.log('Saved Secret Santa data to GitHub.');
}

// ---------- safe, serialized updates ----------

// Prevents two people opening their picks at the same time from
// accidentally overwriting each other's progress.
let writeQueue = Promise.resolve();

function updateState(change) {
  const task = writeQueue.then(async () => {
    const nextState = change(state);

    // Only update the in-memory state after GitHub confirms the save.
    await saveStateToGitHub(nextState);
    state = nextState;
  });

  // Keep the queue usable even if one save fails.
  writeQueue = task.catch((err) => {
    console.error('Could not save Secret Santa data:', err.message);
  });

  return task;
}

// ---------- login attempt limiting ----------

const fails = new Map();
const MAX_FAILS = 8;
const LOCK_MS = 10 * 60 * 1000;

const clientIp = (req) =>
  (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
  req.socket.remoteAddress ||
  'unknown';

const isLocked = (k) => {
  const f = fails.get(k);
  return !!f && f.count >= MAX_FAILS && Date.now() < f.until;
};

function recordFail(k) {
  const now = Date.now();
  let f = fails.get(k);

  if (!f || now > f.until) {
    f = { count: 0, until: 0 };
  }

  f.count++;
  f.until = now + LOCK_MS;
  fails.set(k, f);
}

// ---------- helpers ----------

const canon = (name) =>
  NAMES.find(
    (n) => n.toLowerCase() === String(name || '').trim().toLowerCase()
  );

const sha = (s) =>
  crypto.createHash('sha256').update(String(s)).digest();

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
  '/minigame.js': ['minigame.js', 'application/javascript; charset=utf-8'],
};

// ---------- chess minigame (all in-memory, nothing is saved to GitHub) ----------
// Sessions prove "I am this family member" for the minigame WITHOUT ever touching
// the Secret Santa pick or the `opened` flag — logging in to play chess never
// reveals or marks anyone's gift pick.

const MG_SESSION_TTL = 6 * 60 * 60 * 1000; // 6 hours
const MG_GAME_IDLE_TTL = 3 * 60 * 60 * 1000; // 3 hours of no moves = abandoned

const mgSessions = new Map(); // token -> { name, expires }
const mgChallenges = new Map(); // name -> name they've challenged
const mgGames = new Map(); // gameId -> { chess, white, black, status, winner, lastMoveAt, lastMove }
const mgPlayerGame = new Map(); // name -> gameId

function mgCleanup() {
  const now = Date.now();
  for (const [token, s] of mgSessions) if (now > s.expires) mgSessions.delete(token);
  for (const [id, g] of mgGames) {
    if (now - g.lastMoveAt > MG_GAME_IDLE_TTL) {
      mgGames.delete(id);
      if (mgPlayerGame.get(g.white) === id) mgPlayerGame.delete(g.white);
      if (mgPlayerGame.get(g.black) === id) mgPlayerGame.delete(g.black);
    }
  }
}
setInterval(mgCleanup, 10 * 60 * 1000).unref();

function mgAuth(token) {
  const s = mgSessions.get(token);
  if (!s || Date.now() > s.expires) return null;
  s.expires = Date.now() + MG_SESSION_TTL; // sliding expiry while active
  return s.name;
}

function mgMakeGame(a, b) {
  const white = crypto.randomInt(2) === 0 ? a : b;
  const black = white === a ? b : a;
  const id = crypto.randomBytes(12).toString('hex');
  const game = { chess: new Chess(), white, black, status: 'ongoing', winner: null, lastMoveAt: Date.now(), lastMove: null };
  mgGames.set(id, game);
  mgPlayerGame.set(a, id);
  mgPlayerGame.set(b, id);
  mgChallenges.delete(a);
  mgChallenges.delete(b);
  return id;
}

function mgGameView(game, gameId, name) {
  const color = game.white === name ? 'w' : 'b';
  const opponent = game.white === name ? game.black : game.white;

  // Legal moves for the side to move, grouped by origin square — lets the
  // client show "you can go here" dots with zero extra round-trips, while
  // the server (chess.js) stays the sole authority on what's actually legal.
  let legalMoves = null;
  if (game.status === 'ongoing' && game.chess.turn() === color) {
    legalMoves = {};
    for (const m of game.chess.moves({ verbose: true })) {
      (legalMoves[m.from] = legalMoves[m.from] || []).push(m.to);
    }
  }

  return {
    gameId,
    color,
    opponent,
    turn: game.chess.turn(),
    board: game.chess.board(),
    inCheck: game.chess.inCheck(),
    status: game.status, // 'ongoing' | 'checkmate' | 'draw' | 'stalemate' | 'resigned'
    winner: game.winner,
    lastMove: game.lastMove,
    legalMoves,
  };
}

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
  });

  res.end(
    typeof body === 'string' || Buffer.isBuffer(body)
      ? body
      : JSON.stringify(body)
  );
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';

    req.on('data', (c) => {
      data += c;

      if (data.length > 10000) {
        reject(new Error('too large'));
        req.destroy();
      }
    });

    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (e) {
        reject(e);
      }
    });
  });
}

// ---------- HTTP server ----------

const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];

  if (req.method === 'GET' && STATIC[url]) {
    const [file, type] = STATIC[url];

    return fs.readFile(path.join(__dirname, file), (err, buf) =>
      err
        ? send(res, 404, 'Not found', 'text/plain')
        : send(res, 200, buf, type)
    );
  }

  // Public status: names and who has opened their pick.
  if (req.method === 'GET' && url === '/api/state') {
    return send(res, 200, {
      family: NAMES,
      opened: NAMES.filter((n) => state.opened[n]),
    });
  }

  if (
    req.method === 'POST' &&
    (url === '/api/login' || url === '/api/reset')
  ) {
    let body;

    try {
      body = await readBody(req);
    } catch (e) {
      return send(res, 400, { error: 'Bad request.' });
    }

    // Admin reset.
    if (url === '/api/reset') {
      const ok =
        ADMIN_KEY &&
        crypto.timingSafeEqual(sha(body.key), sha(ADMIN_KEY));

      if (!ok) {
        return send(res, 403, { error: 'Not allowed.' });
      }

      try {
        await updateState(() => generateState());
        return send(res, 200, { ok: true });
      } catch (e) {
        return send(res, 503, {
          error: 'Could not save the reset to GitHub. No changes were made.',
        });
      }
    }

    // Login: unlock the person's encrypted pick.
    const name = canon(body.name);

    if (!name) {
      return send(res, 404, {
        error: "Hmm, that name isn't on the family list.",
      });
    }

    const key = clientIp(req) + '|' + name;

    if (isLocked(key)) {
      return send(res, 429, {
        error: 'Too many wrong passwords. Try again in 10 minutes.',
      });
    }

    const result = decrypt(
      name,
      String(body.password || ''),
      state.boxes[name]
    );

    if (!result) {
      recordFail(key);
      return send(res, 401, { error: 'Wrong password.' });
    }

    fails.delete(key);

    // Save the opened status before revealing the pick to the browser.
    if (!state.opened[name]) {
      try {
        await updateState((current) => {
          const next = JSON.parse(JSON.stringify(current));
          next.opened[name] = true;
          return next;
        });
      } catch (e) {
        return send(res, 503, {
          error: 'Your pick could not be saved. Please try again.',
        });
      }
    }

    return send(res, 200, {
      receiver: result.receiver,
      extra: result.extra,
    });
  }

  // ---------- chess minigame routes ----------
  const MG_ROUTES = [
    '/api/minigame/login', '/api/minigame/status', '/api/minigame/challenge',
    '/api/minigame/game', '/api/minigame/move', '/api/minigame/resign', '/api/minigame/leave',
  ];

  if (req.method === 'POST' && MG_ROUTES.includes(url)) {
    let body;
    try { body = await readBody(req); } catch (e) { return send(res, 400, { error: 'Bad request.' }); }

    // --- sign in: proves identity via the SAME password, but never decrypts/reveals
    //     the Secret Santa pick and never marks it opened or saves to GitHub.
    if (url === '/api/minigame/login') {
      const name = canon(body.name);
      if (!name) return send(res, 404, { error: "Hmm, that name isn't on the family list." });

      const key = clientIp(req) + '|' + name;
      if (isLocked(key)) {
        return send(res, 429, { error: 'Too many wrong passwords. Try again in 10 minutes.' });
      }

      const result = decrypt(name, String(body.password || ''), state.boxes[name]);
      if (!result) {
        recordFail(key);
        return send(res, 401, { error: 'Wrong password.' });
      }
      fails.delete(key);

      const token = crypto.randomBytes(24).toString('hex');
      mgSessions.set(token, { name, expires: Date.now() + MG_SESSION_TTL });
      return send(res, 200, { token, name });
    }

    const name = mgAuth(body.token);
    if (!name) return send(res, 401, { error: 'Please sign in again.' });

    if (url === '/api/minigame/status') {
      const gameId = mgPlayerGame.get(name);
      if (gameId && mgGames.has(gameId)) {
        return send(res, 200, { state: 'in_game', ...mgGameView(mgGames.get(gameId), gameId, name) });
      }
      const myChallenge = mgChallenges.get(name) || null;
      const people = NAMES.filter((n) => n !== name).map((n) => ({
        name: n,
        challengedByMe: myChallenge === n,
        challengedMe: mgChallenges.get(n) === name,
      }));
      return send(res, 200, { state: 'lobby', people, myChallenge });
    }

    if (url === '/api/minigame/challenge') {
      if (mgPlayerGame.has(name)) {
        const gameId = mgPlayerGame.get(name);
        return send(res, 200, { state: 'in_game', ...mgGameView(mgGames.get(gameId), gameId, name) });
      }
      const opponent = canon(body.opponent);
      if (!opponent || opponent === name) return send(res, 400, { error: 'Pick a different family member.' });

      mgChallenges.set(name, opponent);

      if (mgChallenges.get(opponent) === name) {
        const gameId = mgMakeGame(name, opponent);
        return send(res, 200, { state: 'in_game', ...mgGameView(mgGames.get(gameId), gameId, name) });
      }
      return send(res, 200, { state: 'waiting', opponent });
    }

    if (url === '/api/minigame/game') {
      const game = mgGames.get(body.gameId);
      if (!game || (game.white !== name && game.black !== name)) {
        return send(res, 404, { error: 'That game is gone.' });
      }
      return send(res, 200, mgGameView(game, body.gameId, name));
    }

    if (url === '/api/minigame/move') {
      const game = mgGames.get(body.gameId);
      if (!game || (game.white !== name && game.black !== name)) {
        return send(res, 404, { error: 'That game is gone.' });
      }
      if (game.status !== 'ongoing') return send(res, 409, { error: 'That game has already ended.' });

      const myColor = game.white === name ? 'w' : 'b';
      if (game.chess.turn() !== myColor) return send(res, 409, { error: "It's not your turn." });

      try {
        const move = game.chess.move({
          from: String(body.from || ''),
          to: String(body.to || ''),
          promotion: body.promotion || 'q',
        });
        game.lastMove = { from: move.from, to: move.to };
      } catch (e) {
        return send(res, 400, { error: 'Illegal move.' });
      }

      game.lastMoveAt = Date.now();
      if (game.chess.isCheckmate()) {
        game.status = 'checkmate';
        game.winner = name; // the mover just delivered checkmate
      } else if (game.chess.isStalemate()) {
        game.status = 'stalemate';
      } else if (game.chess.isDraw()) {
        game.status = 'draw';
      }

      return send(res, 200, mgGameView(game, body.gameId, name));
    }

    if (url === '/api/minigame/resign') {
      const game = mgGames.get(body.gameId);
      if (!game || (game.white !== name && game.black !== name)) {
        return send(res, 404, { error: 'That game is gone.' });
      }
      if (game.status === 'ongoing') {
        game.status = 'resigned';
        game.winner = game.white === name ? game.black : game.white;
        game.lastMoveAt = Date.now();
      }
      return send(res, 200, mgGameView(game, body.gameId, name));
    }

    // Leave a FINISHED game and return to the lobby. (Can't dodge a loss by
    // "leaving" an ongoing game — that has to go through /resign instead.)
    if (url === '/api/minigame/leave') {
      const gameId = mgPlayerGame.get(name);
      const game = gameId && mgGames.get(gameId);
      if (game && game.status === 'ongoing') {
        return send(res, 409, { error: 'Resign first if you want to leave an ongoing game.' });
      }
      if (gameId) {
        mgPlayerGame.delete(name);
        if (game && !mgPlayerGame.has(game.white) && !mgPlayerGame.has(game.black)) {
          mgGames.delete(gameId);
        }
      }
      return send(res, 200, { state: 'lobby' });
    }
  }

  send(res, 404, 'Not found', 'text/plain');
});

// ---------- startup ----------

// Do not start accepting requests until GitHub data has loaded successfully.
// Never generate replacement assignments just because GitHub is unavailable.

async function start() {
  try {
    try {
      // First, try loading the existing assignments.
      state = await loadStateFromGitHub();

    } catch (e) {
      // If data.json doesn't exist, create a new draw.
      if (!e.message.includes('Not Found')) {
        throw e;
      }

      console.log('data.json not found. Generating new assignments...');

      const newState = generateState();

      // Create data.json on GitHub.
      await saveStateToGitHub(newState);

      state = newState;

      console.log('Created new Secret Santa data on GitHub.');
    }

    server.listen(PORT, () => {
      console.log(`Secret Santa running on port ${PORT}`);
    });

  } catch (e) {
    console.error('Could not load or create Secret Santa data:');
    console.error(e.message);
    process.exit(1);
  }
}

start();