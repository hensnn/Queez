'use strict';
/* Obrazovka moderátora / projektor. Adresa: /host/?game=PIN&key=KLÍČ */

const $app = document.getElementById('app');
const params = new URLSearchParams(location.search);
const PIN = params.get('game') || '';
const KEY = params.get('key') || '';
let cfg = { app_name: 'Kvíz', base_url: '' };
let transport = null;
let last = null;
let stopTimer = null;
let connOk = true;
let busy = false;

function joinUrl() {
  const base = cfg.base_url || new URL('..', location.href).href.replace(/\/$/, '');
  return base + '/play/?pin=' + PIN;
}

async function control(action, extra) {
  if (busy) return;
  busy = true;
  const r = await postJson('../api/host_control.php', { pin: PIN, key: KEY, action, ...(extra || {}) });
  busy = false;
  if (!r.ok) alert(r.message);
  if (transport) transport.poke();
}

/* ---------- hlasatel ---------- */
let spokenKey = null;        // fáze + číslo otázky, pro které už se četlo
let firstState = true;
let lastQuestionState = null; // poslední stav fáze „question“ (pro „čas vypršel“)
let prevPaused = null;
const cuesSaid = new Map();   // číslo otázky → množina už vyslovených časových upozornění
const sleep = ms => new Promise(r => setTimeout(r, ms));

const NUM = { 1: 'jedna', 2: 'dvě', 3: 'tři', 4: 'čtyři', 5: 'pět', 6: 'šest', 7: 'sedm', 8: 'osm', 9: 'devět', 10: 'deset',
  11: 'jedenáct', 12: 'dvanáct', 13: 'třináct', 14: 'čtrnáct', 15: 'patnáct', 16: 'šestnáct', 17: 'sedmnáct', 18: 'osmnáct',
  19: 'devatenáct', 20: 'dvacet', 30: 'třicet', 40: 'čtyřicet', 45: 'čtyřicet pět', 50: 'padesát', 60: 'šedesát', 90: 'devadesát', 120: 'sto dvacet' };
const ORD = { 1: 'První', 2: 'Druhé', 3: 'Třetí', 4: 'Čtvrté', 5: 'Páté', 6: 'Šesté', 7: 'Sedmé', 8: 'Osmé', 9: 'Deváté', 10: 'Desáté' };
const NUM_EN = { 1: 'one', 2: 'two', 3: 'three', 4: 'four', 5: 'five', 6: 'six', 7: 'seven', 8: 'eight', 9: 'nine', 10: 'ten',
  11: 'eleven', 12: 'twelve', 13: 'thirteen', 14: 'fourteen', 15: 'fifteen', 16: 'sixteen', 17: 'seventeen', 18: 'eighteen',
  19: 'nineteen', 20: 'twenty', 30: 'thirty', 40: 'forty', 45: 'forty-five', 50: 'fifty', 60: 'sixty', 90: 'ninety', 120: 'one hundred and twenty' };
const ORD_EN = { 1: 'First', 2: 'Second', 3: 'Third', 4: 'Fourth', 5: 'Fifth', 6: 'Sixth', 7: 'Seventh', 8: 'Eighth', 9: 'Ninth', 10: 'Tenth' };

/** Řadová číslovka před slovem „místo“: „První“, „11.“ / „First“, „11th“. */
function rankWord(n) {
  if (I18N.lang === 'en') return ORD_EN[n] || ordinalEn(n);
  return ORD[n] || n + '.';
}

/** „dvacet sekund“, „tři sekundy“ (správné skloňování) / „twenty seconds“, „one second“ */
function secondsText(n) {
  if (I18N.lang === 'en') return (NUM_EN[n] || String(n)) + (n === 1 ? ' second' : ' seconds');
  return (NUM[n] || String(n)) + (n === 1 ? ' sekunda' : n >= 2 && n <= 4 ? ' sekundy' : ' sekund');
}
/** „Zbývá pět sekund.“ / „Zbývají tři sekundy.“ / „Five seconds left.“ */
function remainingPhrase(n) {
  if (I18N.lang === 'en') {
    const s = secondsText(n);
    return s.charAt(0).toUpperCase() + s.slice(1) + ' left.';
  }
  return (n >= 2 && n <= 4 ? 'Zbývají ' : 'Zbývá ') + secondsText(n) + '.';
}

