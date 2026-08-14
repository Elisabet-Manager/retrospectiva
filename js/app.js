// ============================================================
//  Retrosip — juego de cartas anónimo para retrospectivas
// ============================================================
import { firebaseConfig } from './firebase-config.js?v=17';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getDatabase, ref, onValue, set, update, push, runTransaction, onDisconnect, get
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js';

// ---------- constantes ----------
// 30 animales para equipos grandes (cada uno solo puede usarlo UNA persona)
const ANIMALS = ['🦊','🐼','🐸','🦁','🐙','🦄','🐢','🐧','🦜','🐬','🐨','🐝','🐯','🦉','🐹','🦋','🐺','🦝','🐰','🦥','🐳','🦩','🐞','🐴','🐷','🐮','🐔','🦅','🦔','🐘'];
const REACTIONS = ['👍','❤️','👏','💡','🔥'];
const SHUFFLE_MS = 1300;
const PHASE_LABEL = {
  lobby: '🛋️ Sala de espera',
  write_r0: '🎲 Ronda de prueba — escribiendo', reveal_r0: '🎲 Ronda de prueba — descubriendo',
  write_r1: '✍️ Ronda 1 — escribiendo', reveal_r1: '🃏 Ronda 1 — descubriendo',
  extra_r1: '💬 Comentarios extras', reveal_r1x: '✨ Cartas nuevas',
  write_r2: '✍️ Ronda 2 — escribiendo', reveal_r2: '🃏 Ronda 2 — descubriendo',
  extra_r2: '💬 Comentarios extras', reveal_r2x: '✨ Cartas nuevas',
  dotvote: '🎯 Votación final', results: '🏆 Resultados de la votación', finished: '🎆 ¡Retro terminada!',
  setup: '🛠️ Preparando la retro',
};
const SEG_OF_PHASE = {
  write_r0: 'r0', reveal_r0: 'r0',
  write_r1: 'r1', reveal_r1: 'r1', extra_r1: 'r1x', reveal_r1x: 'r1x',
  write_r2: 'r2', reveal_r2: 'r2', extra_r2: 'r2x', reveal_r2x: 'r2x',
  dotvote: 'dv',
};
const WRITE_PHASE_OF_SEG = { r0: 'write_r0', r1: 'write_r1', r2: 'write_r2', r1x: 'extra_r1', r2x: 'extra_r2', dv: 'dotvote' };
const DOT_POINTS = 3;
const TOP_VOTE = 5; // solo se votan las 5 propuestas más comentadas de la ronda 2
const SEG_TITLES = {
  r0: 'Ronda de prueba · ¿Cómo estás hoy?',
  r1: 'Ronda 1 · ¿Qué hicimos bien?', r1x: 'Extras de la ronda 1',
  r2: 'Ronda 2 · ¿En qué podemos mejorar?', r2x: 'Extras de la ronda 2',
};
const ALL_SEGS = ['r0', 'r1', 'r1x', 'r2', 'r2x'];

// ---------- lista fija del equipo ----------
// Vive en games/_equipo/roster: las reglas de Firebase solo dejan escribir bajo games/<id>,
// así que este "id" reservado hace de cajón compartido para la lista de siempre
// (editable desde el formulario y disponible desde cualquier ordenador).
const ROSTER_GID = '_equipo';
const TEAM_SEED = [
  ['Haidee', '¡Gracias por estar siempre ahí!'],
  ['Valladares', '¡Gracias por estar SIEMPRE disponible y ser la cabeza más pensante de todo el proyecto! 😉'],
  ['Cruz', '¡Gracias por tu rapidez y valor! Eres un máquina 😎'],
  ['Yohangel', '¡Gracias por tu disposición a todo!'],
  ['Lozada', '¡Gracias por tu humor y alegría!'],
  ['María', '¡Gracias por hacer TANTO! Eres una máquina 🥳'],
  ['Rubén', '¡Gracias por comunicar más!'],
  ['Germán', '¡Gracias por tus ganas de crecer y aportar más!'],
  ['Brandom', '¡Gracias por siempre estar disponible para más!'],
  ['Jhonaider', '¡Gracias por conectarte a las reuniones! 😂❤️'],
  ['Bianca', '¡Gracias por tu creatividad!'],
  ['Antonio', '¡Gracias por tu disposición!'],
  ['Jhon', '¡Gracias por tu apoyo!'],
  ['Mariale', '¡Gracias por tus aporte divertido!'],
];

// ---------- estado global ----------
let db = null;
let gid = null;          // id de la partida
let S = null;            // snapshot actual de la partida
let me = null;           // {pid, adminKey?}
let currentViewKey = ''; // para no reconstruir la vista mientras se escribe
let dynamicUpdate = null;
let timerInterval = null;
let timeUpAt = 0;        // marca local del último "tiempo cumplido" avisado
let editing = false;     // el jugador está editando su carta ya enviada
let summaryMode = false;
let unsubGame = null;
let shuffleSoundAt = 0;

const $ = (sel, el = document) => el.querySelector(sel);
const app = $('#app');

// ---------- utilidades ----------
const rand = (n = 10) => Array.from(crypto.getRandomValues(new Uint8Array(n))).map(b => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// texto de los jugadores: conserva saltos de línea (máx. 2 seguidos), sin permitir HTML
const fmt = s => esc(String(s ?? '').trim().replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n'));
// baraja de verdad: Fisher-Yates con aleatoriedad criptográfica y, si sale igual que estaba, se vuelve a barajar
const randInt = n => n > 1 ? crypto.getRandomValues(new Uint32Array(1))[0] % n : 0;
const pickOne = a => a[randInt(a.length)];
const shuffleOnce = a => { const x = [...a]; for (let i = x.length - 1; i > 0; i--) { const j = randInt(i + 1); [x[i], x[j]] = [x[j], x[i]]; } return x; };
const shuffle = a => {
  if (a.length < 2) return [...a];
  let x = shuffleOnce(a);
  for (let t = 0; t < 6 && x.every((v, i) => v === a[i]); t++) x = shuffleOnce(a);
  return x;
};

function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  $('#toast-zone').appendChild(t);
  setTimeout(() => t.remove(), 3200);
}

function showModal(html) {
  const ov = document.createElement('div');
  ov.className = 'modal-overlay';
  ov.innerHTML = `<div class="modal-box"><button class="icon-btn modal-close" title="Cerrar">✖</button>${html}</div>`;
  ov.onclick = e => { if (e.target === ov) ov.remove(); };
  ov.querySelector('.modal-close').onclick = () => ov.remove();
  document.body.appendChild(ov);
  return ov;
}

// ---------- sonidos ----------
let audioCtx = null;
function tone(freq, delay = 0, dur = .2, type = 'sine', vol = .18) {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = type; o.frequency.value = freq;
    o.connect(g); g.connect(audioCtx.destination);
    const t0 = audioCtx.currentTime + delay;
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(.001, t0 + dur);
    o.start(t0); o.stop(t0 + dur + .05);
  } catch (e) { /* sin sonido, no pasa nada */ }
}
function xylophone() { [523, 659, 784, 1047, 784, 1319].forEach((f, i) => tone(f, i * .09, .3, 'triangle', .22)); }
function alarmSound() { [0, .35, .7].forEach(d => { tone(880, d, .16, 'square', .14); tone(660, d + .17, .16, 'square', .14); }); }
function flipSound() { tone(660, 0, .12, 'triangle', .15); tone(988, .1, .2, 'triangle', .15); }
function fanfare() { [523, 659, 784, 1047].forEach((f, i) => tone(f, i * .13, .35, 'triangle', .2)); [523, 659, 784, 1047].forEach(f => tone(f, .62, .8, 'triangle', .12)); }

// ---------- efectos: lluvia de emojis + confeti ----------
let prevFxSig = null;
function checkFloats() {
  if (!S || summaryMode) { prevFxSig = null; return; }
  const cur = { r: S.reactions || {}, m: S.metoo || {} };
  if (prevFxSig) {
    const floats = [];
    for (const [cid, rx] of Object.entries(cur.r)) {
      for (const [e, n] of Object.entries(rx)) {
        const old = (prevFxSig.r[cid] || {})[e] || 0;
        for (let i = old; i < n && floats.length < 6; i++) floats.push(e);
      }
    }
    for (const [cid, n] of Object.entries(cur.m)) {
      const old = prevFxSig.m[cid] || 0;
      for (let i = old; i < n && floats.length < 6; i++) floats.push('🙋');
    }
    floats.forEach((e, i) => setTimeout(() => spawnFloat(e), i * 140));
  }
  prevFxSig = JSON.parse(JSON.stringify(cur));
}
function spawnFloat(e) {
  const d = document.createElement('div');
  d.className = 'float-emoji';
  d.textContent = e === '🙋' ? '🙋' : e;
  d.style.left = (12 + Math.random() * 76) + 'vw';
  d.style.setProperty('--drift', (Math.random() * 80 - 40) + 'px');
  document.body.appendChild(d);
  setTimeout(() => d.remove(), 3000);
}
const CONFETTI_COLORS = ['#4055c4', '#ec4899', '#f59e0b', '#16a37f', '#8b5cf6', '#293C8E'];
function confettiBurst(anchor) {
  const r = anchor ? anchor.getBoundingClientRect() : { left: innerWidth / 2, top: innerHeight / 3, width: 0, height: 0 };
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  for (let i = 0; i < 22; i++) {
    const d = document.createElement('div');
    d.className = 'confetti';
    d.style.left = cx + 'px'; d.style.top = cy + 'px';
    d.style.background = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
    d.style.setProperty('--cx', (Math.random() * 320 - 160) + 'px');
    d.style.setProperty('--cy', (120 + Math.random() * 220) + 'px');
    d.style.setProperty('--cr', (Math.random() * 640 - 320) + 'deg');
    d.style.animationDelay = (Math.random() * .15) + 's';
    document.body.appendChild(d);
    setTimeout(() => d.remove(), 2000);
  }
}

function saveLocal() { localStorage.setItem('retro_' + gid, JSON.stringify(me)); }
function loadLocal(g) { try { return JSON.parse(localStorage.getItem('retro_' + g)) || {}; } catch { return {}; } }
const myCardKey = seg => `mycard_${gid}_${seg}`;

const gref = (path = '') => ref(db, `games/${gid}${path ? '/' + path : ''}`);
const rosterRef = (path = '') => ref(db, `games/${ROSTER_GID}/roster${path ? '/' + path : ''}`);
const rosterList = obj => Object.entries(obj || {}).map(([rid, r]) => ({ rid, ...r })).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
// la primera vez (o al restaurar) se escribe la lista de partida
async function seedRoster() {
  const obj = {};
  TEAM_SEED.forEach(([name, message], i) => { obj['r' + String(i + 1).padStart(2, '0')] = { name, message, active: true, order: i }; });
  await set(rosterRef(), obj);
  return rosterList(obj);
}
async function loadRoster() {
  const val = (await get(rosterRef())).val();
  return (val && Object.keys(val).length) ? rosterList(val) : seedRoster();
}
// guarda nombres, mensajes, orden y quién participa: así la lista sigue ahí en la próxima retro
async function saveRoster(rows) {
  const obj = {};
  rows.forEach((r, i) => { obj[r.rid] = { name: r.name, message: r.message, active: !!r.active, order: i }; });
  await set(rosterRef(), obj);
}
const isAdmin = () => !!(me && me.adminKey && S && S.meta && me.adminKey === S.meta.adminKey);
const iAmPresenter = () => isAdmin() && me.pid === 'admin'; // el admin presenta, no juega
const myPlayer = () => (S && S.players && me && me.pid) ? S.players[me.pid] : null;

