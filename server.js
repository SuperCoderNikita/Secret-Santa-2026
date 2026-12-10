// Family Secret Santa server — no dependencies, just Node 16+.
// Run:  node server.js     (then open http://localhost:3000)
//
// How it works:
//  - When the server first starts it randomly assigns everyone a person (nobody gets themselves),
//    and randomly chooses who also gets the EXTRA person.
//  - Each person's assignment is ENCRYPTED with a key made from THEIR password, then the
//    plain-text version is thrown away. data.json only holds scrambled data.
//  - The server can only unscramble someone's pick when they log in with their password.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ====== EDIT THESE ======
// The 6 main family members (they give AND receive) and the password each one signs in with.
const FAMILY = {
  Dad: '3344',
  Mom: '5678',
  Nikita: '1290',
  Oliver: '6768',
  Liza: '2631',
  Grandma: '1114',
};
const EXTRA = 'Archie'; // receives a gift only, does not give one
// ========================

const NAMES = Object.keys(FAMILY);
const PORT = process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const ADMIN_KEY = process.env.ADMIN_KEY || ''; // set this to enable POST /api/reset

if (NAMES.length < 2) throw new Error('Need at least 2 family members.');
for (const n of NAMES) {
  if (typeof FAMILY[n] !== 'string' || FAMILY[n].length < 4) {
    throw new Error(`Password for ${n} must be at least 4 characters.`);
  }
}

// ---------- encryption ----------
// Each pick is locked with AES-256-GCM using a key derived (scrypt) from that person's password.
function encrypt(name, password, payload) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(password, salt, 32);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(name)); // ties the box to this person's name
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return {
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}

function decrypt(name, password, box) {
  try {
    const key = crypto.scryptSync(password, Buffer.from(box.salt, 'base64'), 32);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
    decipher.setAAD(Buffer.from(name));
    decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
    const out = Buffer.concat([decipher.update(Buffer.from(box.data, 'base64')), decipher.final()]);
    return JSON.parse(out.toString('utf8'));
  } catch (e) {
    return null; // wrong password (or data was tampered with)
  }
}

// ---------- state ----------
// Random shuffle where nobody ends up with themselves.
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
  // Nothing readable is kept: only encrypted boxes + who has opened theirs.
  return { version: 2, boxes, opened: {} };
}

function saveState(s) {
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    const sameNames =
      s && s.version === 2 && s.boxes &&
      Object.keys(s.boxes).sort().join('|') === [...NAMES].sort().join('|');
    if (sameNames) return s;
    console.log('data.json is from an older version or a different family list — creating a fresh one.');
  } catch (e) { /* no file yet */ }
  const s = generateState();
  saveState(s);
  return s;
}

let state = loadState();

// ---------- login attempt limiting ----------
const fails = new Map(); // "ip|name" -> { count, until }
const MAX_FAILS = 8;
const LOCK_MS = 10 * 60 * 1000;
const clientIp = (req) =>
  (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || 'unknown';
const isLocked = (k) => { const f = fails.get(k); return !!f && f.count >= MAX_FAILS && Date.now() < f.until; };
function recordFail(k) {
  const now = Date.now();
  let f = fails.get(k);
  if (!f || now > f.until) f = { count: 0, until: 0 };
  f.count++;
  f.until = now + LOCK_MS;
  fails.set(k, f);
}

// ---------- helpers ----------
const canon = (name) =>
  NAMES.find((n) => n.toLowerCase() === String(name || '').trim().toLowerCase());

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
};

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 10000) { reject(new Error('too large')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); }
    });
  });
}

// ---------- http ----------
const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];

  if (req.method === 'GET' && STATIC[url]) {
    const [file, type] = STATIC[url];
    return fs.readFile(path.join(__dirname, file), (err, buf) =>
      err ? send(res, 404, 'Not found', 'text/plain') : send(res, 200, buf, type));
  }

  // public status: names and who has opened their pick (never who got whom)
  if (req.method === 'GET' && url === '/api/state') {
    return send(res, 200, {
      family: NAMES,
      opened: NAMES.filter((n) => state.opened[n]),
    });
  }

  if (req.method === 'POST' && (url === '/api/login' || url === '/api/reset')) {
    let body;
    try { body = await readBody(req); } catch (e) { return send(res, 400, { error: 'Bad request.' }); }

    if (url === '/api/reset') {
      const ok = ADMIN_KEY && crypto.timingSafeEqual(sha(body.key), sha(ADMIN_KEY));
      if (!ok) return send(res, 403, { error: 'Not allowed.' });
      state = generateState();
      saveState(state);
      return send(res, 200, { ok: true });
    }

    // /api/login — checks the password by trying to unlock that person's box
    const name = canon(body.name);
    if (!name) return send(res, 404, { error: "Hmm, that name isn't on the family list." });

    const key = clientIp(req) + '|' + name;
    if (isLocked(key)) return send(res, 429, { error: 'Too many wrong passwords. Try again in 10 minutes.' });

    const result = decrypt(name, String(body.password || ''), state.boxes[name]);
    if (!result) {
      recordFail(key);
      return send(res, 401, { error: 'Wrong password.' });
    }
    fails.delete(key);

    if (!state.opened[name]) {
      state.opened[name] = true;
      saveState(state);
    }
    return send(res, 200, { receiver: result.receiver, extra: result.extra });
  }

  send(res, 404, 'Not found', 'text/plain');
});

server.listen(PORT, () => console.log(`🎄 Secret Santa running on port ${PORT}`));