/**
 * Časové upozornění pro otázku s běžícím odpočtem (nebo null). Každé zazní nejvýše jednou za otázku;
 * když se čas „přeskočí“ (např. po pauze), řekne se jen nejnovější.
 */
function timeCue(st, r) {
  const t = st.tts, q = st.question;
  const limit = q.time_limit * 1000;
  const warn = (st.game.warn_seconds || 5) * 1000;
  if (r === null || r <= 0 || limit <= 0) return null;
  let said = cuesSaid.get(q.index);
  if (!said) { said = new Set(); cuesSaid.set(q.index, said); }
  const cues = [
    { id: 'half', cond: t.warn_half && limit >= 20000 && r <= limit / 2 && r > warn + 1500, text: tr('Zbývá polovina času.') },
    { id: 'warn', cond: t.read_countdown && limit >= warn + 2000 && r <= warn, text: remainingPhrase(Math.round(warn / 1000)) },
    ...[3, 2, 1].map(n => ({ id: 'f' + n, cond: t.warn_final && limit >= warn + 2000 && n * 1000 < warn && r <= n * 1000, text: ({ 3: tr('Tři.'), 2: tr('Dva.'), 1: tr('Jedna.') })[n] })),
  ];
  let text = null;
  for (const c of cues) {
    if (c.cond && !said.has(c.id)) { said.add(c.id); text = c.text; }
  }
  return text;
}

/** Věty, které hlasatel řekne v dané fázi (podle nastavení). ctx: {first, timeUp} */
function phrasesFor(st, ctx) {
  ctx = ctx || {};
  const t = st.tts, q = st.question, g = st.game;
  if (!t) return [];
  const W = words();   // skládání textů podle jazyka (tts.js)
  const lbl = o => (g.letters ? W.letters[o.pos] + ': ' : '');
  const out = [];
  if (st.phase === 'question') {
    if (ctx.first && t.say_start) out.push(tr('Hra začíná, hodně štěstí!'));
    out.push((t.say_number ? tr('Otázka číslo {n}. ', { n: q.index + 1 }) : '') + (t.say_type && q.type === 'poll' ? tr('Anketa. ') : '') + q.text);
    const multiNote = t.say_type && q.multi ? tr('Může být více správných odpovědí.') : '';
    if (t.read_options) {
      if (q.type === 'truefalse') out.push(tr('Pravda, nebo nepravda?'));
      else out.push((multiNote ? multiNote + ' ' : '') + tr('Možnosti: ') + q.options.map(o => lbl(o) + o.text).join('. ') + '.');
    } else if (multiNote) out.push(multiNote);
    if (t.say_points && q.type !== 'poll' && q.points > 0) out.push(tr('Za správnou odpověď je {points}.', { points: W.points(q.points) }));
    if (t.say_limit && q.time_limit > 0) out.push(tr('Na odpověď máte {time}.', { time: secondsText(q.time_limit) }));
  } else if (st.phase === 'reveal') {
    const r = st.reveal;
    if (ctx.timeUp && t.say_time_up) out.push(tr('Čas vypršel.'));
    if (t.read_results) {
      if (q.type === 'poll') out.push(tr('Hlasování skončilo.'));
      else {
        const cor = q.options.filter(o => r.correct.includes(o.pos));
        out.push((cor.length > 1 ? tr('Správné odpovědi: ') : tr('Správná odpověď: ')) + cor.map(o => lbl(o) + o.text).join('. ') + '.');
      }
    }
    if (t.say_stats && r.counts && q.type !== 'poll' && !q.multi) {   // jen když smí moderátor rozložení vidět
      const total = r.counts.reduce((a, b) => a + b, 0);
      const ok = r.correct.reduce((a, p) => a + (r.counts[p] || 0), 0);
      if (total > 0) out.push(tr('Správných odpovědí: {ok} z {total}.', { ok, total }));
    }
    if (t.say_explanation && r.explanation) out.push(r.explanation);
  } else if (st.phase === 'leaderboard' && t.read_leaderboard) {
    const top = (st.leaderboard || []).slice(0, t.lb_top || 3);
    out.push((g.is_last ? tr('Konečné pořadí. ') : tr('Průběžné pořadí. ')) + top.map(r =>
      tr('{rank} místo: {name}', { rank: rankWord(r.rank), name: r.name }) + (t.say_scores ? ', ' + W.points(r.score) : '') + '.').join(' '));
  } else if (st.phase === 'finished' && t.say_winner) {
    const lb = st.leaderboard || [];
    const win = lb.filter(r => r.rank === 1);
    if (win.length) {
      const names = W.join(win.map(r => r.name));
      const each = I18N.lang === 'en' && win.length > 1 ? ' each' : '';
      out.push((win.length > 1 ? tr('Konec hry. Vítězi jsou {names}', { names }) : tr('Konec hry. Vítězem je {names}', { names })) + (t.say_scores ? ', ' + W.points(win[0].score) + each : '') + '.');
      const sec = lb.filter(r => r.rank === 2), thr = lb.filter(r => r.rank === 3);
      if (sec.length) out.push(tr('Druhé místo: {names}.', { names: W.join(sec.map(r => r.name)) }));
      if (thr.length) out.push(tr('Třetí místo: {names}.', { names: W.join(thr.map(r => r.name)) }));
    }
  }
  return out;
}