function playerList() { return Object.entries(S.players || {}).map(([pid, p]) => ({ pid, ...p })); }
function participants() { return playerList().filter(p => !p.isAdmin); } // los que juegan (el admin no)
function cardsOf(seg) { return Object.entries((S.cards || {})[seg] || {}).map(([cid, c]) => ({ cid, ...c })); }
// cartas en el ORDEN BARAJADO del revelado (nunca en orden de llegada: eso delataría quién escribió cada carta)
function cardsInRevealOrder(seg) {
  const cards = (S.cards || {})[seg] || {};
  const order = ((S.reveal || {})[seg] || {}).order || [];
  const out = [], seen = new Set();
  order.forEach(cid => { if (cards[cid] && !seen.has(cid)) { seen.add(cid); out.push({ cid, ...cards[cid] }); } });
  Object.keys(cards).forEach(cid => { if (!seen.has(cid)) out.push({ cid, ...cards[cid] }); });
  return out;
}
function doneOf(seg) { return (S.done || {})[seg] || {}; }
function allDone(seg) { const d = doneOf(seg); const ps = participants(); return ps.length > 0 && ps.every(p => d[p.pid]); }
function pendingNames(seg) { const d = doneOf(seg); return participants().filter(p => !d[p.pid]).map(p => `${p.animal} ${p.name}`); }
function cardScore(cid) {
  const rx = (S.reactions || {})[cid] || {};
  const nr = Object.values(rx).reduce((a, b) => a + (b || 0), 0);
  const nc = Object.keys((S.comments || {})[cid] || {}).length;
  return nr + nc + metooCount(cid);
}
const metooCount = cid => (S.metoo || {})[cid] || 0;
const dotPoints = cid => (S.dotvotes || {})[cid] || 0;
// evita machacar un contenedor mientras se escribe dentro
function typingInside(el) {
  const a = document.activeElement;
  return el && a && el.contains(a) && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA');
}

// ============================================================
//  ARRANQUE + ROUTER
// ============================================================
window.addEventListener('hashchange', route);
init();

function init() {
  if (firebaseConfig.apiKey === 'PENDIENTE') { renderNeedsConfig(); return; }
  const fapp = initializeApp(firebaseConfig);
  db = getDatabase(fapp);
  route();
}

