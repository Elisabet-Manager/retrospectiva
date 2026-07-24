// ============================================================
//  Retro Flesip — juego de cartas anónimo para retrospectivas
// ============================================================
import { firebaseConfig } from './firebase-config.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getDatabase, ref, onValue, set, update, push, runTransaction, onDisconnect, get
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js';

// ---------- constantes ----------
const ANIMALS = ['🦊','🐼','🐸','🦁','🐙','🦄','🐢','🐧','🦜','🐬','🐨','🐝','🐯','🦉','🐹','🦋'];
const REACTIONS = ['👍','❤️','👏','💡','🔥'];
const QUESTIONS = {
  r1: { title: '¿Qué hicimos bien? 🥳', hint: 'Escribe una cosa que consideras que se hizo bien' },
  r2: { title: '¿En qué podemos mejorar? 🚀', hint: 'Una cosa a mejorar + tu propuesta de mejora' },
};
const PHASE_LABEL = {
  lobby: '🛋️ Sala de espera', write_r1: '✍️ Ronda 1 — escribiendo', reveal_r1: '🃏 Ronda 1 — descubriendo',
  extra_r1: '💬 Comentarios extra', reveal_r1x: '✨ Cartas nuevas', write_r2: '✍️ Ronda 2 — escribiendo',
  reveal_r2: '🃏 Ronda 2 — descubriendo', extra_r2: '💬 Comentarios extra', reveal_r2x: '✨ Cartas nuevas',
  finished: '🎆 ¡Retro terminada!',
};
const SEG_OF_PHASE = {
  write_r1: 'r1', reveal_r1: 'r1', extra_r1: 'r1x', reveal_r1x: 'r1x',
  write_r2: 'r2', reveal_r2: 'r2', extra_r2: 'r2x', reveal_r2x: 'r2x',
};
const SEG_TITLES = { r1: 'Ronda 1 · ¿Qué hicimos bien?', r1x: 'Extras de la ronda 1', r2: 'Ronda 2 · ¿En qué podemos mejorar?', r2x: 'Extras de la ronda 2' };

// ---------- estado global ----------
let db = null;
let gid = null;          // id de la partida
let S = null;            // snapshot actual de la partida
let me = null;           // {pid, adminKey?}
let currentViewKey = ''; // para no reconstruir la vista mientras se escribe
let dynamicUpdate = null;
let timerInterval = null;
let beeped = false;
let unsubGame = null;

const $ = (sel, el = document) => el.querySelector(sel);
const app = $('#app');

// ---------- utilidades ----------
const rand = (n = 10) => Array.from(crypto.getRandomValues(new Uint8Array(n))).map(b => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shuffle = a => { const x = [...a]; for (let i = x.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [x[i], x[j]] = [x[j], x[i]]; } return x; };

function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  $('#toast-zone').appendChild(t);
  setTimeout(() => t.remove(), 3200);
}

function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, .25, .5].forEach(d => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination);
      o.frequency.value = 880; g.gain.setValueAtTime(.18, ctx.currentTime + d);
      g.gain.exponentialRampToValueAtTime(.001, ctx.currentTime + d + .2);
      o.start(ctx.currentTime + d); o.stop(ctx.currentTime + d + .22);
    });
  } catch (e) { /* sin sonido, no pasa nada */ }
}

function saveLocal() { localStorage.setItem('retro_' + gid, JSON.stringify(me)); }
function loadLocal(g) { try { return JSON.parse(localStorage.getItem('retro_' + g)) || {}; } catch { return {}; } }

const gref = (path = '') => ref(db, `games/${gid}${path ? '/' + path : ''}`);
const isAdmin = () => !!(me && me.adminKey && S && S.meta && me.adminKey === S.meta.adminKey);
const myPlayer = () => (S && S.players && me && me.pid) ? S.players[me.pid] : null;

