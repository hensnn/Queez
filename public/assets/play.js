'use strict';
/* Hráčský klient (mobil). */

const $app = document.getElementById('app');
const LS_KEY = 'kviz_player';
let cfg = { app_name: 'Kvíz' };
let transport = null;
let sess = null;          // {pin, token, name}
let stopTimer = null;
let connOk = true;
let local = { qIndex: -1, sel: [] };   // lokální výběr u otázky s více správnými odpověďmi
let last = null;          // poslední stav ze serveru
let myLastChoice = {};    // index otázky → moje volba (u tajného hlasování ji server po uzavření smaže)

const store = {
  load() { try { return JSON.parse(localStorage.getItem(LS_KEY)); } catch (e) { return null; } },
  save(s) { try { localStorage.setItem(LS_KEY, JSON.stringify(s)); } catch (e) { /* soukromý režim */ } },
  clear() { try { localStorage.removeItem(LS_KEY); } catch (e) { /* nic */ } },
};

/** Zastaví běžící odpočet. Musí se volat PŘED vytvořením nové obrazovky (ta si spouští vlastní odpočet). */
function stopTick() {
  if (stopTimer) { stopTimer(); stopTimer = null; }
}

function shell(...content) {
  put($app, !connOk ? h('div', { class: 'banner conn' }, tr('Spojení ztraceno, zkouším znovu…')) : null, content);
}

/* ---------- připojení ---------- */
function showJoin(pin, message) {
  stopTick();
  if (transport) { transport.stop(); transport = null; }
  const pinIn = h('input', { type: 'text', inputmode: 'numeric', pattern: '[0-9]*', maxlength: 8, autocomplete: 'off', value: pin || '' });
  const nameIn = h('input', { type: 'text', maxlength: 20, autocomplete: 'nickname', placeholder: tr('Např. Honza') });
  const err = h('div', { class: 'err' }, message || '');
  const btn = h('button', { class: 'btn' }, tr('Připojit se'));
  const go = async () => {
    err.textContent = '';
    btn.disabled = true;
    const r = await postJson('../api/join.php', { pin: pinIn.value.trim(), name: nameIn.value });
    btn.disabled = false;
    if (!r.ok) { err.textContent = r.message; return; }
    sess = { pin: r.data.pin, token: r.data.token, name: r.data.name };
    store.save(sess);
    myLastChoice = {};
    connect();
  };
  btn.addEventListener('click', go);
  nameIn.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  shell(h('div', { class: 'p-wrap' }, h('div', { class: 'p-center' },
    cfg.logo ? h('img', { class: 'logo-join', src: '../' + cfg.logo, alt: cfg.app_name || '' }) : null,
    cfg.logo ? null : h('div', { class: 'title-bubble' }, '🎲 ' + cfg.app_name),   // s logem se název neopakuje
    h('div', { class: 'card' },
      h('h1', {}, tr('Připoj se ke hře! 🎉')),
      h('label', {}, tr('PIN hry')), pinIn,
      h('label', {}, tr('Vaše jméno')), nameIn,
      err, btn))));
  (pin ? nameIn : pinIn).focus();
}

function connect() {
  last = null;
  local = { qIndex: -1, sel: [] };
  transport = new PollTransport({
    url: '../api/state.php?game=' + encodeURIComponent(sess.pin) + '&role=player&token=' + encodeURIComponent(sess.token),
    onState: st => { last = st; connOk = true; render(st); },
    onStatus: ok => {
      if (ok !== connOk) { connOk = ok; if (last) render(last); }
    },
    onFatal: (status, d) => {
      const pin = sess ? sess.pin : '';
      store.clear(); sess = null;
      showJoin(status === 404 ? '' : pin, (d && d.message) || tr('Připojení se nezdařilo.'));
    },
  });
  transport.start();
}

/* ---------- vykreslení ---------- */
function head(st, extra) {
  return h('div', { class: 'p-top' },
    h('span', { class: 'pill who-pill' }, st.me ? avatar(st.me.name, 'sm') : null, h('span', { class: 'pn' }, st.me ? st.me.name : '')),
    extra || null,
    h('span', { class: 'pill gold' }, '⭐ ' + (st.me ? st.me.score : 0)));
}

let lastScreen = null;
/** Třída rozložení odpovědních tlačítek podle nastavení (auto = bez třídy). */
function layoutClass(st) {
  return st.game.layout === 'grid' ? ' lay-grid' : st.game.layout === 'list' ? ' lay-list' : '';
}