function route() {
  const h = location.hash || '#/';
  const mKey = h.match(/^#\/g\/([\w-]+)\/k\/([\w-]+)/);
  const mSum = h.match(/^#\/g\/([\w-]+)\/resumen/);
  const mGame = h.match(/^#\/g\/([\w-]+)/);

  if (mKey) { // enlace de admin: guarda la llave y limpia la URL
    const g = mKey[1];
    const local = loadLocal(g);
    local.adminKey = mKey[2];
    local.pid = 'admin';
    localStorage.setItem('retro_' + g, JSON.stringify(local));
    location.hash = '#/g/' + g;
    return;
  }
  if (mSum) { openGame(mSum[1], true); return; }
  if (mGame) { openGame(mGame[1], false); return; }
  closeGame();
  renderHome();
}

function openGame(g, summary) {
  summaryMode = summary;
  if (gid === g && S) {
    me = loadLocal(g); // refresca identidad: puede haber cambiado (p. ej. al entrar con el enlace /k/ de admin)
    currentViewKey = ''; render();
    return;
  }
  closeGame();
  gid = g;
  me = loadLocal(gid);
  unsubGame = onValue(gref(), snap => {
    S = snap.val();
    // sin meta no es una partida (p. ej. el cajón de la lista del equipo): mejor avisar que romper
    if (!S || !S.meta) { renderNotFound(); return; }
    render();
  });
  setupPresence();
}
function closeGame() {
  if (unsubGame) { unsubGame(); unsubGame = null; }
  gid = null; S = null; me = null; currentViewKey = ''; editing = false;
}

function setupPresence() {
  onValue(ref(db, '.info/connected'), snap => {
    if (snap.val() && me && me.pid && gid) {
      const r = gref('players/' + me.pid + '/online');
      set(r, true); onDisconnect(r).set(false);
    }
  });
}

// ============================================================
//  RENDER PRINCIPAL (reconstruye solo si cambia la vista)
// ============================================================
function render() {
  if (!S) return;
  const phase = S.meta.phase;
  const seg = SEG_OF_PHASE[phase];
  const iDone = seg ? !!doneOf(seg)[me.pid] : false;
  const key = [summaryMode ? 'sum' : 'game', phase, isAdmin(), !!myPlayer(), iDone, editing].join('|');

  if (key !== currentViewKey) {
    currentViewKey = key;
    dynamicUpdate = null;
    if (summaryMode) renderSummary();
    else if (phase === 'setup') (isAdmin() ? renderSetup() : renderSetupWait());
    else if (!myPlayer()) renderJoin();
    else renderPhase(phase, seg, iDone);
    fxCheck(phase);
  }
  if (dynamicUpdate) dynamicUpdate();
  checkFloats();
  updateMailUI();
  tickTimerSetup();
}

// ---------- pantalla: falta config ----------
function renderNeedsConfig() {
  app.innerHTML = `
  <div class="screen"><div class="panel" style="text-align:center">
    <div style="font-size:52px">🔌</div>
    <h1 class="title">Falta conectar Firebase</h1>
    <p class="subtitle">Aún no se ha pegado la configuración de Firebase en <code>js/firebase-config.js</code>.</p>
  </div></div>`;
}
function renderNotFound() {
  app.innerHTML = `
  <div class="screen"><div class="panel" style="text-align:center">
    <div style="font-size:52px">🕵️</div>
    <h1 class="title">No encuentro esta retro</h1>
    <p class="subtitle">Revisa el enlace o crea una nueva.</p>
    <div class="row center mt"><a class="btn" href="#/">Crear retro nueva</a></div>
  </div></div>`;
}

// ============================================================
//  HOME — crear partida (admin)
// ============================================================
function renderHome() {
  app.innerHTML = `
  <div class="screen">
    <div style="text-align:center;margin-bottom:18px">
      <div class="brand">FLESIP</div>
      <h1 class="title" style="font-size:38px">¡Retrosip! 🃏</h1>
      <p class="subtitle">Respuestas anónimas, cartas boca abajo y cero vergüenza.</p>
    </div>
    <div class="panel" id="form-holder"></div>
  </div>`;
  buildGameForm($('#form-holder'), {
    submitLabel: '🚀 Crear la retro',
    onSave: async ({ name, rows }) => {
      const adminKey = rand(12);
      const newRef = push(ref(db, 'games'));
      const invitesObj = {};
      rows.forEach(r => { invitesObj[rand(8)] = r; });
      await set(newRef, {
        meta: { name, adminKey, phase: 'lobby', createdAt: Date.now() },
        invites: invitesObj,
        players: { admin: { name: 'Administradora', animal: '⭐', isAdmin: true, online: true } },
      });
      localStorage.setItem('retro_' + newRef.key, JSON.stringify({ pid: 'admin', adminKey }));
      location.hash = '#/g/' + newRef.key;
      setTimeout(() => toast('¡Retro creada! Copia el enlace de jugadores 👇'), 600);
    },
  });
}

// formulario compartido: crear retro nueva (home) y "nueva retro desde cero" (setup).
// Trabaja sobre la LISTA FIJA del equipo: se edita aquí y se marca quién participa hoy.
function buildGameForm(holder, { submitLabel, initialName = '', onSave }) {
  holder.innerHTML = `
    <label class="field">Nombre de la retro
      <input type="text" id="gname" placeholder="Ej: Retro Sprint 18" maxlength="60" value="${esc(initialName)}">
    </label>
    <div class="row spread mt" style="align-items:center">
      <label class="field" style="margin:0">Lista del equipo <span class="req-hint">· marca quién participa hoy</span></label>
      <span class="row" style="gap:6px">
        <button class="btn small ghost" id="all-on">todos</button>
        <button class="btn small ghost" id="all-off">ninguno</button>
        <span class="today-count" id="today-count"></span>
      </span>
    </div>
    <p class="muted">Los nombres y mensajes que cambies aquí quedan guardados para las próximas retros. El mensaje solo lo verá esa persona al terminar el juego, con los fuegos artificiales 🎆</p>
    <div id="invites"><p class="muted" id="roster-loading">Cargando la lista del equipo… ⏳</p></div>
    <div class="row mt">
      <button class="btn secondary" id="add-invite">➕ Añadir persona a la lista</button>
      <button class="btn ghost" id="reset-roster">↺ Restaurar la lista original</button>
    </div>
    <p class="muted mt">💡 Tú eres la administradora y presentas el juego sin jugar. Si también quieres jugar, añádete a ti misma y entra con el enlace de jugadores desde otra ventana (incógnito) o desde el móvil.</p>
    <div class="row center mt"><button class="btn big" id="create">${submitLabel}</button></div>`;
  const invites = $('#invites', holder);

  const rowsData = () => [...invites.querySelectorAll('.invite-row')].map(r => ({
    rid: r.dataset.rid,
    name: r.querySelector('.inv-name').value.trim(),
    message: r.querySelector('.inv-msg').value.trim(),
    active: r.querySelector('.inv-on').checked,
  }));
  const refreshCount = () => {
    const all = rowsData().filter(r => r.name);
    const on = all.filter(r => r.active).length;
    const chip = $('#today-count', holder);
    if (chip) chip.textContent = all.length ? `${on} de ${all.length} participan hoy` : '';
  };

  const addRow = (p = {}) => {
    const off = p.active === false;
    const d = document.createElement('div');
    d.className = 'invite-row' + (off ? ' off' : '');
    d.dataset.rid = p.rid || 'r' + rand(6);
    d.innerHTML = `
      <label class="plays" title="¿Participa en esta retro?">
        <input type="checkbox" class="inv-on" ${off ? '' : 'checked'}>
        <span class="plays-txt">hoy juega</span>
      </label>
      <div class="inner">
        <input type="text" class="inv-name" maxlength="24" placeholder="Nombre (ej: Ana)" value="${esc(p.name || '')}">
        <textarea class="inv-msg" placeholder="Mensaje final secreto para esta persona 💌">${esc(p.message || '')}</textarea>
      </div>
      <div class="row-actions">
        <button class="icon-btn msg-toggle" title="Ver / escribir su mensaje final">💌</button>
        <button class="icon-btn del-btn" title="Quitar de la lista del equipo">🗑️</button>
      </div>`;
    const msg = d.querySelector('.inv-msg'), toggle = d.querySelector('.msg-toggle');
    // los mensajes van plegados: son secretos y la lista se ve al abrir la web
    const markEmpty = () => toggle.classList.toggle('empty', !msg.value.trim());
    toggle.onclick = () => { d.classList.toggle('open'); if (d.classList.contains('open')) msg.focus(); };
    msg.oninput = markEmpty;
    markEmpty();
    if (!p.name) d.classList.add('open'); // persona nueva: el mensaje ya abierto para escribirlo
    d.querySelector('.inv-on').onchange = e => { d.classList.toggle('off', !e.target.checked); refreshCount(); };
    d.querySelector('.inv-name').oninput = refreshCount;
    d.querySelector('.del-btn').onclick = () => {
      const nm = d.querySelector('.inv-name').value.trim() || 'esta persona';
      if (!confirm(`¿Quitar a ${nm} de la lista del equipo?\n\nSi es solo que hoy no juega, desmarca «hoy juega» y se queda en la lista.`)) return;
      d.remove(); refreshCount();
    };
    invites.appendChild(d);
    return d;
  };

  const paint = list => {
    invites.innerHTML = '';
    (list.length ? list : [{}, {}, {}]).forEach(p => addRow(p));
    refreshCount();
  };
  loadRoster().then(paint).catch(() => { paint([]); toast('No he podido cargar la lista guardada 😕'); });

  const markAll = on => {
    invites.querySelectorAll('.invite-row').forEach(r => {
      r.querySelector('.inv-on').checked = on;
      r.classList.toggle('off', !on);
    });
    refreshCount();
  };
  $('#all-on', holder).onclick = () => markAll(true);
  $('#all-off', holder).onclick = () => markAll(false);
  $('#add-invite', holder).onclick = () => { addRow().querySelector('.inv-name').focus(); refreshCount(); };
  $('#reset-roster', holder).onclick = async () => {
    if (!confirm('¿Restaurar la lista original del equipo?\n\nSe pierden los cambios de nombres y mensajes que hayas hecho.')) return;
    paint(await seedRoster());
    toast('Lista original restaurada ↺');
  };

  $('#create', holder).onclick = async () => {
    const name = $('#gname', holder).value.trim();
    if (!name) return toast('Ponle un nombre a la retro 🙂');
    const all = rowsData().filter(r => r.name);
    if (!all.length) return toast('Añade al menos una persona');
    const dup = all.map(r => r.name.toLowerCase()).filter((n, i, a) => a.indexOf(n) !== i);
    if (dup.length) return toast('Hay nombres repetidos: ' + [...new Set(dup)].join(', '));
    const playing = all.filter(r => r.active);
    if (!playing.length) return toast('Marca al menos a una persona que participe hoy 🙂');
    const missing = playing.filter(r => !r.message);
    if (missing.length) {
      // se abren los mensajes que faltan para que se vea dónde escribir
      invites.querySelectorAll('.invite-row').forEach(r => {
        if (missing.some(m => m.rid === r.dataset.rid)) r.classList.add('open');
      });
      return toast('Falta el mensaje final de: ' + missing.map(r => r.name).join(', '));
    }
    await saveRoster(all); // la lista fija se queda guardada, con quién participa y quién no
    await onSave({ name, rows: playing.map(r => ({ name: r.name, message: r.message })) });
  };
}

// ============================================================
//  UNIRSE — elegir email → nombre + animalito
// ============================================================
function renderJoin() {
  // el admin entra directo como presentadora
  if (isAdmin()) {
    set(gref('players/admin'), { name: 'Administradora', animal: '⭐', isAdmin: true, online: true });
    me.pid = 'admin'; saveLocal();
    return;
  }
  const invites = Object.entries(S.invites || {});
  app.innerHTML = `
  <div class="screen">
    <div style="text-align:center;margin-bottom:14px">
      <div class="brand">FLESIP · RETROSIP</div>
      <h1 class="title">${esc(S.meta.name)}</h1>
      <p class="subtitle">¿Quién eres? Elige tu nombre 👇</p>
    </div>
    <div class="panel">
      <div class="email-list" id="who-list">
        ${invites.map(([iid, inv]) => `<button class="email-item" data-iid="${iid}">
            <span>🙋</span> ${esc(inv.name || inv.email)}<span class="who"></span>
          </button>`).join('')}
      </div>
      <div id="step2" style="display:none">
        <label class="field mt">Elige tu animalito <span class="req-hint">* (los apagados ya tienen dueño)</span></label>
        <div class="animal-grid" id="animal-grid">
          ${ANIMALS.map(a => `<button class="animal-btn" data-a="${a}">${a}</button>`).join('')}
        </div>
        <p class="muted mt" id="animal-note">Cada animalito es de una sola persona: los que ya tienen dueño se apagan solos 🐾</p>
        <div class="row center mt"><button class="btn big" id="join">🎉 ¡Entrar a la mesa!</button></div>
      </div>
    </div>
  </div>`;

  let chosenInvite = null, chosenAnimal = null;
  app.querySelectorAll('.email-item').forEach(b => b.onclick = () => {
    chosenInvite = b.dataset.iid;
    app.querySelectorAll('.email-item').forEach(x => x.style.borderColor = '');
    b.style.borderColor = 'var(--flesip-light)';
    $('#step2').style.display = 'block';
  });
  app.querySelectorAll('.animal-btn').forEach(b => b.onclick = () => {
    chosenAnimal = b.dataset.a;
    app.querySelectorAll('.animal-btn').forEach(x => x.classList.remove('sel'));
    b.classList.add('sel');
  });

  // la pantalla se actualiza en vivo: en cuanto alguien coge un nombre o un animalito, aquí se apaga
  dynamicUpdate = () => {
    const others = playerList();
    const takenInvites = new Map(others.filter(p => p.inviteId).map(p => [p.inviteId, p]));
    const takenAnimals = new Set(others.map(p => p.animal));
    app.querySelectorAll('.email-item').forEach(b => {
      const who = takenInvites.get(b.dataset.iid);
      b.disabled = !!who;
      b.querySelector('.who').textContent = who ? `ya en la mesa ${who.animal || ''}` : '';
      if (who && chosenInvite === b.dataset.iid) { chosenInvite = null; b.style.borderColor = ''; toast('Alguien acaba de entrar con ese nombre 😅'); }
    });
    app.querySelectorAll('.animal-btn').forEach(b => {
      const taken = takenAnimals.has(b.dataset.a);
      b.disabled = taken;
      b.classList.toggle('taken', taken);
      if (taken && chosenAnimal === b.dataset.a) { chosenAnimal = null; b.classList.remove('sel'); toast('Ese animalito acaba de pillarlo otra persona, elige otro 🐾'); }
    });
    const note = $('#animal-note');
    if (note) {
      const free = ANIMALS.filter(a => !takenAnimals.has(a)).length;
      note.textContent = free
        ? `Cada animalito es de una sola persona: quedan ${free} libres 🐾`
        : 'No quedan animalitos libres — avisa a la administradora 🙈';
    }
  };
  dynamicUpdate();

  $('#join').onclick = async () => {
    if (!chosenInvite) return toast('Elige tu nombre');
    const inv = (S.invites || {})[chosenInvite];
    const name = inv ? (inv.name || inv.email) : '';
    if (!name) return toast('Elige tu nombre');
    if (!chosenAnimal) return toast('¡Elige un animalito! 🐾');
    // la clave se genera sin escribir nada; la entrada se hace en una transacción para que
    // dos personas a la vez NO puedan quedarse con el mismo nombre ni con el mismo animalito
    const pref = push(gref('players'));
    let clash = null;
    const res = await runTransaction(gref('players'), cur => {
      const list = Object.values(cur || {});
      if (list.some(p => p.inviteId === chosenInvite)) { clash = 'name'; return; }
      if (list.some(p => p.animal === chosenAnimal)) { clash = 'animal'; return; }
      return { ...(cur || {}), [pref.key]: { inviteId: chosenInvite, name, animal: chosenAnimal, online: true, joinedAt: Date.now() } };
    });
    if (!res.committed) {
      toast(clash === 'animal' ? '¡Ups! Alguien acaba de elegir ese animalito, escoge otro 🐾' : 'Vaya, alguien acaba de entrar con ese nombre 😅');
      if (dynamicUpdate) dynamicUpdate();
      return;
    }
    me.pid = pref.key; saveLocal();
    setupPresence();
    currentViewKey = ''; render();
  };
}

// ============================================================
//  FASES DEL JUEGO
// ============================================================
function renderPhase(phase, seg, iDone) {
  if (phase === 'lobby') return renderTable({ mode: 'lobby' });
  if (phase.startsWith('reveal_')) return renderReveal(seg);
  if (phase === 'finished') return renderFinished();
  if (phase === 'dotvote') return (iAmPresenter() || iDone) ? renderDotWait() : renderDotVote();
  if (phase === 'results') return renderResults();
  // el admin presenta: nunca escribe, siempre ve la mesa
  if (iAmPresenter()) {
    return renderTable({ mode: phase.startsWith('extra_') ? 'extra-wait' : 'waiting', seg });
  }
  if (phase.startsWith('write_')) {
    if (!iDone || editing) return renderWrite(seg);
    return renderTable({ mode: 'waiting', seg });
  }
  if (phase.startsWith('extra_')) return iDone ? renderTable({ mode: 'extra-wait', seg }) : renderExtra(seg);
}

// ---------- barra superior ----------
function topbarHTML() {
  return `
  <div class="topbar">
    <span class="game-name">🃏 ${esc(S.meta.name)}</span>
    <span class="phase-chip" id="phase-chip">${PHASE_LABEL[S.meta.phase]}</span>
    <span class="top-right">
      <span class="timer-chip" id="timer-chip" style="display:none">⏱️ <span id="timer-txt">0:00</span></span>
      ${isAdmin() ? `<button class="mailbox no-print" id="mail-btn" title="Tu buzón de mensajes">✉️<span class="mail-badge" id="mail-badge" style="display:none"></span></button>` : ''}
    </span>
  </div>`;
}

// ---------- buzón de la administradora (mensajes CON nombre, no anónimos) ----------
const QUICK_MSGS = ['¡Muchas gracias! 🙏', '¡Qué divertido! 😄', '¡Me encantó! 💙', '¡Repitamos pronto! 🔁'];
let prevMailCount = null;
function updateMailUI() {
  const btn = $('#mail-btn');
  const total = Object.keys(S.adminMail || {}).length;
  if (isAdmin() && btn) {
    const seen = +(localStorage.getItem('mailseen_' + gid) || 0);
    const unseen = Math.max(0, total - seen);
    const badge = $('#mail-badge');
    badge.style.display = unseen ? 'flex' : 'none';
    badge.textContent = unseen;
    btn.onclick = openMailbox;
    if (prevMailCount !== null && total > prevMailCount) { spawnFloat('💌'); tone(880, 0, .2, 'triangle', .15); }
  }
  prevMailCount = total;
}
function openMailbox() {
  const msgs = Object.values(S.adminMail || {}).sort((a, b) => (a.t || 0) - (b.t || 0));
  showModal(`
    <h3 style="color:var(--flesip)">📬 Tu buzón (${msgs.length})</h3>
    ${msgs.length
      ? msgs.map(m => `<div class="mail-item"><span class="mail-from">${esc(m.animal || '')} ${esc(m.name || '')}</span><div class="freetext">${fmt(m.text)}</div></div>`).join('')
      : '<p class="muted mt">Aún no hay mensajes…</p>'}`);
  localStorage.setItem('mailseen_' + gid, String(msgs.length));
  updateMailUI();
}
function openMailComposer() {
  const ov = showModal(`
    <h3 style="color:var(--flesip)">💌 Mensaje para la administradora</h3>
    <p class="muted" style="margin-top:4px">Este mensaje va con tu nombre — no es anónimo.</p>
    <div class="quick-msgs">${QUICK_MSGS.map((m, i) => `<button class="btn small secondary qm" data-i="${i}">${m}</button>`).join('')}</div>
    <textarea id="mail-text" maxlength="500" placeholder="…o escribe el tuyo"></textarea>
    <div class="row center mt"><button class="btn" id="mail-send">Enviar 💌</button></div>`);
  const send = async text => {
    const p = myPlayer();
    await push(gref('adminMail'), { pid: me.pid, name: p.name, animal: p.animal, text, t: Date.now() });
    ov.remove();
    toast('¡Mensaje enviado a la administradora! 💌');
  };
  ov.querySelectorAll('.qm').forEach(b => b.onclick = () => send(QUICK_MSGS[+b.dataset.i]));
  ov.querySelector('#mail-send').onclick = () => {
    const t = ov.querySelector('#mail-text').value.trim();
    if (!t) return toast('Escribe algo o toca un mensaje rápido 🙂');
    send(t);
  };
}

// ---------- controles del admin (cronómetro + reinicios) ----------
function adminControlsHTML({ withTimer = true } = {}) {
  if (!isAdmin()) return '';
  const seg = SEG_OF_PHASE[S.meta.phase];
  return `
  <div class="no-print" id="admin-controls">
    ${withTimer ? `
    <div class="row center mt">
      <span class="muted">⏱️ Cronómetro:</span>
      ${[1, 2, 3, 5].map(m => `<button class="btn small secondary t-set" data-m="${m}">${m} min</button>`).join('')}
      <button class="btn small ghost" id="t-stop">✖ parar</button>
    </div>` : ''}
    <div class="row center" style="margin-top:8px">
      ${seg ? `<button class="btn small ghost" id="reset-round">↺ Reiniciar esta ronda</button>` : ''}
      <button class="btn small ghost" id="reset-game">🗑️ Reiniciar el juego (mismas personas)</button>
      <button class="btn small ghost" id="reset-all">🧨 Nueva retro desde cero</button>
    </div>
  </div>`;
}
function bindAdminControls(root = app) {
  root.querySelectorAll('.t-set').forEach(b => b.onclick = () => {
    const m = +b.dataset.m;
    set(gref('timer'), { endsAt: Date.now() + m * 60000, min: m });
  });
  const stop = root.querySelector('#t-stop');
  if (stop) stop.onclick = () => set(gref('timer'), null);
  const rr = root.querySelector('#reset-round');
  if (rr) rr.onclick = () => {
    const seg = SEG_OF_PHASE[S.meta.phase]; if (!seg) return;
    if (!confirm('¿Reiniciar esta ronda? Se borran sus cartas y todos vuelven a escribir.')) return;
    update(gref(), {
      ['cards/' + seg]: null, ['done/' + seg]: null, ['reveal/' + seg]: null,
      'meta/phase': WRITE_PHASE_OF_SEG[seg], timer: null,
      ...(seg === 'dv' ? { dotvotes: null, ['cards/dv']: null } : {}),
    });
    toast('Ronda reiniciada ↺');
  };
  const rg = root.querySelector('#reset-game');
  if (rg) rg.onclick = () => {
    if (!confirm('¿Reiniciar el juego? Se borran todas las cartas, votos y comentarios, pero las personas siguen en la mesa.')) return;
    update(gref(), { cards: null, done: null, reveal: null, reactions: null, comments: null, metoo: null, dotvotes: null, adminMail: null, readCount: null, timer: null, 'meta/phase': 'lobby' });
    toast('Juego reiniciado 🗑️');
  };
  const ra = root.querySelector('#reset-all');
  if (ra) ra.onclick = () => {
    if (!confirm('¿Empezar una retro NUEVA desde cero? Se borra TODO (nombre, personas, cartas, votos…) y volverás a la pantalla de preparación. Los enlaces seguirán siendo los mismos.')) return;
    update(gref(), {
      cards: null, done: null, reveal: null, reactions: null, comments: null,
      metoo: null, dotvotes: null, adminMail: null, readCount: null, timer: null, invites: null, players: null,
      'meta/phase': 'setup',
    });
    toast('A preparar la retro nueva 🧨');
  };
}

// ---------- SETUP: nueva retro desde cero (mismos enlaces) ----------
function renderSetup() {
  app.innerHTML = `
  <div class="screen">
    <div style="text-align:center;margin-bottom:14px">
      <div class="brand">FLESIP · RETROSIP</div>
      <h1 class="title">Nueva retro 🛠️</h1>
      <p class="subtitle">Prepara el nombre y las personas — los enlaces no cambian.</p>
    </div>
    <div class="panel" id="form-holder"></div>
  </div>`;
  buildGameForm($('#form-holder'), {
    submitLabel: '🚀 ¡Lista!',
    initialName: S.meta.name || '',
    onSave: async ({ name, rows }) => {
      const invitesObj = {};
      rows.forEach(r => { invitesObj[rand(8)] = r; });
      await update(gref(), {
        'meta/name': name,
        'meta/createdAt': Date.now(),
        invites: invitesObj,
        players: { admin: { name: 'Administradora', animal: '⭐', isAdmin: true, online: true } },
        'meta/phase': 'lobby',
      });
      toast('¡Retro nueva lista! 🎉');
    },
  });
  dynamicUpdate = () => {};
}
function renderSetupWait() {
  app.innerHTML = `
  <div class="screen"><div class="panel" style="text-align:center;margin-top:40px">
    <div style="font-size:52px">🛠️</div>
    <h1 class="title">Preparando una retro nueva…</h1>
    <p class="subtitle">La administradora está montando la mesa. En nada podréis entrar 🍿</p>
  </div></div>`;
  dynamicUpdate = () => {};
}

// ---------- cronómetro (chip visible para todos) ----------
function tickTimerSetup() {
  if (timerInterval) return;
  timerInterval = setInterval(() => {
    const chip = $('#timer-chip'); if (!chip) return;
    const t = S && S.timer;
    if (!t || !t.endsAt) { chip.style.display = 'none'; return; }
    const left = Math.max(0, t.endsAt - Date.now());
    chip.style.display = 'inline-flex';
    const mm = Math.floor(left / 60000), ss = Math.floor((left % 60000) / 1000);
    const txt = $('#timer-txt'); if (txt) txt.textContent = `${mm}:${String(ss).padStart(2, '0')}`;
    chip.classList.toggle('warn', left > 0 && left < 11000);
    if (left === 0 && timeUpAt !== t.endsAt) { timeUpAt = t.endsAt; timeUp(); }
  }, 400);
}
function timeUp() {
  alarmSound();
  // destello de pantalla
  const flash = document.createElement('div');
  flash.className = 'time-flash';
  document.body.appendChild(flash);
  setTimeout(() => flash.remove(), 2600);
  // banner de segundos extra
  const b = document.createElement('div');
  b.id = 'time-banner';
  b.textContent = '⏰ ¡Tiempo! Tienes 10 segundos extra para terminar de escribir ✍️';
  document.body.appendChild(b);
  setTimeout(() => { alarmSound(); b.remove(); }, 10000);
}

// ---------- LA MESA ----------
// Los asientos se reparten por LONGITUD DE ARCO (no por ángulo): con el reparto por ángulo
// se apelotonaban en los laterales y los nombres se pisaban. En mesas de 9 o más personas
// se alternan además dos anillos, así ningún nombre cae encima del de al lado.
function seatPositions(n, rx = 44) {
  const ry = 46, STEPS = 720;
  const pts = [], cum = [0];
  for (let k = 0; k <= STEPS; k++) {
    const t = -Math.PI / 2 + (k / STEPS) * 2 * Math.PI;
    pts.push([Math.cos(t), Math.sin(t)]);
    if (k) cum.push(cum[k - 1] + Math.hypot((pts[k][0] - pts[k - 1][0]) * rx, (pts[k][1] - pts[k - 1][1]) * ry));
  }
  const total = cum[STEPS], out = [];
  const inner = n >= 18 ? 0.60 : n >= 9 ? 0.72 : 1; // cuanta más gente, más separados los dos anillos
  let k = 0;
  for (let i = 0; i < n; i++) {
    const target = (i / n) * total;
    while (k < STEPS && cum[k + 1] < target) k++;
    const f = i % 2 ? inner : 1; // los impares se sientan un poco más cerca de la mesa
    out.push([50 + rx * f * pts[k][0], 52 + ry * f * pts[k][1]]);
  }
  return out;
}
// pinta los asientos; mode 'vote' deja visibles a quienes ya han votado (con su ✅) para saber quién falta
function paintSeats(el, players, { seg, mode }) {
  if (!el) return;
  const done = seg ? doneOf(seg) : {};
  const wrap = el.closest('.table-wrap');
  const w = (wrap && wrap.clientWidth) || 780;
  const crowded = players.length >= 11 || (w < 620 && players.length >= 6);
  if (wrap) {
    wrap.classList.toggle('crowded', crowded);
    wrap.classList.toggle('packed', players.length >= 18); // 18+: fuera la cartita, solo animalito y nombre
  }
  // el radio se recorta según lo ancha que sea la mesa, para que ningún asiento se salga por los lados
  const halfSeat = crowded ? 42 : (w < 620 ? 37 : 45);
  const pos = seatPositions(players.length, Math.min(44, Math.max(26, 50 - (halfSeat + 4) / w * 100)));
  const vote = mode === 'vote';
  el.innerHTML = players.map((p, idx) => {
    const [cx, cy] = pos[idx];
    const isDone = !!done[p.pid];
    const waiting = seg && mode !== 'lobby' && !isDone;
    return `<div class="seat ${isDone ? (vote ? 'voted' : 'done') : ''} ${p.online ? 'online' : ''} ${waiting ? 'writing' : ''}"
      style="left:${cx}%;top:${cy}%">
      <div class="mini-card">${isDone ? (vote ? '✅' : '') : (vote ? '🎯' : '?')}</div>
      <div class="avatar">${esc(p.animal)}<span class="dot"></span></div>
      <div class="pname">${esc(p.name)}</div>
    </div>`;
  }).join('');
}

function renderTable({ mode, seg }) {
  app.innerHTML = `
  <div class="screen">
    ${topbarHTML()}
    <div class="table-wrap">
      <div class="table-oval"></div>
      <div id="seats"></div>
      <div class="table-center">
        <div class="pile" id="pile"></div>
        <div class="pile-count" id="pile-count"></div>
        <div class="table-msg" id="table-msg"></div>
      </div>
    </div>
    <div id="table-actions" style="text-align:center;width:100%;max-width:680px"></div>
    ${adminControlsHTML()}
  </div>`;
  bindAdminControls();

  dynamicUpdate = () => {
    const players = participants();
    const done = seg ? doneOf(seg) : {};
    const nCards = seg ? cardsOf(seg).length : 0;

    // asientos alrededor de la mesa
    const seats = $('#seats'); if (!seats) return;
    paintSeats(seats, players, { seg, mode });

    // montón central
    const pile = $('#pile');
    pile.innerHTML = Array.from({ length: Math.min(nCards, 12) }, (_, i) =>
      `<div class="pcard" style="transform:rotate(${(i * 37) % 24 - 12}deg) translate(${(i * 13) % 10 - 5}px,${-i * 2}px)"></div>`).join('');
    $('#pile-count').textContent = nCards ? `${nCards} carta${nCards > 1 ? 's' : ''} en el montón` : '';

    // mensaje central + acciones
    const msg = $('#table-msg'), actions = $('#table-actions');
    const total = players.length;
    const nDone = seg ? players.filter(p => done[p.pid]).length : 0;
    const rebuildActions = !typingInside(actions);

    if (mode === 'lobby') {
      const totalInv = Object.keys(S.invites || {}).length;
      msg.textContent = players.length ? `${players.length} de ${totalInv} en la mesa 👋` : 'Esperando a que entre el equipo…';
      if (isAdmin()) {
        if (rebuildActions) {
          actions.innerHTML = `${linksHTML()}${addPersonHTML()}
          <div class="row center mt">
            <button class="btn big" id="start-r0">🎲 Empezar con la ronda de prueba</button>
          </div>
          <div class="row center"><button class="btn ghost" id="skip-r0">Saltar la prueba e ir directo a la ronda 1 →</button></div>`;
          bindLinks(); bindAddPerson();
          $('#start-r0').onclick = () => setPhase('write_r0');
          $('#skip-r0').onclick = () => setPhase('write_r1');
        }
      } else {
        actions.innerHTML = `<p class="muted mt">La administradora empezará la ronda en nada… 🍿</p>`;
      }
    } else { // waiting / extra-wait
      const pend = pendingNames(seg);
      msg.innerHTML = pend.length
        ? `Faltan por jugar:<br>${pend.map(esc).join(' · ')}`
        : '¡Todas las cartas están en el montón! 🎉';
      if (isAdmin()) {
        if (!rebuildActions) return;
        const all = allDone(seg);
        if (mode === 'waiting') {
          actions.innerHTML = `<div class="row center mt">
            <button class="btn big ${all ? 'green' : ''}" id="do-reveal" ${nCards ? '' : 'disabled'}>
              🔀 Barajar y descubrir ${all ? '' : `(faltan ${total - nDone})`}
            </button></div>${addPersonHTML()}`;
          $('#do-reveal').onclick = () => startReveal(seg);
          bindAddPerson();
        } else { // extra-wait
          actions.innerHTML = (all ? extraNextHTML(seg) : `<p class="muted mt">Esperando respuestas… (${nDone}/${total})</p>`) + addPersonHTML();
          if (all) bindExtraNext(seg);
          bindAddPerson();
        }
      } else if (mode === 'waiting') {
        const mycid = localStorage.getItem(myCardKey(seg));
        const canEdit = mycid && (S.cards || {})[seg] && S.cards[seg][mycid];
        actions.innerHTML = `<p class="muted mt">Tu carta ya está en el montón 😎 Esperando al resto…</p>
          ${canEdit ? `<div class="row center mt"><button class="btn secondary" id="edit-mine">✏️ Ver / editar mi carta</button></div>` : ''}`;
        const em = $('#edit-mine');
        if (em) em.onclick = () => { editing = true; currentViewKey = ''; render(); };
      } else {
        actions.innerHTML = `<p class="muted mt">Respuesta enviada 😎 Esperando al resto…</p>`;
      }
    }
  };
}

function linksHTML() {
  const base = location.origin + location.pathname;
  const playerLink = `${base}#/g/${gid}`;
  const adminLink = `${base}#/g/${gid}/k/${S.meta.adminKey}`;
  return `
  <div class="panel mt" style="text-align:left">
    <b>🔗 Enlace para el equipo</b> <span class="muted">(compártelo en la reunión)</span>
    <div class="link-box"><code>${playerLink}</code><button class="btn small" id="copy-player">Copiar</button></div>
    <b style="display:block;margin-top:12px">🗝️ Tu enlace de admin</b> <span class="muted">(guárdalo, no lo compartas)</span>
    <div class="link-box"><code>${adminLink}</code><button class="btn small secondary" id="copy-admin">Copiar</button></div>
  </div>`;
}
function bindLinks() {
  const base = location.origin + location.pathname;
  const cp = $('#copy-player'), ca = $('#copy-admin');
  if (cp) cp.onclick = () => navigator.clipboard.writeText(`${base}#/g/${gid}`).then(() => toast('Enlace de jugadores copiado 📋'));
  if (ca) ca.onclick = () => navigator.clipboard.writeText(`${base}#/g/${gid}/k/${S.meta.adminKey}`).then(() => toast('Enlace de admin copiado 🗝️'));
}

// añadir personas en cualquier momento (solo admin)
function addPersonHTML() {
  return `
  <details class="panel mt" style="text-align:left">
    <summary style="cursor:pointer;font-weight:800;color:var(--flesip)">➕ Añadir persona a la partida</summary>
    <label class="field mt">Nombre
      <input type="text" id="np-email" maxlength="24" placeholder="Nombre (ej: Ana)">
    </label>
    <label class="field mt">Mensaje final secreto 💌
      <textarea id="np-msg" placeholder="Se le mostrará al terminar el juego"></textarea>
    </label>
    <div class="row center mt"><button class="btn small" id="np-add">Añadir a la mesa</button></div>
  </details>`;
}
function bindAddPerson() {
  const b = $('#np-add');
  if (!b) return;
  b.onclick = async () => {
    const name = $('#np-email').value.trim();
    const message = $('#np-msg').value.trim();
    if (!name) return toast('Escribe el nombre');
    if (!message) return toast('Escribe también su mensaje final secreto 💌');
    const dup = Object.values(S.invites || {}).some(i => (i.name || i.email || '').toLowerCase() === name.toLowerCase());
    if (dup) return toast('Ya hay una persona con ese nombre 🙃');
    await set(gref('invites/' + rand(8)), { name, message });
    // y se guarda en la lista fija del equipo, para no volver a escribirla la próxima vez
    const cur = (await get(rosterRef())).val() || {};
    if (!Object.values(cur).some(r => (r.name || '').toLowerCase() === name.toLowerCase())) {
      await set(rosterRef('r' + rand(6)), { name, message, active: true, order: Object.keys(cur).length });
    }
    toast(`${name} ya puede entrar con el enlace 🎉`);
  };
}

// ---------- ESCRITURA ----------
function renderWrite(seg) {
  const editCid = editing ? localStorage.getItem(myCardKey(seg)) : null;
  const prev = editCid ? ((S.cards || {})[seg] || {})[editCid] || {} : {};
  const two = seg === 'r2';
  const warm = seg === 'r0';

  let inner;
  if (warm) {
    inner = `
      <h2 class="q-title">¿Cómo estás hoy? 🎲</h2>
      <p class="q-sub">Ronda de prueba para calentar motores (también anónima)</p>
      <label class="field mt">Puntúa tu día del 1 al 10 <span class="req-hint">* obligatorio</span></label>
      <div class="score-grid" id="score-grid">
        ${Array.from({ length: 10 }, (_, i) => `<button class="score-btn ${prev.nota === i + 1 ? 'sel' : ''}" data-n="${i + 1}">${i + 1}</button>`).join('')}
      </div>
      <label class="field mt">¿Estás emocionado por jugar a ¡Retrosip!? <span class="req-hint">* obligatorio</span>
        <textarea id="a1" maxlength="1000" placeholder="Cuéntanos…">${esc(prev.emocion || '')}</textarea>
      </label>`;
  } else if (two) {
    inner = `
      <h2 class="q-title">¿En qué podemos mejorar? 🚀</h2>
      <p class="q-sub">Una cosa a mejorar + tu propuesta de mejora</p>
      <label class="field mt">¿Qué se puede mejorar? <span class="req-hint">* obligatorio</span>
        <textarea id="a1" maxlength="1000" placeholder="Escribe una cosa que se puede mejorar…">${esc(prev.mejora || '')}</textarea>
      </label>
      <label class="field mt">¿Cuál es tu propuesta de mejora? <span class="req-hint">* obligatorio</span>
        <textarea id="a2" maxlength="1000" placeholder="¿Cómo lo mejorarías tú?">${esc(prev.propuesta || '')}</textarea>
      </label>`;
  } else {
    inner = `
      <h2 class="q-title">¿Qué hicimos bien? 🥳</h2>
      <p class="q-sub">Escribe una cosa que consideras que se hizo bien</p>
      <label class="field mt">Tu respuesta <span class="req-hint">* obligatorio</span>
        <textarea id="a1" maxlength="1000" placeholder="Escribe una cosa que se hizo bien…">${esc(prev.text || '')}</textarea>
      </label>`;
  }

  app.innerHTML = `
  <div class="screen">
    ${topbarHTML()}
    <div class="panel" style="max-width:560px">
      ${inner}
      <p class="muted mt">🤫 Tu respuesta es 100% anónima: en cuanto la envíes, tu carta cae al montón sin tu nombre.</p>
      <div class="row center mt">
        <button class="btn big" id="send">${editCid ? '💾 Guardar cambios' : '🂠 Enviar mi carta al montón'}</button>
        ${editCid ? `<button class="btn ghost" id="cancel-edit">← Volver sin cambiar</button>` : ''}
      </div>
    </div>
  </div>`;

  let nota = prev.nota || 0;
  if (warm) {
    app.querySelectorAll('.score-btn').forEach(b => b.onclick = () => {
      nota = +b.dataset.n;
      app.querySelectorAll('.score-btn').forEach(x => x.classList.remove('sel'));
      b.classList.add('sel');
    });
  }
  const ce = $('#cancel-edit');
  if (ce) ce.onclick = () => { editing = false; currentViewKey = ''; render(); };

  $('#send').onclick = async () => {
    let card;
    if (warm) {
      const emocion = $('#a1').value.trim();
      if (!nota || !emocion) return toast('La puntuación y la respuesta son obligatorias 🙏');
      card = { nota, emocion, warm: true };
    } else if (two) {
      const a1 = $('#a1').value.trim(), a2 = $('#a2').value.trim();
      if (!a1 || !a2) return toast('Los campos son obligatorios: rellénalos todos 🙏');
      card = { mejora: a1, propuesta: a2 };
    } else {
      const a1 = $('#a1').value.trim();
      if (!a1) return toast('El campo es obligatorio 🙏');
      card = { text: a1 };
    }
    if (editCid) {
      await set(gref(`cards/${seg}/${editCid}`), card);
      editing = false;
      toast('Carta actualizada ✏️');
    } else {
      const cref = await push(gref('cards/' + seg), card);
      localStorage.setItem(myCardKey(seg), cref.key);
      await set(gref(`done/${seg}/${me.pid}`), true);
      toast('¡Carta enviada al montón! 🃏');
    }
    currentViewKey = ''; render();
  };
  dynamicUpdate = () => {};
}

// ---------- PREGUNTA EXTRA (sí / no) ----------
function renderExtra(segx) {
  app.innerHTML = `
  <div class="screen">
    ${topbarHTML()}
    <div class="panel" style="max-width:560px;text-align:center">
      <h2 class="q-title">¿Quieres añadir algún comentario más sobre lo que se ha dicho hasta ahora? 💬</h2>
      <div class="yesno">
        <button class="btn green" id="yes">¡Sí! ✍️</button>
        <button class="btn secondary" id="no">No, todo dicho</button>
      </div>
      <div id="extra-form" style="display:none;text-align:left">
        <label class="field mt">Tu comentario <span class="req-hint">* obligatorio</span>
          <textarea id="extra-txt" maxlength="1000" placeholder="Cuenta, cuenta…"></textarea>
        </label>
        <div class="row center mt"><button class="btn" id="extra-send">🂠 Enviar carta nueva</button></div>
      </div>
    </div>
  </div>`;
  $('#no').onclick = () => set(gref(`done/${segx}/${me.pid}`), 'no');
  $('#yes').onclick = () => { $('#extra-form').style.display = 'block'; $('#extra-txt').focus(); };
  $('#extra-send').onclick = async () => {
    const t = $('#extra-txt').value.trim();
    if (!t) return toast('Escribe tu comentario, es obligatorio si dices que sí 🙂');
    const cref = await push(gref('cards/' + segx), { text: t, extra: true });
    localStorage.setItem(myCardKey(segx), cref.key);
    await set(gref(`done/${segx}/${me.pid}`), 'yes');
    toast('¡Carta nueva al montón! ✨');
  };
  dynamicUpdate = () => {};
}

function extraNextHTML(segx) {
  const n = cardsOf(segx).length;
  if (n) return `<p class="muted mt">✨ ¡Hay ${n} carta${n > 1 ? 's' : ''} nueva${n > 1 ? 's' : ''}!</p>
    <div class="row center mt"><button class="btn big green" id="reveal-extras">🔀 Descubrir carta${n > 1 ? 's' : ''} nueva${n > 1 ? 's' : ''}</button></div>`;
  const nextLabel = segx === 'r1x' ? '▶️ Empezar ronda 2' : '🎯 ¡Votación final!';
  return `<p class="muted mt">Nadie añadió nada más.</p>
    <div class="row center mt"><button class="btn big" id="next-phase">${nextLabel}</button></div>`;
}
function bindExtraNext(segx) {
  const r = $('#reveal-extras');
  if (r) r.onclick = () => startReveal(segx);
  const n = $('#next-phase');
  if (n) n.onclick = () => setPhase(segx === 'r1x' ? 'write_r2' : 'dotvote');
}

// ---------- VOTACIÓN FINAL (dot-voting: 3 puntos por persona) ----------
// A votación van solo las 5 propuestas MÁS COMENTADAS de la ronda 2 (reacciones + comentarios + "yo también"),
// para que los puntos se concentren en lo que de verdad ha movido al equipo.
function voteCandidates() {
  const cards = cardsInRevealOrder('r2');
  if (cards.length <= TOP_VOTE) return cards;
  return cards.map((c, idx) => ({ c, idx, s: cardScore(c.cid) }))
    .sort((a, b) => b.s - a.s || a.idx - b.idx)
    .slice(0, TOP_VOTE)
    .map(x => x.c);
}

function renderDotVote() {
  const cards = voteCandidates();
  if (!cards.length) { if (isAdmin()) setPhase('finished'); return; }
  const total = cardsInRevealOrder('r2').length;
  app.innerHTML = `
  <div class="screen">
    ${topbarHTML()}
    <div class="panel" style="max-width:640px">
      <h2 class="q-title">🎯 Votación final</h2>
      <p class="q-sub">Reparte tus <b>${DOT_POINTS} puntos</b> entre las propuestas que más te importen (puedes acumularlos en una). Anónimo, como todo.</p>
      ${total > cards.length ? `<p class="q-sub"><b>Se votan las ${cards.length} propuestas más comentadas</b> de las ${total} de la ronda 🔝</p>` : ''}
      <div id="dv-list">
        ${cards.map(c => {
          const s = cardScore(c.cid);
          return `
        <div class="dv-item" data-cid="${c.cid}">
          <div class="dv-txt">${fmt(c.propuesta || c.text)}${c.mejora ? `<div class="dv-sub">sobre: ${fmt(c.mejora)}</div>` : ''}
            ${s ? `<div class="dv-sub">💬 ${s} ${s === 1 ? 'interacción' : 'interacciones'} en la ronda</div>` : ''}</div>
          <div class="dv-ctl">
            <button class="icon-btn dv-minus">−</button>
            <span class="dv-n">0</span>
            <button class="icon-btn dv-plus">＋</button>
          </div>
        </div>`;
        }).join('')}
      </div>
      <p class="q-sub mt">Te quedan <b id="dv-left" style="font-size:20px">${DOT_POINTS}</b> puntos</p>
      <div class="row center mt"><button class="btn big" id="dv-send" disabled>🎯 Enviar mis puntos</button></div>
    </div>
  </div>`;
  const votes = {};
  const used = () => Object.values(votes).reduce((a, b) => a + b, 0);
  const refresh = () => {
    $('#dv-left').textContent = DOT_POINTS - used();
    $('#dv-send').disabled = used() !== DOT_POINTS;
    app.querySelectorAll('.dv-item').forEach(it => {
      it.querySelector('.dv-n').textContent = votes[it.dataset.cid] || 0;
      it.classList.toggle('voted', (votes[it.dataset.cid] || 0) > 0);
    });
  };
  app.querySelectorAll('.dv-item').forEach(it => {
    const cid = it.dataset.cid;
    it.querySelector('.dv-plus').onclick = () => { if (used() < DOT_POINTS) { votes[cid] = (votes[cid] || 0) + 1; refresh(); } };
    it.querySelector('.dv-minus').onclick = () => { if (votes[cid]) { votes[cid]--; refresh(); } };
  });
  $('#dv-send').onclick = async () => {
    if (used() !== DOT_POINTS) return;
    for (const [cid, n] of Object.entries(votes)) {
      if (n > 0) await runTransaction(gref('dotvotes/' + cid), v => (v || 0) + n);
    }
    await set(gref(`done/dv/${me.pid}`), true);
    toast('¡Puntos enviados! 🎯');
  };
  dynamicUpdate = () => {};
}

function renderDotWait() {
  app.innerHTML = `
  <div class="screen">
    ${topbarHTML()}
    <div style="text-align:center">
      <h2 class="q-title">🎯 Votación final</h2>
      <p class="q-sub" id="dv-progress"></p>
    </div>
    <div class="table-wrap">
      <div class="table-oval"></div>
      <div id="seats"></div>
      <div class="table-center">
        <div class="table-msg" id="table-msg"></div>
      </div>
    </div>
    <div id="dv-admin" class="row center"></div>
    ${adminControlsHTML({ withTimer: true })}
  </div>`;
  bindAdminControls();
  dynamicUpdate = () => {
    const ps = participants();
    const nDone = ps.filter(p => doneOf('dv')[p.pid]).length;
    $('#dv-progress').textContent = `${nDone} de ${ps.length} han repartido sus puntos…`;
    // la mesa con nombres: ✅ quien ya ha votado, 🎯 quien falta
    paintSeats($('#seats'), ps, { seg: 'dv', mode: 'vote' });
    const pend = pendingNames('dv');
    $('#table-msg').innerHTML = pend.length
      ? `Faltan por votar:<br>${pend.map(esc).join(' · ')}`
      : '¡Todo el mundo ha votado! 🎉';
    const da = $('#dv-admin');
    if (isAdmin()) {
      da.innerHTML = allDone('dv')
        ? `<button class="btn big green" id="show-results">🏆 Ver los resultados de la votación</button>`
        : `<span class="muted">Esperando al equipo…</span>`;
      const sr = $('#show-results'); if (sr) sr.onclick = () => setPhase('results');
    }
  };
}

// ---------- RESULTADOS DE LA VOTACIÓN (paso propio antes de terminar) ----------
function renderResults() {
  app.innerHTML = `
  <div class="screen">
    ${topbarHTML()}
    <div style="text-align:center;margin:6px 0 6px">
      <h1 class="title" style="font-size:32px">🏆 Resultados de la votación</h1>
      <p class="subtitle">Las mejoras que el equipo ha votado como prioritarias</p>
    </div>
    ${podiumHTML()}
    <div id="round-comments"></div>
    <div id="results-actions" class="no-print row center mt"></div>
    <div class="rack mt" id="results-rack"></div>
  </div>`;
  fanfare();
  confettiBurst($('.podium'));
  dynamicUpdate = () => {
    const rc = $('#round-comments');
    if (rc && !typingInside(rc)) rc.innerHTML = roundCommentsHTML();
    renderRack($('#results-rack'), [{ seg: 'r2', upTo: Infinity }]);
    const ra = $('#results-actions');
    if (!ra) return;
    if (isAdmin()) {
      ra.innerHTML = `<button class="btn big green" id="end-game">🎆 Terminar la retro</button>`;
      $('#end-game').onclick = () => setPhase('finished');
    } else {
      ra.innerHTML = `<p class="muted">Cuando lo hayáis visto, la administradora termina la retro 🎆</p>`;
    }
  };
}

// ---------- REVELADO ----------
function startReveal(seg) {
  const ids = shuffle(cardsOf(seg).map(c => c.cid));
  // la ronda de prueba no va carta a carta: se muestran todas de golpe (media + respuestas)
  const i = seg === 'r0' ? ids.length : -1;
  update(gref(), {
    ['reveal/' + seg]: { order: ids, i, shuffledAt: Date.now() },
    'meta/phase': 'reveal_' + seg,
    timer: null, // el cronómetro es solo para escribir: al revelar, fuera
  });
}

// atril de la ronda de prueba: media del equipo + todas las respuestas seguidas
function warmSummaryHTML() {
  const cards = cardsInRevealOrder('r0'); // barajadas: el orden de llegada delataría quién es quién
  const notas = cards.map(c => +c.nota).filter(n => n > 0);
  const media = notas.length ? notas.reduce((a, b) => a + b, 0) / notas.length : 0;
  const mediaTxt = (Math.round(media * 10) / 10).toString().replace('.', ',');
  return `
  <div class="rcard warm-summary">
    <span class="card-tag">🎲 Ronda de prueba</span>
    <div class="q-label">¿Cómo estás hoy? · media del equipo (${notas.length} resp.)</div>
    <div class="score-big">${esc(mediaTxt)}<span>/10</span></div>
    <div class="q-label">¿Estáis emocionados por jugar a ¡Retrosip!?</div>
    <div class="warm-answers">
      ${cards.map(c => `<div class="warm-answer">💬 ${fmt(c.emocion)}</div>`).join('')}
    </div>
  </div>`;
}

function nextPhaseAfterReveal(seg) {
  return seg === 'r0' ? 'write_r1'
    : seg === 'r1' ? 'extra_r1'
    : seg === 'r1x' ? 'write_r2'
    : seg === 'r2' ? 'extra_r2'
    : 'dotvote';
}
function nextPhaseLabel(seg) {
  return seg === 'r0' ? '▶️ ¡Empezar ronda 1!'
    : seg === 'r1' ? '💬 ¡¡Ronda de comentarios extras!!'
    : seg === 'r1x' ? '▶️ Empezar ronda 2'
    : seg === 'r2' ? '💬 ¡¡Ronda de comentarios extras!!'
    : '🎯 ¡Votación final!';
}

function renderReveal(seg) {
  app.innerHTML = `
  <div class="screen">
    ${topbarHTML()}
    <div class="reveal-stage">
      <div id="shuffle-zone" style="display:none">
        <div class="pile shuffling" id="shuffle-pile" style="margin:30px auto"></div>
        <p class="muted" style="text-align:center;font-weight:800">Barajando cartas… 🔀</p>
      </div>
      <div class="flip-zone" id="flip-zone"></div>
      <div id="reader-zone"></div>
      <div id="current-controls" class="current-controls"></div>
      <div id="reveal-actions" class="no-print"></div>
      <div class="rack" id="rack"></div>
    </div>
    ${adminControlsHTML({ withTimer: false })}
  </div>`;
  bindAdminControls();

  let lastShownI = null;

  dynamicUpdate = () => {
    const rv = (S.reveal || {})[seg] || { order: [], i: -1, shuffledAt: 0 };
    const order = rv.order || [];
    const cards = (S.cards || {})[seg] || {};
    const stillShuffling = Date.now() - (rv.shuffledAt || 0) < SHUFFLE_MS && rv.i === -1;

    // barajado (con sonido de xilófono, una vez por barajado)
    const sz = $('#shuffle-zone');
    sz.style.display = stillShuffling ? 'block' : 'none';
    if (stillShuffling) {
      if (shuffleSoundAt !== rv.shuffledAt) { shuffleSoundAt = rv.shuffledAt; xylophone(); }
      $('#shuffle-pile').innerHTML = order.slice(0, 8).map(() => '<div class="pcard"></div>').join('');
      setTimeout(() => { if (dynamicUpdate) dynamicUpdate(); }, SHUFFLE_MS + 100);
    }

    // carta grande actual (si i llega a order.length estamos en "repaso final" de la ronda)
    const review = rv.i >= order.length && order.length > 0;
    const fz = $('#flip-zone');
    const cc = $('#current-controls');
    const currentCid = (rv.i >= 0 && rv.i < order.length) ? order[rv.i] : null;
    if (review) {
      fz.innerHTML = (seg === 'r0'
        ? `<div class="review-banner">🎲 ¡Así llega el equipo hoy! 👇</div>${warmSummaryHTML()}`
        : `<div class="review-banner">🎉 ¡Ronda al completo! Repasad y comentad las cartas 👇</div>`)
        + ((seg === 'r1' || seg === 'r2') ? `<div id="highlights">${highlightsHTML(seg)}</div>` : '');
      fz.style.minHeight = '0';
      fz.style.flexDirection = 'column';
      fz.style.gap = '14px';
      cc.innerHTML = '';
      $('#reader-zone').innerHTML = '';
      lastShownI = null;
    } else if (!stillShuffling && currentCid) {
      if (lastShownI !== rv.i) {
        lastShownI = rv.i;
        fz.innerHTML = `<div class="big-card" id="bigcard">
          <div class="face back">🂠</div>
          <div class="face front">${bigCardInner(cards[currentCid], seg)}</div>
        </div>`;
        setTimeout(() => {
          const b = $('#bigcard');
          if (b) { b.classList.add('flipped'); flipSound(); confettiBurst(b); }
        }, 350);
      }
      // ruleta de lectura: quién lee esta carta en voz alta
      renderReader(rv, seg);
      // votos y comentarios de la carta que está en el atril
      if (!typingInside(cc)) {
        cc.innerHTML = `<div class="rcard spotlight">${controlsHTML(currentCid)}</div>`;
        bindCardControls(cc);
      }
    } else if (!stillShuffling && rv.i === -1) {
      fz.innerHTML = `<div class="big-card"><div class="face back" style="position:relative;backface-visibility:visible">🂠</div></div>`;
      cc.innerHTML = '';
      $('#reader-zone').innerHTML = '';
      lastShownI = null;
    }

    // acciones de la admin
    const ra = $('#reveal-actions');
    if (isAdmin() && !stillShuffling) {
      let btn;
      if (rv.i === -1) btn = `<button class="btn big green" id="flip-next">👀 ¡Dar la vuelta a la primera carta!</button>`;
      else if (rv.i < order.length - 1) btn = `<button class="btn big" id="flip-next">👉 Siguiente carta (${rv.i + 1}/${order.length})</button>`;
      else if (!review) btn = `<button class="btn big" id="flip-next">✅ Finalizar ronda y ver todas las cartas</button>`;
      else btn = `<button class="btn big green" id="phase-next">${nextPhaseLabel(seg)}</button>`;
      ra.innerHTML = `<div class="row center mt">${btn}</div>`;
      // al voltear cada carta se sortea automáticamente quién la lee (misma ruleta para todos),
      // pero el sorteo va por turnos: nadie repite hasta que hayan leído todos
      const fn = $('#flip-next'); if (fn) fn.onclick = () => {
        const next = rv.i + 1;
        const upd = { [`reveal/${seg}/i`]: next };
        const pick = next < order.length ? pickReader((rv.reader || {}).pid) : null;
        if (pick) {
          upd[`reveal/${seg}/reader`] = { pid: pick.pid, at: Date.now(), i: next };
          upd[`readCount/${pick.pid}`] = ((S.readCount || {})[pick.pid] || 0) + 1;
        }
        update(gref(), upd);
      };
      const pn = $('#phase-next'); if (pn) pn.onclick = () => setPhase(nextPhaseAfterReveal(seg));
    } else if (!isAdmin()) {
      ra.innerHTML = review
        ? `<p class="muted" style="text-align:center">Cuando terminéis de comentar, la administradora abre lo siguiente 🍿</p>`
        : `<p class="muted" style="text-align:center">La administradora va descubriendo las cartas… 🍿</p>`;
    }

    // estantería: las ya pasadas (la actual vive arriba); en el repaso final, todas
    renderRack($('#rack'), [{ seg, upTo: review ? Infinity : rv.i - 1 }]);
  };
}

// turno de lectura: lee quien MENOS veces haya leído en toda la retro (empate → sorteo entre ellos).
// Así cada carta y cada ronda las lee una persona distinta y participan todos.
function pickReader(prevPid) {
  const ps = participants();
  if (!ps.length) return null;
  const counts = S.readCount || {};
  const min = Math.min(...ps.map(p => counts[p.pid] || 0));
  let pool = ps.filter(p => (counts[p.pid] || 0) === min);
  const noPrev = pool.filter(p => p.pid !== prevPid); // ni siquiera dos seguidas
  if (noPrev.length) pool = noPrev;
  return pickOne(pool);
}
function readerTurnLabel(pid) {
  const ps = participants();
  const counts = S.readCount || {};
  const pending = ps.filter(p => p.pid !== pid && (counts[p.pid] || 0) < (counts[pid] || 1)).length;
  return pending ? `Faltan ${pending} por leer` : '¡Ha leído todo el equipo!';
}

// ruleta: todos ven la misma animación y el mismo resultado (elegido por la admin)
let readerAnimFor = 0;
function renderReader(rv, seg) {
  const rz = $('#reader-zone'); if (!rz) return;
  const rd = rv.reader;
  if (!rd || rd.i !== rv.i) { rz.innerHTML = ''; return; }
  const p = (S.players || {})[rd.pid];
  if (!p) { rz.innerHTML = ''; return; }
  const spinning = Date.now() - rd.at < 800;
  if (spinning && readerAnimFor !== rd.at) {
    readerAnimFor = rd.at;
    rz.innerHTML = `<div class="reader-big spin" id="reader-chip">
      <span class="reader-face" id="reader-face">🦊</span>
      <span class="reader-label">🎡 Sorteando quién la lee…</span>
    </div>`;
    const ps = participants();
    const iv = setInterval(() => {
      const face = $('#reader-face');
      if (!face || Date.now() - rd.at >= 800) {
        clearInterval(iv);
        if (dynamicUpdate) dynamicUpdate();
        return;
      }
      face.textContent = ps[Math.floor(Math.random() * ps.length)].animal;
      tone(700 + Math.random() * 300, 0, .05, 'square', .06);
    }, 90);
  } else if (!spinning) {
    rz.innerHTML = `<div class="reader-big done">
      <span class="reader-face">${esc(p.animal)}</span>
      <span class="reader-label">📖 ¡La lee <b>${esc(p.name)}</b>!
        <small class="reader-turn">${esc(readerTurnLabel(rd.pid))}</small></span>
    </div>`;
  }
}

// resumen de la ronda: temas repetidos + cartas con más interacciones
const STOPWORDS = new Set(('que de la el los las un una unos unas y o u en a al del se nos con para por como mas pero sus su lo es son esta estan estamos ser han hay este esta estos estas eso esa esos esas cuando donde muy sin sobre entre hasta desde porque ya le les me mi tu te ti nuestro nuestra hace hacer haciendo cosas cosa vez veces todo toda todos todas algo alguien poco mucho mucha muchos muchas falta creo pienso siento sigue siga tiene tienen tenemos puede pueden podemos deberia deberiamos seria bien mal mejor peor mejorar propuesta tambien').split(' '));
// diccionario de temas: agrupa palabras que hablan de lo mismo
const THEME_DICT = {
  'Comunicación': ['comunicacion','comunicar','comunicamos','comunicado','hablar','hablado','hablamos','hablando','hablemos','avisar','aviso','avisos','avisamos','informar','informacion','enterado','enterarme','conversar','dialogo','contarnos','decirnos','silencio'],
  'Coordinación y organización': ['coordinacion','coordinar','coordinarnos','organizacion','organizar','organizamos','planificacion','planificar','planning','pisamos','pisan','solapamos','duplicado'],
  'Colaboración y apoyo': ['colaboracion','colaborar','apoyo','apoyar','apoyarnos','ayuda','ayudar','ayudarnos','ayudamos','individualismo','solos','compartir','compartimos'],
  'Revisiones de código': ['revision','revisiones','revisar','review','reviews','aprobar','aprobacion','aprobaciones'],
  'Despliegues': ['despliegue','despliegues','desplegar','deploy','produccion','release','releases','pipeline'],
  'Calidad y errores': ['calidad','test','tests','testing','pruebas','bug','bugs','error','errores','fallo','fallos','fallan','falla','romper','rompe','roto'],
  'Tareas y asignación': ['tarea','tareas','ticket','tickets','jira','asignacion','asignar','asignadas','reparto','sprint','scope'],
  'Tiempos y plazos': ['plazo','plazos','retraso','retrasos','tarde','deadline','estimacion','estimaciones','estimar','lento','lentos','bloqueo','bloqueos','bloqueado'],
};
const TOKEN_TO_THEME = (() => {
  const m = {};
  for (const [theme, words] of Object.entries(THEME_DICT)) words.forEach(w => { m[w] = theme; });
  return m;
})();
const normWord = w => w.normalize('NFD').replace(/[̀-ͯ]/g, '');

// analiza las cartas (+ sus comentarios) y agrupa por temas; devuelve los 3 más fuertes
function analyzeThemes(seg) {
  const cards = cardsInRevealOrder(seg);
  if (cards.length < 2) return { clusters: [], cards };
  const textOf = c => {
    const comments = Object.values((S.comments || {})[c.cid] || {}).map(m => m.text).join(' ');
    return [c.text, c.mejora, c.propuesta, c.emocion, comments].filter(Boolean).join(' ');
  };
  const clusters = {}; // clave → {label, cardIds:Set, display}
  cards.forEach(c => {
    for (const orig of (textOf(c).toLowerCase().match(/[a-záéíóúüñ]{4,}/g) || [])) {
      const w = normWord(orig);
      if (STOPWORDS.has(w)) continue;
      const theme = TOKEN_TO_THEME[w] || TOKEN_TO_THEME[w.replace(/e?s$/, '')];
      const key = theme || w.replace(/e?s$/, '');
      if (!clusters[key]) clusters[key] = { label: theme || null, display: orig, cardIds: new Set() };
      clusters[key].cardIds.add(c.cid);
    }
  });
  const byCid = Object.fromEntries(cards.map(c => [c.cid, c]));
  const list = Object.values(clusters)
    .filter(cl => cl.cardIds.size >= 2)
    .map(cl => {
      const ids = [...cl.cardIds];
      const inter = ids.reduce((a, cid) => a + cardScore(cid), 0);
      return { ...cl, ids, inter, score: cl.cardIds.size * 10 + inter + (cl.label ? 5 : 0) };
    })
    .sort((a, b) => b.score - a.score);
  // sin solapes: una carta cuenta para su tema más fuerte
  const used = new Set();
  const topClusters = [];
  for (const cl of list) {
    const fresh = cl.ids.filter(id => !used.has(id));
    if (fresh.length < 2) continue;
    fresh.forEach(id => used.add(id));
    topClusters.push({ ...cl, ids: fresh });
    if (topClusters.length === 3) break;
  }
  return { clusters: topClusters, cards, byCid };
}

function highlightsHTML(seg) {
  const { clusters, cards, byCid } = analyzeThemes(seg);
  if (!cards || cards.length < 2) return '';
  const medals = ['🥇', '🥈', '🥉'];
  if (clusters.length) {
    return `
    <div class="panel highlights mt">
      <h3 style="color:var(--flesip)">🧠 Los temas de la ronda</h3>
      <p class="muted" style="margin-top:4px">Agrupación automática de cartas y comentarios que hablan de lo mismo.</p>
      ${clusters.map((cl, i) => {
        const label = cl.label || (cl.display.charAt(0).toUpperCase() + cl.display.slice(1));
        const conclusion = seg === 'r1'
          ? `«${label}» destaca como algo que está funcionando: lo mencionan ${cl.ids.length} cartas${cl.inter ? ` y suma ${cl.inter} interacciones` : ''}.`
          : `El equipo señala «${label}» como tema a trabajar: aparece en ${cl.ids.length} cartas${cl.inter ? ` y suma ${cl.inter} interacciones` : ''}.`;
        return `
        <div class="theme-block">
          <div class="theme-head">${medals[i]} <b>${esc(label)}</b>
            <span class="pts">${cl.ids.length} cartas${cl.inter ? ` · ${cl.inter} interacc.` : ''}</span>
          </div>
          <p class="theme-conclusion">${esc(conclusion)}</p>
          <div class="theme-quotes">
            ${cl.ids.map(cid => { const c = byCid[cid]; return `<div class="warm-answer">🃏 ${fmt(c.mejora || c.text || c.emocion || '')}</div>`; }).join('')}
          </div>
        </div>`;
      }).join('')}
    </div>`;
  }
  // sin temas claros: enseña las cartas con más interacciones
  const top = cards.map(c => ({ c, s: cardScore(c.cid) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 3);
  if (!top.length) return '';
  return `
  <div class="panel highlights mt">
    <h3 style="color:var(--flesip)">✨ Lo más destacado de la ronda</h3>
    ${top.map(({ c, s }) => `
    <div class="hl-row">⭐
      <div style="flex:1">
        <div class="freetext">${fmt(c.mejora || c.text || c.emocion || '')}</div>
        ${c.propuesta ? `<div class="hl-prop">💡 <b>Propuesta:</b> ${fmt(c.propuesta)}</div>` : ''}
      </div>
      <span class="pts">${s} interacc.</span>
    </div>`).join('')}
  </div>`;
}

// los comentarios de la ronda, recogidos al FINAL de la votación (para que no se pierda nada de lo hablado)
function roundCommentsHTML(segs = ['r2', 'r2x']) {
  const blocks = [];
  segs.forEach(seg => cardsInRevealOrder(seg).forEach(c => {
    const cms = Object.values((S.comments || {})[c.cid] || {}).sort((a, b) => (a.t || 0) - (b.t || 0));
    if (!cms.length) return;
    blocks.push(`
      <div class="rc-block">
        <div class="rc-card">🃏 ${fmt(c.mejora || c.text || '')}</div>
        ${cms.map(m => `<div class="comment">💬 ${esc(m.text)}</div>`).join('')}
      </div>`);
  }));
  if (!blocks.length) return '';
  return `
  <div class="panel mt" style="max-width:640px;text-align:left">
    <h3 style="color:var(--flesip)">💬 Los comentarios de la ronda</h3>
    <p class="muted" style="margin-top:4px">Todo lo que comentasteis sobre las cartas, junto y anónimo.</p>
    ${blocks.join('')}
  </div>`;
}

// podio con las mejoras más votadas (dot-voting)
function podiumHTML() {
  const dv = S.dotvotes || {};
  const cards = (S.cards || {}).r2 || {};
  const top = Object.entries(dv).filter(([cid]) => cards[cid]).sort((a, b) => b[1] - a[1]).slice(0, 3);
  if (!top.length) return '';
  const medals = ['🥇', '🥈', '🥉'];
  return `
  <div class="panel podium mt">
    <h3 style="color:var(--flesip);margin-bottom:10px">🏆 Prioridades votadas por el equipo</h3>
    ${top.map(([cid, n], i) => `
    <div class="podium-row">
      <span class="medal">${medals[i]}</span>
      <div class="freetext" style="flex:1">${fmt(cards[cid].propuesta || cards[cid].text)}${cards[cid].mejora ? `<div class="dv-sub">sobre: ${fmt(cards[cid].mejora)}</div>` : ''}</div>
      <span class="pts">${n} pts</span>
    </div>`).join('')}
  </div>`;
}

function bigCardInner(c, seg) {
  if (!c) return '';
  if (c.warm) return `
    <span class="card-tag">🎲 Ronda de prueba</span>
    <div class="q-label">¿Cómo estás hoy?</div>
    <div class="score-big">${esc(String(c.nota))}<span>/10</span></div>
    <div class="q-label">¿Estás emocionado por jugar a ¡Retrosip!?</div>
    <div class="freetext">${fmt(c.emocion)}</div>`;
  if (c.mejora) return `
    <span class="card-tag">A mejorar</span>
    <div class="mej-block"><b>🔧 A mejorar</b>${fmt(c.mejora)}</div>
    <div class="prop-block"><b>💡 Propuesta</b>${fmt(c.propuesta)}</div>`;
  return `<span class="card-tag">${c.extra ? '✨ Comentario extra' : (seg === 'r1' ? 'Se hizo bien' : 'Carta')}</span><div class="freetext">${fmt(c.text)}</div>`;
}

// ---------- votos + comentarios de una carta ----------
function controlsHTML(cid, { printable = false } = {}) {
  const rx = (S.reactions || {})[cid] || {};
  const cms = Object.values((S.comments || {})[cid] || {});
  const mine = new Set(JSON.parse(localStorage.getItem('rx_' + cid) || '[]'));
  const mt = metooCount(cid);
  const mtMine = localStorage.getItem('mt_' + cid) === '1';
  return `
    ${cms.length ? `<div class="comments">${cms.map(m => `<div class="comment">💬 ${esc(m.text)}</div>`).join('')}</div>` : ''}
    <div class="react-row">
      <button class="react-btn metoo ${mtMine ? 'mine' : ''}" data-metoo="${cid}" title="A mí también me pasa">🙋 yo también${mt ? `<span class="cnt">${mt}</span>` : ''}</button>
      ${REACTIONS.map(e => `<button class="react-btn ${mine.has(e) ? 'mine' : ''}"
        data-cid="${cid}" data-e="${e}">${e}${rx[e] ? `<span class="cnt">${rx[e]}</span>` : ''}</button>`).join('')}
      ${printable ? '' : `<button class="react-btn bubble-btn" data-bubble="${cid}">💬</button>`}
    </div>
    <div class="comment-form" data-cf="${cid}" style="display:none">
      <input type="text" placeholder="Comentario anónimo…" maxlength="240">
      <button class="btn small" data-send="${cid}">➤</button>
    </div>`;
}
function bindCardControls(el) {
  el.querySelectorAll('.react-btn[data-cid]').forEach(b => b.onclick = () => {
    const { cid, e } = b.dataset;
    const key = 'rx_' + cid;
    const mine = new Set(JSON.parse(localStorage.getItem(key) || '[]'));
    const adding = !mine.has(e);
    adding ? mine.add(e) : mine.delete(e);
    localStorage.setItem(key, JSON.stringify([...mine]));
    runTransaction(gref(`reactions/${cid}/${e}`), v => Math.max(0, (v || 0) + (adding ? 1 : -1)));
  });
  el.querySelectorAll('[data-metoo]').forEach(b => b.onclick = () => {
    const cid = b.dataset.metoo;
    const key = 'mt_' + cid;
    const adding = localStorage.getItem(key) !== '1';
    localStorage.setItem(key, adding ? '1' : '0');
    runTransaction(gref('metoo/' + cid), v => Math.max(0, (v || 0) + (adding ? 1 : -1)));
  });
  el.querySelectorAll('[data-bubble]').forEach(b => b.onclick = () => {
    const f = el.querySelector(`[data-cf="${b.dataset.bubble}"]`);
    if (!f) return;
    f.style.display = f.style.display === 'none' ? 'flex' : 'none';
    if (f.style.display === 'flex') f.querySelector('input').focus();
  });
  el.querySelectorAll('[data-send]').forEach(b => b.onclick = () => {
    const cid = b.dataset.send;
    const inp = el.querySelector(`[data-cf="${cid}"] input`);
    const t = inp.value.trim();
    if (!t) return;
    push(gref('comments/' + cid), { text: t, t: Date.now() });
    inp.value = '';
  });
}

// ---------- ESTANTERÍA (cartas ya vistas, ordenadas por votos+comentarios) ----------
function renderRack(el, specs, { printable = false } = {}) {
  if (!el) return;
  if (typingInside(el)) return;

  el.innerHTML = specs.map(({ seg, upTo }) => {
    const rv = (S.reveal || {})[seg] || {};
    const order = rv.order || [];
    const cards = (S.cards || {})[seg] || {};
    let shown = order.slice(0, (upTo === Infinity ? order.length : Math.max(0, upTo + 1))).filter(cid => cards[cid]);
    if (!shown.length) return '';
    // puntos de la votación final primero, luego reacciones/comentarios (empate: orden de revelado)
    shown = shown.map((cid, idx) => ({ cid, idx, score: dotPoints(cid) * 100 + cardScore(cid) }))
      .sort((a, b) => b.score - a.score || a.idx - b.idx)
      .map(x => x.cid);
    return `
    <h3>${SEG_TITLES[seg]} <span class="muted">(${shown.length})</span></h3>
    <div class="rack-grid">
      ${shown.map(cid => {
        const c = cards[cid];
        let body;
        if (c.warm) body = `<div class="txt"><span class="q-mini">¿Cómo estás hoy?</span> <b>${esc(String(c.nota))}/10</b><br><span class="q-mini">¿Emocionado por jugar?</span> ${fmt(c.emocion)}</div>`;
        else if (c.mejora) body = `<div class="txt">${fmt(c.mejora)}</div><div class="prop"><b>💡 Propuesta</b>${fmt(c.propuesta)}</div>`;
        else body = `<div class="txt">${c.extra ? '✨ ' : ''}${fmt(c.text)}</div>`;
        const pts = dotPoints(cid);
        return `<div class="rcard ${c.mejora ? 'improve' : ''} ${c.extra ? 'extra' : ''}">
          ${pts ? `<span class="pts-badge">🏆 ${pts}</span>` : ''}${body}${controlsHTML(cid, { printable })}</div>`;
      }).join('')}
    </div>`;
  }).join('');
  bindCardControls(el);
}

// ---------- FINAL ----------
function renderFinished() {
  const p = myPlayer();
  const inv = p && p.inviteId ? (S.invites || {})[p.inviteId] : null;
  app.innerHTML = `
  <div class="screen">
    ${topbarHTML()}
    <div style="text-align:center;margin:6px 0 16px">
      <h1 class="title" style="font-size:36px">¡Retro terminada! 🎆</h1>
      ${iAmPresenter() ? '' : '<p class="subtitle">Gracias por abrir las cartas… y un poquito el corazón 💙</p>'}
    </div>
    ${inv ? `
    <div class="msg-card">
      <div class="to">Para ti, ${esc(p.animal)} ${esc(p.name)}</div>
      <div class="body">${fmt(inv.message)}</div>
      <div class="seal">💌</div>
      <p class="muted mt">Este mensaje es solo para ti — nadie más lo ve.</p>
      <div class="row center mt no-print"><button class="btn secondary mail-cta" id="mail-admin">💌 Envía un mensaje<small>(solo lo verá la administradora)</small></button></div>
    </div>` : isAdmin() ? `
    <div class="msg-card">
      <div class="to">¡Gran retro! ⭐</div>
      <div class="body">Gracias por abrir las cartas… y un poquito el corazón 💙</div>
      <div class="seal">🎉</div>
    </div>` : ''}
    ${podiumHTML()}
    <div class="row center mt no-print">
      <a class="btn secondary" href="#/g/${gid}/resumen">📄 Ver resumen completo</a>
      <button class="btn" id="print-pdf">⬇️ Descargar PDF</button>
    </div>
    <div class="row center no-print"><button class="btn ghost" id="pdf-help">¿No se te descarga el PDF?</button></div>
    <div class="rack mt" id="final-rack"></div>
    ${adminControlsHTML({ withTimer: false })}
  </div>`;
  bindAdminControls();
  const pp = $('#print-pdf');
  if (pp) pp.onclick = goSummaryAndPrint;
  const ph = $('#pdf-help');
  if (ph) ph.onclick = pdfHelp;
  const ma = $('#mail-admin');
  if (ma) ma.onclick = openMailComposer;
  dynamicUpdate = () => {
    renderRack($('#final-rack'), ALL_SEGS.map(seg => ({ seg, upTo: Infinity })));
  };
}

// ---------- RESUMEN / PDF ----------
// La descarga fallaba por dos motivos: se lanzaba la impresión antes de que el resumen
// estuviera pintado (salía en blanco o a medias) y en el móvil no siempre se abre el diálogo.
// Ahora se espera a que haya contenido de verdad y hay una ayuda a mano si no se abre.
let wantPrint = false;
let printing = false;
function goSummaryAndPrint() {
  wantPrint = true;
  location.hash = `#/g/${gid}/resumen`;
}
function printSummary() {
  if (printing) return;
  printing = true;
  let tries = 0;
  const go = () => {
    const rack = $('#sum-rack');
    if ((!rack || !rack.children.length) && tries++ < 40) return setTimeout(go, 100); // hasta 4 s esperando el contenido
    requestAnimationFrame(() => setTimeout(() => {
      toast('Elige «Guardar como PDF» en el diálogo 🖨️');
      try { window.print(); } catch (e) { pdfHelp(); }
      printing = false;
    }, 300));
  };
  go();
}
function pdfHelp() {
  const url = location.origin + location.pathname + `#/g/${gid}/resumen`;
  const ov = showModal(`
    <h3 style="color:var(--flesip)">🖨️ ¿No se descarga el PDF?</h3>
    <p class="muted mt">Pasa en algunos móviles y en los navegadores que van dentro de Teams o Slack. Tres salidas:</p>
    <ul class="help-list">
      <li><b>En el ordenador:</b> menú del navegador → <b>Imprimir</b> → destino <b>«Guardar como PDF»</b>.</li>
      <li><b>En el móvil:</b> botón de compartir → <b>Imprimir</b> → separa los dedos sobre la vista previa → <b>Guardar en Archivos</b>.</li>
      <li><b>Si estás dentro de Teams o Slack:</b> copia el enlace y ábrelo en Chrome o Safari.</li>
    </ul>
    <div class="link-box"><code>${esc(url)}</code><button class="btn small" id="cp-sum">Copiar</button></div>`);
  ov.querySelector('#cp-sum').onclick = () => navigator.clipboard.writeText(url).then(() => toast('Enlace del resumen copiado 📋'));
}

function renderSummary() {
  const players = participants();
  const d = new Date(S.meta.createdAt || Date.now());
  app.innerHTML = `
  <div class="screen">
    <div class="print-header">
      <div class="brand">FLESIP · RETROSIP</div>
      <h1 class="title">${esc(S.meta.name)}</h1>
      <p class="subtitle">${d.toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' })} · respuestas 100% anónimas</p>
      <div class="participants">
        ${players.map(p => `<span class="chip-person">${esc(p.animal)} ${esc(p.name)}</span>`).join('')}
      </div>
      <p class="muted" style="margin-top:6px">Participaron ${players.length} personas + administradora. Ninguna respuesta está ligada a una persona.</p>
    </div>
    <div class="row center no-print" style="margin-bottom:14px">
      <a class="btn ghost" href="#/g/${gid}">← Volver al juego</a>
      <button class="btn" id="sum-print">⬇️ Descargar PDF</button>
      <button class="btn ghost" id="sum-help">¿No se descarga?</button>
    </div>
    ${podiumHTML()}
    <div class="rack" id="sum-rack"></div>
  </div>`;
  $('#sum-print').onclick = () => printSummary();
  $('#sum-help').onclick = pdfHelp;
  dynamicUpdate = () => {
    renderRack($('#sum-rack'), ALL_SEGS.map(seg => ({ seg, upTo: Infinity })));
    // si se ha llegado aquí desde el botón "Descargar PDF", se imprime al terminar de pintar
    if (wantPrint) { wantPrint = false; printSummary(); }
  };
}

// ---------- fuegos artificiales ----------
let fxRunning = false;
function fxCheck(phase) {
  const cv = $('#fx-canvas');
  if (phase === 'finished' && !summaryMode) { cv.classList.add('on'); if (!fxRunning) { fanfare(); fireworks(cv); } }
  else { cv.classList.remove('on'); fxRunning = false; }
}
function fireworks(cv) {
  fxRunning = true;
  const ctx = cv.getContext('2d');
  const fit = () => { cv.width = innerWidth; cv.height = innerHeight; };
  fit(); addEventListener('resize', fit);
  const parts = [];
  const colors = ['#4055c4', '#ec4899', '#f59e0b', '#16a37f', '#293C8E', '#8b5cf6'];
  let bursts = 0;
  const boom = () => {
    const x = cv.width * (0.15 + Math.random() * 0.7), y = cv.height * (0.15 + Math.random() * 0.4);
    const col = colors[Math.floor(Math.random() * colors.length)];
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * Math.PI * 2, sp = 2 + Math.random() * 4;
      parts.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 1, col });
    }
    bursts++;
  };
  const loop = () => {
    if (!fxRunning) { ctx.clearRect(0, 0, cv.width, cv.height); return; }
    ctx.clearRect(0, 0, cv.width, cv.height);
    for (const p of parts) {
      p.x += p.vx; p.y += p.vy; p.vy += 0.05; p.life -= 0.012;
      if (p.life <= 0) continue;
      ctx.globalAlpha = p.life;
      ctx.fillStyle = p.col;
      ctx.beginPath(); ctx.arc(p.x, p.y, 3 * p.life, 0, 7); ctx.fill();
    }
    ctx.globalAlpha = 1;
    for (let i = parts.length - 1; i >= 0; i--) if (parts[i].life <= 0) parts.splice(i, 1);
    if (Math.random() < 0.05 && bursts < 24) boom();
    requestAnimationFrame(loop);
  };
  boom(); boom();
  loop();
  setTimeout(() => { fxRunning = false; $('#fx-canvas').classList.remove('on'); }, 14000);
}

// ---------- cambio de fase ----------
function setPhase(phase) {
  update(gref(), { 'meta/phase': phase, timer: null });
}