function playerList() { return Object.entries(S.players || {}).map(([pid, p]) => ({ pid, ...p })); }
function seatPlayers() { return playerList().filter(p => !p.isAdmin); }
function cardsOf(seg) { return Object.entries((S.cards || {})[seg] || {}).map(([cid, c]) => ({ cid, ...c })); }
function doneOf(seg) { return (S.done || {})[seg] || {}; }
function allDone(seg) { const d = doneOf(seg); return playerList().every(p => d[p.pid]); }
function pendingNames(seg) { const d = doneOf(seg); return playerList().filter(p => !d[p.pid] && !p.isAdmin).map(p => `${p.animal} ${p.name}`); }

// ============================================================
//  ARRANQUE + ROUTER
// ============================================================
// route() usa summaryMode: se declara aquí para que exista antes del primer init()
let summaryMode = false;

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
  if (gid === g && S) { currentViewKey = ''; render(); return; }
  closeGame();
  gid = g;
  me = loadLocal(gid);
  unsubGame = onValue(gref(), snap => {
    S = snap.val();
    if (!S) { renderNotFound(); return; }
    render();
  });
  setupPresence();
}
function closeGame() {
  if (unsubGame) { unsubGame(); unsubGame = null; }
  gid = null; S = null; me = null; currentViewKey = '';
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
  const joined = !!myPlayer() || isAdmin() && S.players && S.players['admin'];
  const key = [summaryMode ? 'sum' : 'game', phase, isAdmin(), !!myPlayer(), iDone].join('|');

  if (key !== currentViewKey) {
    currentViewKey = key;
    dynamicUpdate = null;
    if (summaryMode) renderSummary();
    else if (!myPlayer()) renderJoin();
    else renderPhase(phase, seg, iDone);
    fxCheck(phase);
  }
  if (dynamicUpdate) dynamicUpdate();
  tickTimerSetup();
}

// ---------- pantalla: falta config ----------
function renderNeedsConfig() {
  app.innerHTML = `
  <div class="screen"><div class="panel" style="text-align:center">
    <div style="font-size:52px">🔌</div>
    <h1 class="title">Falta conectar Firebase</h1>
    <p class="subtitle">Aún no se ha pegado la configuración de Firebase en <code>js/firebase-config.js</code>. En cuanto esté, esta pantalla desaparece.</p>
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
      <h1 class="title" style="font-size:38px">Retro de cartas 🃏</h1>
      <p class="subtitle">Respuestas anónimas, cartas boca abajo y cero vergüenza.</p>
    </div>
    <div class="panel">
      <label class="field">Nombre de la retro
        <input type="text" id="gname" placeholder="Ej: Retro Sprint 18" maxlength="60">
      </label>
      <label class="field mt">Personas invitadas <span class="req-hint">· email + mensaje final secreto ✉️</span></label>
      <p class="muted">El mensaje solo lo verá esa persona al terminar el juego, con los fuegos artificiales 🎆</p>
      <div id="invites"></div>
      <div class="row mt"><button class="btn secondary" id="add-invite">➕ Añadir persona</button></div>
      <div class="row center mt"><button class="btn big" id="create">🚀 Crear la retro</button></div>
    </div>
  </div>`;
  const invites = $('#invites');
  const addRow = () => {
    const d = document.createElement('div');
    d.className = 'invite-row';
    d.innerHTML = `
      <div class="inner">
        <input type="email" class="inv-email" placeholder="email@flesip.com">
        <textarea class="inv-msg" placeholder="Mensaje final secreto para esta persona 💌"></textarea>
      </div>
      <button class="icon-btn" title="Quitar">🗑️</button>`;
    d.querySelector('.icon-btn').onclick = () => d.remove();
    invites.appendChild(d);
  };
  addRow(); addRow(); addRow();
  $('#add-invite').onclick = addRow;
  $('#create').onclick = async () => {
    const name = $('#gname').value.trim();
    if (!name) return toast('Ponle un nombre a la retro 🙂');
    const rows = [...invites.querySelectorAll('.invite-row')].map(r => ({
      email: r.querySelector('.inv-email').value.trim().toLowerCase(),
      message: r.querySelector('.inv-msg').value.trim(),
    })).filter(r => r.email);
    if (!rows.length) return toast('Añade al menos un email');
    const missing = rows.filter(r => !r.message);
    if (missing.length) return toast('Falta el mensaje final de: ' + missing.map(r => r.email).join(', '));

    const adminKey = rand(12);
    const newRef = push(ref(db, 'games'));
    const invitesObj = {};
    rows.forEach(r => { invitesObj[rand(8)] = r; });
    await set(newRef, {
      meta: { name, adminKey, phase: 'lobby', createdAt: Date.now() },
      invites: invitesObj,
      players: { admin: { name: 'Facilitadora', animal: '⭐', isAdmin: true, online: true } },
    });
    localStorage.setItem('retro_' + newRef.key, JSON.stringify({ pid: 'admin', adminKey }));
    location.hash = '#/g/' + newRef.key;
    setTimeout(() => toast('¡Retro creada! Copia el enlace de jugadores 👇'), 600);
  };
}