function render(st) {
  const screen = st.phase + ':' + (st.question ? st.question.index : '-');
  $app.classList.toggle('still', screen === lastScreen);   // bez animací při pouhé aktualizaci stejné obrazovky
  lastScreen = screen;
  stopTick();
  const body = ({ lobby: viewLobby, question: viewQuestion, reveal: viewReveal, leaderboard: viewBoard, finished: viewFinished }[st.phase] || viewLobby)(st);
  shell(st.paused ? h('div', { class: 'banner' }, tr('Hra je pozastavená')) : null, body,
    h('div', { class: 'rules-link' }, h('button', { onclick: openRules }, tr('📋 Pravidla hry'))));
}

function viewLobby(st) {
  return h('div', { class: 'p-wrap' }, h('div', { class: 'p-center' },
    avatar(st.me.name, 'xl'),
    h('div', { class: 'big' }, tr('Jsi ve hře, {name}! 🎉', { name: st.me.name })),
    h('div', {}, tr('Čekáme na start od moderátora…')),
    h('div', { class: 'pill' }, tr('👥 Hráčů: {n}', { n: st.game.players_count }))));
}

function viewQuestion(st) {
  const q = st.question;
  if (local.qIndex !== q.index) { local = { qIndex: q.index, sel: [] }; }
  const me = st.me;
  if (me.choice) myLastChoice[q.index] = me.choice;
  const selected = local.sel.length ? local.sel : (me.choice || []);
  const timeEl = h('div', { class: 'timer' }, '');
  const hasLimit = q.time_limit > 0;
  const status = h('div', { class: 'p-center', style: 'flex:0;margin:.8rem 0' });

  const sendChoice = async choice => {
    const r = await postJson('../api/answer.php', { pin: sess.pin, token: sess.token, choice });
    if (!r.ok) {
      put(status, h('div', { class: 'pill' }, r.message));
      if (r.status === 401) { transport.poke(); }
      return;
    }
    myLastChoice[q.index] = choice;
    transport.poke();
  };

  const reading = !!q.reading;   // hlasový režim: otázka se ještě předčítá, odpočet nezačal
  const waiting0 = !st.paused && waitMs(q) > 0;   // odpočet před hlasováním: otázka je vidět, ale hlasovat ještě nejde
  const early = !!st.game.early_vote;              // nastavení: vybrat odpověď lze už při čtení / odpočtu, odešle se až po jejich konci
  const preOpen = reading || waiting0;             // hlasování ještě není otevřené
  const closed = () => {
    if (st.paused) return true;
    if (reading || waitMs(q) > 0) return !early;
    const r = remainingMs(q, st.paused);
    return r !== null && r <= 0;
  };
  const locked = (preOpen && !early) || (me.answered && !st.game.allow_change_answer);

  const hasText = q.options.some(o => o.text !== null);
  const tiles = h('div', { class: 'tiles n' + q.options.length + (hasText ? ' txt' : '') + layoutClass(st) },
    q.options.map(o => {
      const isSel = selected.includes(o.pos);
      const cnt = q.counts ? q.counts[o.pos] : null;
      return h('button', {
        class: 'tile c' + o.pos + (isSel ? ' sel' : ''),
        disabled: locked,
        'aria-label': tr('Odpověď {n}', { n: o.pos + 1 }),
        onclick: () => {
          if (closed()) return;
          if (q.multi) {
            local.sel = (local.sel.length ? local.sel : (me.choice || [])).slice();
            const i = local.sel.indexOf(o.pos);
            if (i >= 0) local.sel.splice(i, 1); else local.sel.push(o.pos);
            render(st);
          } else {
            local.sel = [o.pos];
            if (!(reading || waitMs(q) > 0)) sendChoice([o.pos]);   // před otevřením hlasování se jen vybere
            render(st);
          }
        },
      }, h('span', { class: 'shape' }, SHAPES[o.pos]),
      st.game.letters && o.text !== null ? h('span', { class: 'letter' }, 'ABCDEF'[o.pos]) : null,
      o.text !== null ? h('span', { class: 'tx' }, o.text) : null,
      cnt !== null ? h('span', { class: 'cnt' }, cnt) : null);
    }));

  const submit = q.multi && !locked && !preOpen
    ? h('button', { class: 'btn', disabled: !selected.length, onclick: () => sendChoice(selected.slice().sort()) },
        me.answered ? tr('Změnit odpověď') : tr('Odeslat odpověď'))
    : null;

  if (me.answered) {
    const fb = me.was_correct === true ? tr('Správně! 🎉') : me.was_correct === false ? tr('Tentokrát ne 😅') : null;
    put(status, h('div', { class: 'big' }, fb || tr('Odpověď odeslána ✔')),
      st.game.allow_change_answer ? h('div', { class: 'pill' }, tr('Do konce limitu ji můžete změnit')) : null);
  }

  if (preOpen) {
    const what = reading ? tr('🔊 Čte se otázka') : tr('⏳ Hlasování se otevře za chvilku');
    const hint = !early ? (reading ? tr(', odpověď půjde za chvilku') : '')
      : (local.sel.length ? tr(' – odpověď je vybraná, odešle se po začátku hlasování') : tr(' – odpověď můžete vybrat už teď, odešle se po začátku hlasování'));
    put(status, h('div', { class: 'pill' }, what + hint));
  } else if (early && !st.paused && !me.answered && local.sel.length && !local.autoSent) {
    // hlasování se právě otevřelo → odeslat odpověď vybranou předem (čas se počítá od tohoto okamžiku)
    local.autoSent = true;
    sendChoice(local.sel.slice().sort());
  }

  stopTimer = every(200, () => {
    if (reading) { timeEl.textContent = '🔊'; return; }
    if (waiting0) {
      const w = waitMs(q);
      if (w <= 0) { render(st); return; }   // hlasování se otevřelo → překreslit s povolenými tlačítky
      timeEl.textContent = Math.ceil(w / 1000);
      timeEl.className = 'timer wait';
      setRing(timeEl, w, (st.game.pre_countdown || 1) * 1000);
      return;
    }
    const r = remainingMs(q, st.paused);
    if (!hasLimit || r === null) { timeEl.textContent = '∞'; return; }
    const s = Math.ceil(r / 1000);
    timeEl.textContent = st.paused ? '⏸' : s;
    timeEl.className = 'timer' + (s <= (st.game.warn_seconds || 5) && !st.paused ? ' low' : '');
    setRing(timeEl, r, q.time_limit * 1000);
  });

  return h('div', { class: 'p-wrap' },
    h('div', { class: 'p-top' }, h('span', { class: 'pill' }, '❓ ' + (q.index + 1) + ' / ' + q.total), timeEl,
      h('span', { class: 'pill gold' }, '⭐ ' + me.score)),
    q.text || q.image ? h('div', { class: 'qbox' },
      q.text ? h('div', { class: 'qtext' }, q.text) : null,
      q.image ? h('img', { class: 'qimg', src: '../api/media.php?f=' + encodeURIComponent(q.image), alt: '' }) : null) : null,
    tiles, submit, status);
}