async function speakPhase(st, startCountdown, ctx) {
  const phrases = phrasesFor(st, ctx);
  const key = spokenKey;
  const t0 = Date.now();
  const res = await Promise.all(phrases.map(p => Speech.say(p)));
  if (res.some(r => r.cancelled) || key !== spokenKey) return;
  if (!startCountdown) return;
  // Hlasový režim: odpočet začne až po dočtení (+ nastavená prodleva); bez hlasu podle odhadu doby čtení.
  const spoken = phrases.length > 0 && res.every(r => r.spoken);
  if (!spoken) {
    const est = Math.max(2500, phrases.join(' ').length * 65);
    if (Date.now() - t0 < est) await sleep(est - (Date.now() - t0));
  }
  const cur = last;
  if (key === spokenKey && cur && cur.phase === 'question' && cur.question.reading && cur.question.index === st.question.index) {
    control('tts_done');
  }
}

function handleSpeech(st) {
  const key = st.phase + ':' + (st.question ? st.question.index : '-');
  if (key === spokenKey) return;
  spokenKey = key;
  const wasFirst = firstState;
  firstState = false;
  Speech.cancel();
  const reading = st.phase === 'question' && st.question.reading;
  if (wasFirst && !reading) return;   // po obnovení stránky už rozehranou fázi znovu nečteme
  const ctx = { first: st.phase === 'question' && st.question.index === 0 };
  if (st.phase === 'reveal') {
    const lq = lastQuestionState;   // otázka skončila vypršením limitu, ne dřívějším uzavřením
    ctx.timeUp = !!(lq && lq.question && lq.question.index === st.question.index && lq.question.ends_at
      && Clock.now() >= lq.question.ends_at - 1500);
    if (ctx.timeUp && st.beep && st.beep.enabled && st.beep.final && beepOn() && !beepSeen(lq.question).has('end')) {
      beepSeen(lq.question).add('end');
      Beeper.playFinal(st.beep);
    }
  }
  speakPhase(st, reading, ctx);
}

/** Hlášení pauzy a pokračování. */
function handlePause(st) {
  if (prevPaused !== null && st.paused !== prevPaused && st.tts && st.tts.say_pause) {
    Speech.say(st.paused ? tr('Hra je pozastavena.') : tr('Pokračujeme.'));
  }
  prevPaused = st.paused;
}