// ============================================================
//  UNIRSE — elegir email → nombre + animalito
// ============================================================
function renderJoin() {
  // si tengo adminKey válida pero no player (caso raro), créame como admin
  if (isAdmin()) {
    set(gref('players/admin'), { name: 'Facilitadora', animal: '⭐', isAdmin: true, online: true });
    me.pid = 'admin'; saveLocal();
    return;
  }
  const claimed = new Set(playerList().map(p => p.inviteId).filter(Boolean));
  const invites = Object.entries(S.invites || {});
  app.innerHTML = `
  <div class="screen">
    <div style="text-align:center;margin-bottom:14px">
      <div class="brand">FLESIP · RETRO</div>
      <h1 class="title">${esc(S.meta.name)}</h1>
      <p class="subtitle">¿Quién eres? Elige tu email 👇</p>
    </div>
    <div class="panel">
      <div class="email-list">
        ${invites.map(([iid, inv]) => {
          const taken = claimed.has(iid);
          const who = taken ? playerList().find(p => p.inviteId === iid) : null;
          return `<button class="email-item" data-iid="${iid}" ${taken ? 'disabled' : ''}>
            <span>📧</span> ${esc(inv.email)}
            ${taken ? `<span class="who">ya dentro como ${who ? esc(who.animal + ' ' + who.name) : '…'}</span>` : ''}
          </button>`;
        }).join('')}
      </div>
      <div id="step2" style="display:none">
        <label class="field mt">Tu nombre <span class="req-hint">*</span>
          <input type="text" id="pname" maxlength="24" placeholder="Como quieres que te vean en la mesa">
        </label>
        <label class="field mt">Elige tu animalito <span class="req-hint">*</span></label>
        <div class="animal-grid">
          ${ANIMALS.map(a => `<button class="animal-btn" data-a="${a}">${a}</button>`).join('')}
        </div>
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
    $('#pname').focus();
  });
  app.querySelectorAll('.animal-btn').forEach(b => b.onclick = () => {
    chosenAnimal = b.dataset.a;
    app.querySelectorAll('.animal-btn').forEach(x => x.classList.remove('sel'));
    b.classList.add('sel');
  });
  $('#join').onclick = async () => {
    const name = $('#pname').value.trim();
    if (!chosenInvite) return toast('Elige tu email');
    if (!name) return toast('Escribe tu nombre');
    if (!chosenAnimal) return toast('¡Elige un animalito! 🐾');
    // comprueba que nadie lo pilló mientras tanto
    const snap = await get(gref('players'));
    const taken = Object.values(snap.val() || {}).some(p => p.inviteId === chosenInvite);
    if (taken) { toast('Vaya, alguien acaba de coger ese email 😅'); currentViewKey = ''; render(); return; }
    const pref = push(gref('players'));
    await set(pref, { inviteId: chosenInvite, name, animal: chosenAnimal, online: true, joinedAt: Date.now() });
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
  if (phase.startsWith('write_')) return iDone ? renderTable({ mode: 'waiting', seg }) : renderWrite(seg);
  if (phase.startsWith('reveal_')) return renderReveal(seg);
  if (phase.startsWith('extra_')) return iDone ? renderTable({ mode: 'extra-wait', seg }) : renderExtra(seg);
  if (phase === 'finished') return renderFinished();
}

// ---------- barra superior ----------
function topbarHTML() {
  return `
  <div class="topbar">
    <span class="game-name">🃏 ${esc(S.meta.name)}</span>
    <span class="phase-chip" id="phase-chip">${PHASE_LABEL[S.meta.phase]}</span>
    <span class="timer-chip" id="timer-chip" style="display:none">⏱️ <span id="timer-txt">0:00</span></span>
  </div>`;
}

// ---------- cronómetro (visible para todos, lo maneja la admin) ----------
function timerControlsHTML() {
  if (!isAdmin()) return '';
  return `
  <div class="row center mt no-print" id="timer-controls">
    <span class="muted">⏱️ Cronómetro:</span>
    ${[1, 2, 3, 5].map(m => `<button class="btn small secondary t-set" data-m="${m}">${m} min</button>`).join('')}
    <button class="btn small ghost" id="t-stop">✖ parar</button>
  </div>`;
}
function bindTimerControls(root = app) {
  root.querySelectorAll('.t-set').forEach(b => b.onclick = () => {
    const m = +b.dataset.m;
    set(gref('timer'), { endsAt: Date.now() + m * 60000, min: m });
    beeped = false;
  });
  const stop = root.querySelector('#t-stop');
  if (stop) stop.onclick = () => set(gref('timer'), null);
}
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
    if (left === 0 && !beeped) { beeped = true; beep(); toast('⏱️ ¡Tiempo! (se puede seguir escribiendo)'); }
    if (left > 0) beeped = false;
  }, 400);
}

// ---------- LA MESA ----------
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
    <div id="table-actions" style="text-align:center"></div>
    ${timerControlsHTML()}
  </div>`;
  bindTimerControls();

  dynamicUpdate = () => {
    const players = seatPlayers();
    const done = seg ? doneOf(seg) : {};
    const nCards = seg ? cardsOf(seg).length : 0;

    // asientos alrededor de la mesa
    const seats = $('#seats'); if (!seats) return;
    seats.innerHTML = players.map((p, idx) => {
      const n = players.length;
      const ang = (idx / n) * 2 * Math.PI - Math.PI / 2;
      const cx = 50 + 44 * Math.cos(ang), cy = 52 + 46 * Math.sin(ang);
      const isDone = !!done[p.pid];
      const writing = seg && mode !== 'lobby' && !isDone;
      return `<div class="seat ${isDone ? 'done' : ''} ${p.online ? 'online' : ''} ${writing ? 'writing' : ''}"
        style="left:${cx}%;top:${cy}%">
        <div class="mini-card">${isDone ? '' : '?'}</div>
        <div class="avatar">${esc(p.animal)}<span class="dot"></span></div>
        <div class="pname">${esc(p.name)}</div>
      </div>`;
    }).join('');

    // montón central
    const pile = $('#pile');
    pile.innerHTML = Array.from({ length: Math.min(nCards, 12) }, (_, i) =>
      `<div class="pcard" style="transform:rotate(${(i * 37) % 24 - 12}deg) translate(${(i * 13) % 10 - 5}px,${-i * 2}px)"></div>`).join('');
    $('#pile-count').textContent = nCards ? `${nCards} carta${nCards > 1 ? 's' : ''} en el montón` : '';

    // mensaje central + acciones
    const msg = $('#table-msg'), actions = $('#table-actions');
    const total = playerList().length;
    const nDone = seg ? Object.keys(done).length : 0;

    if (mode === 'lobby') {
      const joined = players.length;
      const totalInv = Object.keys(S.invites || {}).length;
      msg.textContent = joined ? `${joined} de ${totalInv} en la mesa 👋` : 'Esperando a que entre el equipo…';
      actions.innerHTML = isAdmin()
        ? `${linksHTML()}<div class="row center mt"><button class="btn big" id="start-r1">🎬 Empezar ronda 1</button></div>`
        : `<p class="muted mt">La facilitadora empezará la ronda en nada… 🍿</p>`;
      if (isAdmin()) { bindLinks(); $('#start-r1').onclick = () => setPhase('write_r1'); }
    } else { // waiting / extra-wait
      const pend = pendingNames(seg);
      const adminPending = !doneOf(seg)['admin'];
      msg.innerHTML = pend.length || adminPending
        ? `Faltan por jugar:<br>${pend.map(esc).join(' · ')}${adminPending ? (pend.length ? ' · ' : '') + '⭐ facilitadora' : ''}`
        : '¡Todas las cartas están en el montón! 🎉';
      if (isAdmin()) {
        const all = allDone(seg);
        if (mode === 'waiting') {
          actions.innerHTML = `<div class="row center mt">
            <button class="btn big ${all ? 'green' : ''}" id="do-reveal" ${nCards ? '' : 'disabled'}>
              🔀 Barajar y descubrir ${all ? '' : `(faltan ${total - nDone})`}
            </button></div>`;
          $('#do-reveal').onclick = () => startReveal(seg);
        } else { // extra-wait
          actions.innerHTML = all ? extraNextHTML(seg) : `<p class="muted mt">Esperando respuestas… (${nDone}/${total})</p>`;
          if (all) bindExtraNext(seg);
        }
      } else {
        actions.innerHTML = `<p class="muted mt">Tu carta ya está en el montón 😎 Esperando al resto…</p>`;
      }
    }
  };
}