function viewReveal(st) {
  const q = st.question, r = st.reveal, me = st.me;
  let box;
  if (me.was_correct === true) box = h('div', { class: 'result good' }, tr('🎉 Správně!'), h('div', { class: 'big' }, '+' + pointsText(me.points_gained)));
  else if (me.was_correct === false) box = h('div', { class: 'result bad' }, me.answered ? tr('😅 Tentokrát ne') : tr('😴 Bez odpovědi'), me.answered && me.points_gained ? h('div', { class: 'big' }, '+' + pointsText(me.points_gained)) : null);
  else box = h('div', { class: 'result neutral' }, me.answered ? tr('🗳️ Díky za hlas!') : tr('😴 Bez odpovědi'));
  const mine = me.choice || myLastChoice[q.index] || [];
  const isPoll = q.type === 'poll';
  const tiles = h('div', { class: 'tiles n' + q.options.length + (q.options.some(o => o.text !== null) ? ' txt' : '') + layoutClass(st), style: 'flex:0' },
    q.options.map(o => h('div', {
      class: 'tile c' + o.pos + (!isPoll && r.correct.includes(o.pos) ? ' ok' : (!isPoll ? ' dim' : '')) + (mine.includes(o.pos) ? ' sel' : '') + (!isPoll && mine.includes(o.pos) && !r.correct.includes(o.pos) ? ' bad' : ''),   // vybraná špatná odpověď = křížek
      style: 'min-height:4rem',
    }, h('span', { class: 'shape' }, SHAPES[o.pos]), o.text !== null ? h('span', { class: 'tx' }, o.text) : null,
    r.counts ? h('span', { class: 'cnt' }, r.counts[o.pos]) : null)));
  return h('div', { class: 'p-wrap' }, head(st),
    q.text ? h('div', { class: 'qbox', style: 'margin-bottom:.8rem' }, h('div', { class: 'qtext', style: 'font-size:1.15rem' }, q.text)) : null,
    box,
    h('div', { class: 'p-center', style: 'flex:0;margin:.8rem 0' },
      h('div', { class: 'big' }, placeText(me.rank)), h('div', {}, pointsText(me.score) + (me.streak > 1 ? tr(' · série {n}🔥', { n: me.streak }) : ''))),
    tiles,
    r.explanation ? h('div', { class: 'expl', style: 'margin-top:.8rem' }, r.explanation) : null);
}