/* ---------- pípání (zvukový signál před koncem času) ---------- */
const beepSaid = new Map();   // číslo otázky → množina už zahraných pípnutí
function beepOn() {
  try { return localStorage.getItem('kviz_beep') !== 'off'; } catch (e) { return true; }
}
function beepSet(on) {
  try { localStorage.setItem('kviz_beep', on ? 'on' : 'off'); } catch (e) { /* nic */ }
}
function beepSeen(q) {
  let s = beepSaid.get(q.index);
  if (!s) { s = new Set(); beepSaid.set(q.index, s); }
  return s;
}
/** Zahraje pípnutí podle zbývajícího času r (ms). Každé jen jednou za otázku; po skoku času (pauza) jen nejnovější. */
function beepTick(st, r) {
  const b = st.beep, q = st.question;
  if (!b || !b.enabled || !beepOn() || r === null) return;
  const limit = q.time_limit * 1000;
  if (limit <= 0) return;
  const said = beepSeen(q);
  const n = Math.min(b.seconds, Math.floor(limit / 1000));
  let play = null;
  for (let k = n; k >= 1; k--) {
    if (r > 0 && r <= k * 1000 && !said.has('b' + k)) { said.add('b' + k); play = n - k; }
  }
  if (play !== null) Beeper.beep(b, play, n);
  if (b.final && r <= 0 && !said.has('end')) { said.add('end'); Beeper.playFinal(b); }
}
function repeatSpeech() {
  if (!last) return;
  Speech.blocked = false;
  Speech.cancel();
  speakPhase(last, false);
}
function ttsButtons(st) {
  if (!st.tts) return [];
  const out = [];
  if (Speech.on || st.mode === 'voice') out.push(btn(tr('🔁 Zopakovat'), repeatSpeech, 'sec'));
  out.push(btn(Speech.on ? tr('🔊 Hlas zapnut') : tr('🔇 Hlas vypnut'), () => { Speech.setOn(!Speech.on); if (last) render(last); }, 'sec'));
  if (st.beep && st.beep.enabled) out.push(btn(beepOn() ? tr('🔔 Pípání zapnuto') : tr('🔕 Pípání vypnuto'), () => { beepSet(!beepOn()); Beeper.unlock(); if (last) render(last); }, 'sec'));
  if (st.phase === 'question' && st.question.reading) out.push(btn(tr('Přeskočit čtení ▶'), () => control('tts_done'), 'sec'));
  return out;
}

function shell(st, content, controls) {
  if (stopTimer) { stopTimer(); stopTimer = null; }
  const g = st.game;
  document.body.classList.toggle('voice', st.mode === 'voice');
  put($app,
    !connOk ? h('div', { class: 'banner conn' }, tr('Spojení se serverem ztraceno, zkouším znovu…')) : null,
    st.paused ? h('div', { class: 'banner' }, tr('⏸ Hra je pozastavená')) : null,
    Speech.on && Speech.blocked
      ? h('div', { class: 'banner' }, tr('Prohlížeč zablokoval hlas. '), h('button', { class: 'pill', style: 'border:0;color:#fff;cursor:pointer', onclick: () => { render(last); repeatSpeech(); } }, tr('🔊 Povolit hlas')))
      : null,
    Speech.lastError
      ? h('div', { class: 'banner conn' }, tr('Gemini TTS nefunguje: {error}', { error: Speech.lastError }))
      : null,
    st.beep && st.beep.enabled && beepOn() && !(Beeper.ctx && Beeper.ctx.state === 'running')
      ? h('div', { class: 'banner' }, tr('Prohlížeč zatím nepovolil zvuk pípání. '), h('button', { class: 'pill', style: 'border:0;color:#fff;cursor:pointer', onclick: () => { Beeper.unlock(); if (last) render(last); } }, tr('🔔 Povolit zvuk')))
      : null,
    Speech.on && st.tts && Speech.supported() && !Speech.langVoice() && !st.tts.gemini
      ? h('div', { class: 'banner' }, tr('Toto zařízení nemá český hlas, čtení bude znít špatně. Nainstalujte český hlas v systému, nebo zapněte záložní Gemini TTS v nastavení.'))
      : null,
    h('div', { class: 'h-wrap' },
      h('div', { class: 'h-top' },
        h('div', { class: 'title' }, cfg.logo ? h('img', { class: 'logo-sm', src: '../' + cfg.logo, alt: '' }) : null, cfg.logo ? (g.title || '') : (cfg.app_name || tr('Kvíz')) + (g.title ? ' – ' + g.title : '')),
        h('div', { class: 'row' },
          h('span', { class: 'pill' }, 'PIN ' + g.pin), ' ',
          h('span', { class: 'pill' }, '👥 ' + g.players_count),
          ' ', h('button', { class: 'pill', style: 'border:0;color:#fff', title: tr('Celá obrazovka'), onclick: () => {
            if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(() => {});
          } }, '⛶'))),
      h('div', { class: 'h-main' }, content)),
    h('div', { class: 'h-ctl' }, controls || [], st.phase !== 'finished' ? btn(tr('📋 Pravidla'), openRules, 'sec') : null, ttsButtons(st)));
}