function linksHTML() {
  const base = location.origin + location.pathname;
  const playerLink = `${base}#/g/${gid}`;
  const adminLink = `${base}#/g/${gid}/k/${S.meta.adminKey}`;
  return `
  <div class="panel mt" style="max-width:620px;margin-inline:auto;text-align:left">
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

// ---------- ESCRITURA ----------
function renderWrite(seg) {
  const q = QUESTIONS[seg];
  const two = seg === 'r2';
  app.innerHTML = `
  <div class="screen">
    ${topbarHTML()}
    <div class="panel" style="max-width:560px">
      <h2 class="q-title">${q.title}</h2>
      <p class="q-sub">${q.hint}</p>
      ${two ? `
        <label class="field mt">¿Qué se puede mejorar? <span class="req-hint">* obligatorio</span>
          <textarea id="a1" placeholder="Escribe una cosa que se puede mejorar…"></textarea>
        </label>
        <label class="field mt">¿Cuál es tu propuesta de mejora? <span class="req-hint">* obligatorio</span>
          <textarea id="a2" placeholder="¿Cómo lo mejorarías tú?"></textarea>
        </label>`
        : `
        <label class="field mt">Tu respuesta <span class="req-hint">* obligatorio</span>
          <textarea id="a1" placeholder="Escribe una cosa que se hizo bien…"></textarea>
        </label>`}
      <p class="muted mt">🤫 Tu respuesta es 100% anónima: en cuanto la envíes, tu carta cae al montón sin tu nombre.</p>
      <div class="row center mt"><button class="btn big" id="send">🂠 Enviar mi carta al montón</button></div>
    </div>
    ${timerControlsHTML()}
  </div>`;
  bindTimerControls();
  $('#send').onclick = async () => {
    const a1 = $('#a1').value.trim();
    const a2 = two ? $('#a2').value.trim() : null;
    if (!a1 || (two && !a2)) return toast('Los campos son obligatorios: rellénalos todos 🙏');
    const card = two ? { mejora: a1, propuesta: a2 } : { text: a1 };
    await push(gref('cards/' + seg), card);
    await set(gref(`done/${seg}/${me.pid}`), true);
    toast('¡Carta enviada al montón! 🃏');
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
          <textarea id="extra-txt" placeholder="Cuenta, cuenta…"></textarea>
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
    await push(gref('cards/' + segx), { text: t, extra: true });
    await set(gref(`done/${segx}/${me.pid}`), 'yes');
    toast('¡Carta nueva al montón! ✨');
  };
  dynamicUpdate = () => {};
}

function extraNextHTML(segx) {
  const n = cardsOf(segx).length;
  const nextLabel = segx === 'r1x'
    ? (n ? '' : '▶️ Empezar ronda 2')
    : (n ? '' : '🎆 Terminar la retro');
  if (n) return `<p class="muted mt">✨ ¡Hay ${n} carta${n > 1 ? 's' : ''} nueva${n > 1 ? 's' : ''}!</p>
    <div class="row center mt"><button class="btn big green" id="reveal-extras">🔀 Descubrir carta${n > 1 ? 's' : ''} nueva${n > 1 ? 's' : ''}</button></div>`;
  return `<p class="muted mt">Nadie añadió nada más.</p>
    <div class="row center mt"><button class="btn big" id="next-phase">${nextLabel}</button></div>`;
}
function bindExtraNext(segx) {
  const r = $('#reveal-extras');
  if (r) r.onclick = () => startReveal(segx);
  const n = $('#next-phase');
  if (n) n.onclick = () => setPhase(segx === 'r1x' ? 'write_r2' : 'finished');
}

// ---------- REVELADO ----------
function startReveal(seg) {
  const ids = shuffle(cardsOf(seg).map(c => c.cid));
  update(gref(), {
    ['reveal/' + seg]: { order: ids, i: -1, shuffledAt: Date.now() },
    'meta/phase': 'reveal_' + seg,
  });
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
      <div id="reveal-actions" class="no-print"></div>
      <div class="rack" id="rack"></div>
    </div>
  </div>`;

  let lastShownI = null;

  dynamicUpdate = () => {
    const rv = (S.reveal || {})[seg] || { order: [], i: -1, shuffledAt: 0 };
    const order = rv.order || [];
    const cards = (S.cards || {})[seg] || {};
    const stillShuffling = Date.now() - (rv.shuffledAt || 0) < 2200 && rv.i === -1;

    // barajado
    const sz = $('#shuffle-zone');
    sz.style.display = stillShuffling ? 'block' : 'none';
    if (stillShuffling) {
      $('#shuffle-pile').innerHTML = order.slice(0, 8).map(() => '<div class="pcard"></div>').join('');
      setTimeout(() => { if (dynamicUpdate) dynamicUpdate(); }, 2300);
    }

    // carta grande actual
    const fz = $('#flip-zone');
    if (!stillShuffling && rv.i >= 0 && rv.i < order.length) {
      const cid = order[rv.i];
      if (lastShownI !== rv.i) {
        lastShownI = rv.i;
        fz.innerHTML = `<div class="big-card" id="bigcard">
          <div class="face back">🂠</div>
          <div class="face front">${bigCardInner(cards[cid], seg)}</div>
        </div>`;
        setTimeout(() => { const b = $('#bigcard'); if (b) b.classList.add('flipped'); }, 350);
      }
    } else if (!stillShuffling && rv.i === -1) {
      fz.innerHTML = `<div class="big-card"><div class="face back" style="position:relative;backface-visibility:visible">🂠</div></div>`;
      lastShownI = null;
    } else if (rv.i >= order.length - 1 && order.length) {
      // última ya revelada: se queda visible (el rack ya las tiene todas)
    }

    // acciones de la admin
    const ra = $('#reveal-actions');
    if (isAdmin() && !stillShuffling) {
      const done = rv.i >= order.length - 1;
      let btn;
      if (rv.i === -1) btn = `<button class="btn big green" id="flip-next">👀 Voltear la primera carta</button>`;
      else if (!done) btn = `<button class="btn big" id="flip-next">👉 Siguiente carta (${rv.i + 1}/${order.length})</button>`;
      else {
        const after = seg === 'r1' ? ['extra_r1', '💬 Pasar a comentarios extra']
          : seg === 'r1x' ? ['write_r2', '▶️ Empezar ronda 2']
          : seg === 'r2' ? ['extra_r2', '💬 Pasar a comentarios extra']
          : ['finished', '🎆 Terminar la retro'];
        btn = `<button class="btn big green" id="phase-next">${after[1]}</button>`;
      }
      ra.innerHTML = `<div class="row center mt">${btn}</div>`;
      const fn = $('#flip-next'); if (fn) fn.onclick = () => set(gref(`reveal/${seg}/i`), rv.i + 1);
      const pn = $('#phase-next'); if (pn) pn.onclick = () => {
        const after = seg === 'r1' ? 'extra_r1' : seg === 'r1x' ? 'write_r2' : seg === 'r2' ? 'extra_r2' : 'finished';
        setPhase(after);
      };
    } else if (!isAdmin()) {
      ra.innerHTML = `<p class="muted" style="text-align:center">La facilitadora va descubriendo las cartas… 🍿</p>`;
    }

    // estantería con las ya reveladas
    renderRack($('#rack'), [{ seg, upTo: rv.i }]);
  };
}