function lbList(st) {
  return h('ul', { class: 'lb' }, (st.leaderboard || []).map(r =>
    h('li', { class: r.name === st.me.name ? 'me' : '' },
      h('span', { class: 'rk' }, r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : r.rank + '.'),
      avatar(r.name, 'sm'), h('span', { class: 'nm' }, r.name),
      r.gained ? h('span', { class: 'gn' }, '+' + r.gained) : null, h('span', {}, r.score))));
}

function viewBoard(st) {
  return h('div', { class: 'p-wrap' }, head(st),
    h('div', { class: 'big', style: 'text-align:center;margin:.5rem 0' }, st.game.is_last ? tr('🏁 Konečné pořadí') : tr('📊 Průběžné pořadí')),
    lbList(st),
    h('div', { class: 'p-center', style: 'flex:0;margin-top:1rem' }, h('div', { class: 'big' }, tr('Vy: {place}', { place: placeText(st.me.rank) })), h('div', {}, pointsText(st.me.score))),
    h('div', { class: 'p-center', style: 'flex:0;margin-top:1rem' }, st.game.is_last ? tr('Za chvíli se vyhlásí vítěz…') : tr('Čekejte na další otázku…')));
}

function viewFinished(st) {
  const medal = st.me.rank === 1 ? '🥇' : st.me.rank === 2 ? '🥈' : st.me.rank === 3 ? '🥉' : '🏁';
  return h('div', { class: 'p-wrap' }, st.me.rank <= 3 ? confetti(46) : null, h('div', { class: 'p-center', style: 'flex:0;margin:1rem 0' },
    h('div', { class: 'huge' }, medal), h('div', { class: 'big' }, tr('Konec hry!')),
    h('div', { class: 'big' }, placeText(st.me.rank)), h('div', {}, pointsText(st.me.score))),
    lbList(st),
    h('button', { class: 'btn sec', onclick: () => { store.clear(); sess = null; if (transport) transport.stop(); showJoin(''); } }, tr('Připojit se k nové hře')));
}

/* ---------- pravidla hry (jen ke čtení) ---------- */
let rulesBg = null;
function closeRules() { if (rulesBg) { rulesBg.remove(); rulesBg = null; } }
async function openRules() {
  closeRules();
  const bg = h('div', { class: 'modal-bg', onclick: e => { if (e.target === bg) closeRules(); } });
  rulesBg = bg;
  document.body.append(bg);
  const close = h('div', { class: 'foot' }, h('button', { class: 'sec', onclick: closeRules }, tr('Zavřít')));
  put(bg, h('div', { class: 'modal' }, h('div', { class: 'body' }, tr('Načítám pravidla…')), close));
  try {
    const r = await fetch('../api/rules.php?game=' + encodeURIComponent(sess.pin), { cache: 'no-store' });
    const d = await r.json();
    if (!r.ok) throw new Error(d.message || tr('Chyba {status}', { status: r.status }));
    put(bg, h('div', { class: 'modal' }, h('div', { class: 'body' }, h('h2', {}, tr('📋 Pravidla hry')),
      ruleGroups(d.defs, d.values, (def, val) => h('span', { class: 'rv' }, ruleText(def, val)))), close));
  } catch (e) {
    put(bg, h('div', { class: 'modal' }, h('div', { class: 'body' }, tr('Pravidla se nepodařilo načíst: {error}', { error: e.message })), close));
  }
}

/* ---------- start ---------- */
(async () => {
  cfg = await loadConfig('../');
  const urlPin = new URLSearchParams(location.search).get('pin') || '';
  const saved = store.load();
  if (saved && saved.pin && saved.token && (!urlPin || urlPin === saved.pin)) {
    sess = saved;
    connect();
  } else {
    showJoin(urlPin);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && transport) transport.poke(); });
})();