const btn = (label, fn, cls, disabled) => h('button', { class: cls || '', disabled: !!disabled, onclick: fn }, label);

function csvButton(primary) {
  return btn(tr('⬇ Výsledky (CSV)'), () => {
    location.href = '../api/host_export.php?pin=' + encodeURIComponent(PIN) + '&key=' + encodeURIComponent(KEY);
  }, primary ? '' : 'sec');
}

function endButton() {
  return btn(tr('Ukončit hru'), () => { if (confirm(tr('Opravdu ukončit hru?'))) control('finish'); }, 'sec');
}
function pauseButton(st) {
  return btn(st.paused ? tr('▶ Pokračovat') : tr('⏸ Pauza'), () => control(st.paused ? 'resume' : 'pause'), 'sec');
}

/* ---------- fáze ---------- */
function viewLobby(st) {
  const url = joinUrl();
  let qrSvg = null;
  try {
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    qrSvg = qr.createSvgTag({ cellSize: 6, margin: 0, scalable: true });
  } catch (e) { qrSvg = null; }
  const qrBox = h('div', { class: 'qrbox' });
  if (qrSvg) qrBox.insertAdjacentHTML('beforeend', qrSvg);   // SVG vygenerované lokální knihovnou, bez vstupu od uživatele
  qrBox.append(h('div', { class: 'pin' }, PIN), h('div', { class: 'joinurl' }, url));

  const players = st.players || [];
  shell(st,
    h('div', { class: 'h-lobby' }, qrBox,
      h('div', {},
        h('div', { class: 'big', style: 'margin-bottom:.8rem' }, tr('📱 Naskenuj QR kód nebo zadej PIN')),
        players.length
          ? h('div', { class: 'chips' }, players.map(p => h('span', { class: 'chip' }, avatar(p.name, 'sm'), p.name,
              h('button', { title: tr('Vyhodit hráče'), onclick: () => confirm(tr('Vyhodit hráče „{name}“?', { name: p.name })) && control('kick', { player_id: p.id }) }, '✕'))))
          : h('div', { style: 'opacity:.95' }, tr('⏳ Zatím se nikdo nepřipojil…')))),
    [btn(tr('▶ Start hry'), () => control('start'), '', players.length < 1), endButton()]);
}

function tilesFor(q, r, counts) {
  const total = counts ? counts.reduce((a, b) => a + b, 0) : 0;
  const votes = r && r.votes ? r.votes : null;   // jen v netajné hře
  const lay = last && last.game ? (last.game.layout === 'grid' ? ' lay-grid' : last.game.layout === 'list' ? ' lay-list' : '') : '';
  return h('div', { class: 'h-tiles' + lay }, q.options.map(o => {
    const ok = r && q.type !== 'poll' && r.correct.includes(o.pos);
    const dim = r && q.type !== 'poll' && !ok;
    const c = counts ? counts[o.pos] : null;
    const who = votes ? votes.filter(v => v.choice.includes(o.pos)).map(v => v.name).join(', ') : '';
    return h('div', { class: 'tile c' + o.pos + (ok ? ' ok' : '') + (dim ? ' dim' : '') },
      h('span', { class: 'shape' }, SHAPES[o.pos]),
      last && last.game && last.game.letters ? h('span', { class: 'letter' }, words().letters[o.pos]) : null,
      h('span', { class: 'tx' }, o.text, who ? h('span', { class: 'who' }, who) : null),
      c !== null ? h('span', { class: 'cnt' }, c) : null,
      c !== null && total > 0 ? h('span', { class: 'bar', style: 'width:' + Math.round(100 * c / total) + '%' }) : null);
  }));
}