function bigCardInner(c, seg) {
  if (!c) return '';
  if (c.mejora) return `
    <span class="card-tag">A mejorar</span>
    <div>${esc(c.mejora)}</div>
    <div class="prop-block"><b>💡 Propuesta</b>${esc(c.propuesta)}</div>`;
  return `<span class="card-tag">${c.extra ? '✨ Comentario extra' : (seg === 'r1' ? 'Se hizo bien' : 'Carta')}</span><div>${esc(c.text)}</div>`;
}

// ---------- ESTANTERÍA (cartas boca arriba + votos + comentarios) ----------
// specs: [{seg, upTo}] — upTo = índice máximo revelado (o Infinity para todas)
function renderRack(el, specs, { printable = false } = {}) {
  if (!el) return;
  // no machacar el rack si se está escribiendo un comentario dentro
  if (el.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;

  el.innerHTML = specs.map(({ seg, upTo }) => {
    const rv = (S.reveal || {})[seg] || {};
    const order = rv.order || [];
    const cards = (S.cards || {})[seg] || {};
    const shown = order.slice(0, (upTo === Infinity ? order.length : upTo + 1)).filter(cid => cards[cid]);
    if (!shown.length) return '';
    return `
    <h3>${SEG_TITLES[seg]} <span class="muted">(${shown.length})</span></h3>
    <div class="rack-grid">
      ${shown.map(cid => {
        const c = cards[cid];
        const rx = (S.reactions || {})[cid] || {};
        const cms = Object.values((S.comments || {})[cid] || {});
        const mine = new Set(JSON.parse(localStorage.getItem('rx_' + cid) || '[]'));
        return `
        <div class="rcard ${c.mejora ? 'improve' : ''} ${c.extra ? 'extra' : ''}">
          ${c.mejora
            ? `<div class="txt">${esc(c.mejora)}</div><div class="prop"><b>💡 Propuesta</b>${esc(c.propuesta)}</div>`
            : `<div class="txt">${c.extra ? '✨ ' : ''}${esc(c.text)}</div>`}
          ${cms.length ? `<div class="comments">${cms.map(m => `<div class="comment">💬 ${esc(m.text)}</div>`).join('')}</div>` : ''}
          <div class="react-row">
            ${REACTIONS.map(e => `<button class="react-btn ${mine.has(e) ? 'mine' : ''} ${printable ? 'no-print-btn' : ''}"
              data-cid="${cid}" data-e="${e}">${e}${rx[e] ? `<span class="cnt">${rx[e]}</span>` : ''}</button>`).join('')}
            ${printable ? '' : `<button class="react-btn bubble-btn" data-bubble="${cid}">💬</button>`}
          </div>
          <div class="comment-form" id="cf-${cid}" style="display:none">
            <input type="text" placeholder="Comentario anónimo…" maxlength="240">
            <button class="btn small" data-send="${cid}">➤</button>
          </div>
        </div>`;
      }).join('')}
    </div>`;
  }).join('');

  // votos (toggle anónimo con contador)
  el.querySelectorAll('.react-btn[data-cid]').forEach(b => b.onclick = () => {
    const { cid, e } = b.dataset;
    const key = 'rx_' + cid;
    const mine = new Set(JSON.parse(localStorage.getItem(key) || '[]'));
    const adding = !mine.has(e);
    adding ? mine.add(e) : mine.delete(e);
    localStorage.setItem(key, JSON.stringify([...mine]));
    runTransaction(gref(`reactions/${cid}/${e}`), v => Math.max(0, (v || 0) + (adding ? 1 : -1)));
  });
  // comentarios
  el.querySelectorAll('[data-bubble]').forEach(b => b.onclick = () => {
    const f = $('#cf-' + b.dataset.bubble, el);
    f.style.display = f.style.display === 'none' ? 'flex' : 'none';
    if (f.style.display === 'flex') f.querySelector('input').focus();
  });
  el.querySelectorAll('[data-send]').forEach(b => b.onclick = () => {
    const cid = b.dataset.send;
    const inp = $('#cf-' + cid + ' input', el);
    const t = inp.value.trim();
    if (!t) return;
    push(gref('comments/' + cid), { text: t, t: Date.now() });
    inp.value = '';
  });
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
      <p class="subtitle">Gracias por abrir las cartas… y un poquito el corazón 💙</p>
    </div>
    ${inv ? `
    <div class="msg-card">
      <div class="to">Para ti, ${esc(p.animal)} ${esc(p.name)}</div>
      <div class="body">${esc(inv.message)}</div>
      <div class="seal">💌</div>
      <p class="muted mt">Este mensaje es solo para ti — nadie más lo ve.</p>
    </div>` : isAdmin() ? `
    <div class="msg-card">
      <div class="to">¡Gran retro, facilitadora! ⭐</div>
      <div class="body">Cada persona está viendo ahora su mensaje secreto. Abajo tienes todas las cartas y el resumen para compartir.</div>
      <div class="seal">🎉</div>
    </div>` : ''}
    <div class="row center mt no-print">
      <a class="btn secondary" href="#/g/${gid}/resumen">📄 Ver resumen completo</a>
      ${isAdmin() ? `<button class="btn" id="print-pdf">⬇️ Descargar PDF</button>` : ''}
    </div>
    <div class="rack mt" id="final-rack"></div>
  </div>`;
  const pp = $('#print-pdf');
  if (pp) pp.onclick = () => { location.hash = `#/g/${gid}/resumen`; setTimeout(() => window.print(), 900); };
  dynamicUpdate = () => {
    renderRack($('#final-rack'), ['r1', 'r1x', 'r2', 'r2x'].map(seg => ({ seg, upTo: Infinity })));
  };
}

// ---------- RESUMEN / PDF ----------
function renderSummary() {
  const players = seatPlayers();
  const d = new Date(S.meta.createdAt || Date.now());
  app.innerHTML = `
  <div class="screen">
    <div class="print-header">
      <div class="brand">FLESIP · RETROSPECTIVA</div>
      <h1 class="title">${esc(S.meta.name)}</h1>
      <p class="subtitle">${d.toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' })} · respuestas 100% anónimas</p>
      <div class="participants">
        ${players.map(p => `<span class="chip-person">${esc(p.animal)} ${esc(p.name)}</span>`).join('')}
      </div>
      <p class="muted" style="margin-top:6px">Participaron ${players.length} personas + facilitadora. Ninguna respuesta está ligada a una persona.</p>
    </div>
    <div class="row center no-print" style="margin-bottom:14px">
      <a class="btn ghost" href="#/g/${gid}">← Volver al juego</a>
      <button class="btn" onclick="window.print()">⬇️ Descargar PDF</button>
    </div>
    <div class="rack" id="sum-rack"></div>
  </div>`;
  dynamicUpdate = () => {
    renderRack($('#sum-rack'), ['r1', 'r1x', 'r2', 'r2x'].map(seg => ({ seg, upTo: Infinity })), { printable: false });
  };
}

// ---------- fuegos artificiales ----------
let fxRunning = false;
function fxCheck(phase) {
  const cv = $('#fx-canvas');
  if (phase === 'finished' && !summaryMode) { cv.classList.add('on'); if (!fxRunning) fireworks(cv); }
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
  const updates = { 'meta/phase': phase, timer: null };
  update(gref(), updates);
}