function viewQuestion(st) {
  const q = st.question, g = st.game;
  const timer = h('div', { class: 'bigtimer' }, '');
  const hasLimit = q.time_limit > 0;
  shell(st,
    h('div', {},
      h('div', { class: 'row', style: 'display:flex;justify-content:space-between;align-items:center' },
        h('span', { class: 'pill' }, '❓ ' + (q.index + 1) + ' / ' + q.total + (q.type === 'poll' ? tr(' · anketa') : ' · ⭐ ' + q.points)),
        (hasLimit || waitMs(q) > 0) ? timer : h('span', { class: 'pill' }, tr('∞ bez limitu')),
        h('span', { class: 'pill gold' }, '✍ ' + q.answered_count + ' / ' + g.players_count)),
      h('div', { class: 'h-q' }, q.text),
      q.image ? h('img', { class: 'qimg', style: 'max-height:32vh', src: '../api/media.php?f=' + encodeURIComponent(q.image), alt: '' }) : null,
      tilesFor(q, null, q.counts)),
    [pauseButton(st), btn(tr('Ukončit otázku ▶'), () => control('next')), endButton()]);
  stopTimer = every(200, () => {
    if (q.reading) { timer.textContent = '🔊'; return; }
    const w = st.paused ? 0 : waitMs(q);
    if (w > 0) {   // odpočet před hlasováním
      timer.textContent = Math.ceil(w / 1000);
      timer.className = 'bigtimer wait';
      setRing(timer, w, (g.pre_countdown || 1) * 1000);
      return;
    }
    const r = remainingMs(q, st.paused);
    if (r === null) { if (!hasLimit) { timer.textContent = '∞'; timer.className = 'bigtimer'; setRing(timer, null, 0); } return; }
    const s = Math.ceil(r / 1000);
    timer.textContent = st.paused ? '⏸' : s;
    timer.className = 'bigtimer' + (s <= (g.warn_seconds || 5) && !st.paused ? ' low' : '');
    setRing(timer, r, q.time_limit * 1000);
  });
}

function viewReveal(st) {
  const q = st.question, r = st.reveal;
  shell(st,
    h('div', {},
      h('div', { class: 'h-q' }, q.text),
      tilesFor(q, r, r.counts),
      r.explanation ? h('div', { class: 'expl', style: 'margin:1rem auto;max-width:50rem' }, r.explanation) : null,
      st.game.auto_advance ? h('p', { style: 'text-align:center;opacity:.8' }, tr('Automatický postup je zapnutý.')) : null),
    [pauseButton(st), btn(st.game.lb_next ? tr('Žebříček ▶') : (st.game.is_last ? tr('Konec hry ▶') : tr('Další otázka ▶')), () => control('next')), endButton()]);
}

function podium(lb) {
  const by = n => lb.find(r => r.rank === n);
  const col = (n, cls) => {
    const r = by(n);
    return r ? h('div', { class: 'col ' + cls },
      n === 1 ? h('div', { class: 'crown' }, '👑') : null, avatar(r.name, 'lg'),
      h('div', { class: 'nm' }, r.name), h('div', { class: 'sc' }, '⭐ ' + r.score), h('div', { class: 'blk' }, n)) : null;
  };
  return h('div', { class: 'podium' }, col(2, 'p2'), col(1, 'p1'), col(3, 'p3'));
}

function restList(lb, from) {
  const rows = lb.filter(r => r.rank > 3).slice(0, from);
  if (!rows.length) return null;
  return h('ul', { class: 'lb h-rest' }, rows.map(r => h('li', {},
    h('span', { class: 'rk' }, r.rank + '.'), avatar(r.name, 'sm'), h('span', { class: 'nm' }, r.name),
    r.gained ? h('span', { class: 'gn' }, '+' + r.gained) : null, h('span', {}, r.score))));
}

function viewBoard(st) {
  const isLast = st.game.is_last;
  shell(st,
    h('div', {}, h('div', { class: 'h-q' }, isLast ? tr('🏁 Konečné pořadí') : tr('📊 Průběžné pořadí')), podium(st.leaderboard), restList(st.leaderboard, 12)),
    [pauseButton(st), btn(isLast ? tr('Ukončit hru ▶') : tr('Další otázka ▶'), () => control('next')), csvButton(), isLast ? null : endButton()]);
}

function viewFinished(st) {
  const res = st.question_results || [];
  shell(st,
    h('div', {}, confetti(70), h('div', { class: 'h-q' }, tr('🏆 Konec hry!')), podium(st.leaderboard), restList(st.leaderboard, 40),
      res.length ? h('details', { class: 'summary' }, h('summary', {}, tr('Rozložení odpovědí po otázkách')),
        res.map(x => h('div', { class: 'qs' }, h('strong', {}, (x.index + 1) + '. ' + x.text),
          x.options.map((o, i) => h('div', { class: 'o' + (o.correct ? ' ok' : '') }, SHAPES[i] + ' ' + o.text + (o.correct ? ' ✔' : ''), o.count !== null ? ' — ' + o.count : ''))))) : null),
    [csvButton(true), btn(tr('Zpět do administrace'), () => { location.href = '../admin/'; }, 'sec')]);
}

let lastScreen = null;
function render(st) {
  const screen = st.phase + ':' + (st.question ? st.question.index : '-') + ':' + ((st.players || []).length);
  $app.classList.toggle('still', screen === lastScreen && st.phase !== 'lobby');
  lastScreen = screen;
  ({ lobby: viewLobby, question: viewQuestion, reveal: viewReveal, leaderboard: viewBoard, finished: viewFinished }[st.phase] || viewLobby)(st);
}

function onState(st) {
  last = st;
  connOk = true;
  if (st.tts) Speech.setConfig(st.tts);
  render(st);
  handlePause(st);
  handleSpeech(st);
  if (st.phase === 'question') lastQuestionState = st;
}

// Časová upozornění: hlasatel (polovina času, před koncem, odpočet 3-2-1) a pípání – jen při běžícím odpočtu
setInterval(() => {
  const st = last;
  if (!st || st.phase !== 'question' || st.paused || st.question.reading) return;
  const r = remainingMs(st.question, false);
  if (st.tts && Speech.on) {
    const cue = timeCue(st, r);
    if (cue) Speech.say(cue);
  }
  beepTick(st, r);
}, 250);
/* ---------- pravidla hry: prohlížení a úprava (v čekárně nebo po pozastavení) ---------- */
let rulesOpen = null;   // překryvné okno s pravidly (mimo #app, aby ho nesmazalo překreslení)

function closeRules() {
  if (rulesOpen) { rulesOpen.remove(); rulesOpen = null; }
}

function ruleControl(d, value, onchange) {
  if (d.type === 'bool') return h('input', { type: 'checkbox', checked: !!value, onchange: e => onchange(e.target.checked) });
  if (d.type === 'select') {
    return h('select', { onchange: e => onchange(e.target.value) },
      Object.entries(d.options).map(([k, label]) => h('option', { value: k, selected: k === value }, label)));
  }
  if (d.type === 'int' || d.type === 'float') {
    const out = h('output', {}, ruleText(d, value));
    const inp = h('input', { type: 'range', min: d.min, max: d.max, step: d.step || 1, value: value, oninput: () => {
      const v = d.type === 'int' ? parseInt(inp.value, 10) : parseFloat(inp.value);
      out.textContent = ruleText(d, v);
      onchange(v);
    } });
    return h('span', { class: 'rng' }, inp, out);
  }
  return h('span', {}, ruleText(d, value));
}

async function openRules() {
  closeRules();
  const bg = h('div', { class: 'modal-bg', onclick: e => { if (e.target === bg) closeRules(); } });
  rulesOpen = bg;
  document.body.append(bg);
  await drawRules(bg);
}

async function drawRules(bg) {
  put(bg, h('div', { class: 'modal' }, h('div', { class: 'body' }, tr('Načítám pravidla…'))));
  let data;
  try {
    const r = await fetch('../api/host_rules.php?pin=' + encodeURIComponent(PIN) + '&key=' + encodeURIComponent(KEY), { cache: 'no-store' });
    data = await r.json();
    if (!r.ok) throw new Error(data.message || tr('Chyba {status}', { status: r.status }));
  } catch (e) {
    put(bg, h('div', { class: 'modal' }, h('div', { class: 'body' }, tr('Pravidla se nepodařilo načíst: {error}', { error: e.message })),
      h('div', { class: 'foot' }, btn(tr('Zavřít'), closeRules, 'sec'))));
    return;
  }
  const edits = {};
  const rows = ruleGroups(data.defs, data.values, (d, val) => data.editable && !d.locked
    ? ruleControl(d, val, v => { edits[d.key] = v; })
    : h('span', { class: 'rv' }, ruleText(d, val) + (d.locked && data.editable ? tr(' (za hry nejde změnit)') : '')));
  put(bg, h('div', { class: 'modal' },
    h('div', { class: 'body' },
      h('h2', {}, tr('📋 Pravidla hry')),
      data.editable
        ? h('p', { class: 'note' }, data.phase === 'lobby' ? tr('Hra ještě nezačala – pravidla můžete upravit. Platí jen pro tuto hru.') : tr('Hra je pozastavená – pravidla můžete upravit, změny platí od teď. Časový limit a body se změní od další otázky (jen u otázek bez vlastní hodnoty). Platí jen pro tuto hru.'))
        : h('p', { class: 'note' }, tr('Pravidla jde měnit v čekárně před startem, nebo po stisknutí Pauza.')),
      rows),
    h('div', { class: 'foot' },
      data.editable ? btn(tr('Uložit pravidla'), async () => {
        if (!Object.keys(edits).length) { closeRules(); return; }
        const r = await postJson('../api/host_rules.php', { pin: PIN, key: KEY, values: edits });
        if (!r.ok) { alert(r.message); return; }
        closeRules();
        if (transport) transport.poke();
      }) : (data.phase !== 'finished' ? btn(tr('⏸ Pozastavit a upravit'), async () => { await control('pause'); await drawRules(bg); }) : null),
      btn(tr('Zavřít'), closeRules, 'sec'))));
}
/* ---------- start ---------- */
(async () => {
  if (!/^\d{4,8}$/.test(PIN) || !KEY) {
    await initI18n('../');   // jazyk je potřeba i pro tuto chybovou obrazovku
    document.title = pageTitle();
    $app.replaceChildren(h('div', { class: 'p-wrap' }, h('div', { class: 'card', style: 'margin:3rem auto;max-width:30rem' },
      h('h1', {}, tr('Chybí údaje o hře')), h('p', {}, tr('Otevřete tuto stránku z administrace tlačítkem u spuštěné hry.')))));
    return;
  }
  cfg = await loadConfig('../');
  Speech.geminiReq = text => fetch('../api/tts_gemini.php', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: PIN, key: KEY, text }),
  });
  Speech.onBlocked = () => { if (last) render(last); };
  Speech.onError = () => { if (last) render(last); };
  try { if (Speech.supported()) window.speechSynthesis.getVoices(); } catch (e) { /* načtení seznamu hlasů */ }
  transport = new PollTransport({
    url: '../api/state.php?game=' + encodeURIComponent(PIN) + '&role=host&token=' + encodeURIComponent(KEY),
    onState,
    onStatus: ok => { if (ok !== connOk) { connOk = ok; if (last) render(last); } },
    onFatal: (status, d) => {
      $app.replaceChildren(h('div', { class: 'p-wrap' }, h('div', { class: 'card', style: 'margin:3rem auto;max-width:30rem' },
        h('h1', {}, tr('Hru se nepodařilo otevřít')), h('p', {}, (d && d.message) || tr('Chyba {status}', { status })))));
    },
  });
  transport.start();
  document.addEventListener('keydown', e => {
    if (!last || rulesOpen || e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const p = last.phase;
      if (p === 'lobby') { if ((last.players || []).length) control('start'); }
      else if (p === 'question' && last.question.reading) control('tts_done');
      else if (p !== 'finished') control('next');
    }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && transport) transport.poke(); });
})();
