'use strict';

const $app = document.getElementById('app');
const S = { csrf: '', tabs: [], defs: {}, values: {}, categories: [] };
// funkce, ne konstanta: tr() se smí volat až po zjištění jazyka
const questionTypes = () => ({ choice: tr('Výběr z možností'), truefalse: tr('Pravda / nepravda'), poll: tr('Anketa (bez správné odpovědi)') });
const SHAPES = ['▲', '◆', '●', '■', '★', '⬣'];
let dirty = false;

/* ---------- pomocné funkce ---------- */
function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (['value', 'checked', 'disabled', 'selected'].includes(k)) e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    e.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return e;
}

function put(el, ...kids) { // replaceChildren by z null udělalo text „null“
  el.replaceChildren(...kids.flat(Infinity).filter(k => k !== null && k !== undefined && k !== false));
  return el;
}

let toastTimer;
function toast(msg, err) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), err ? 6000 : 2500);
}

async function api(path, opts = {}) {
  const o = { method: opts.method || 'GET', credentials: 'same-origin', headers: {} };
  if (S.csrf) o.headers['X-CSRF-Token'] = S.csrf;
  if (opts.form) { o.body = opts.form; o.method = 'POST'; }
  else if (opts.body !== undefined) {
    o.method = 'POST';
    o.headers['Content-Type'] = 'application/json';
    o.body = JSON.stringify(opts.body);
  }
  const r = await fetch('../api/' + path, o);
  let d = null;
  try { d = await r.json(); } catch (e) { /* prázdná odpověď */ }
  if (r.status === 401 && path !== 'admin_login.php') { showLogin(); throw new Error(tr('Přihlaste se.')); }
  if (!r.ok) throw new Error((d && d.message) || tr('Chyba {status}', { status: r.status }));
  return d;
}

async function act(fn) { // spustí akci a zobrazí chybu jako toast
  try { return await fn(); } catch (e) { toast(e.message, true); }
}

const fmt = (d, v) => (v === 0 && d.zero_label ? d.zero_label : v + (d.unit || ''));

/* ---------- zabalovací přehled nastavení: kategorie (záložka) → podkategorie (skupina) ---------- */
function groupDefs(ds) {
  const groups = [];
  let cur = null;
  for (const d of ds) {
    const name = d.group || '';
    if (!cur || cur.name !== name) { cur = { name, rows: [] }; groups.push(cur); }
    cur.rows.push(d);
  }
  return groups;
}

/** Tlačítka „Rozbalit vše / Sbalit vše“ pro všechny <details> uvnitř prvku root. */
function expandBar(root) {
  const setAll = open => root.querySelectorAll('details').forEach(x => { x.open = open; });
  return h('div', { class: 'row accbar' },
    h('button', { class: 'small', onclick: () => setAll(true) }, tr('Rozbalit vše')),
    h('button', { class: 'small', onclick: () => setAll(false) }, tr('Sbalit vše')));
}

/** Podkategorie (skupiny) jedné záložky jako zabalovací oddíly; bez skupin vrátí řádky přímo. */
function groupedRows(ds, rowFn, openFirst) {
  const groups = groupDefs(ds);
  return groups.map((g, i) => g.name
    ? h('details', { class: 'acc sub', open: openFirst && i === 0 },
        h('summary', {}, g.name, h('span', { class: 'count' }, g.rows.length)), g.rows.map(rowFn))
    : g.rows.map(rowFn)).flat();
}

/** Celý přehled: kategorie (Hra, Hlasatel…) → podkategorie. rowFn(def) vytvoří řádek jednoho nastavení. */
function settingsAccordion(defs, rowFn) {
  const root = h('div', { class: 'accroot' });
  const cats = S.tabs.map(t => ({ t, ds: defs.filter(d => d.tab === t.key) })).filter(c => c.ds.length);
  root.append(expandBar(root), ...cats.map((c, ci) => h('details', { class: 'acc', open: ci === 0 },
    h('summary', {}, c.t.title, h('span', { class: 'count' }, c.ds.length)), groupedRows(c.ds, rowFn, ci === 0))));
  return root;
}

/* ---------- zmenšení obrázku před nahráním (v prohlížeči, server nic navíc nepotřebuje) ---------- */
const IMG_SIDE_LOGO = 1000;       // nejdelší strana loga v pixelech
const IMG_SIDE_QUESTION = 1600;   // nejdelší strana obrázku k otázce
const IMG_KEEP_BYTES = 250 * 1024; // menší soubor v povoleném rozměru se nahraje beze změny

/**
 * Vrátí zmenšenou kopii obrázku, nebo původní soubor, když zmenšení není potřeba, nepomohlo by, nebo nejde.
 * JPG zůstane JPG; PNG a WebP se ukládají jako WebP (zachová průhlednost), starší Safari vrátí PNG.
 */
async function shrinkImage(file, maxSide) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file;   // ostatní posoudí server
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    if (scale === 1 && file.size <= IMG_KEEP_BYTES) return file;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * scale));
    c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const type = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/webp';
    const blob = await new Promise(res => c.toBlob(res, type, 0.85));
    if (!blob || blob.size >= file.size) return file;
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[blob.type];
    return new File([blob], 'obrazek.' + ext, { type: blob.type });
  } catch (e) {
    return file;   // obrázek nejde v prohlížeči přečíst → pošle se původní a rozhodne server
  } finally {
    URL.revokeObjectURL(url);
  }
}

const kB = bytes => Math.max(1, Math.round(bytes / 1024)) + ' kB';

/* ---------- ovládací prvky podle definice nastavení ---------- */
function control(d, value, onchange) {
  switch (d.type) {
    case 'int':
    case 'float': {
      const out = h('output', {}, fmt(d, value));
      const inp = h('input', {
        type: 'range', min: d.min, max: d.max, step: d.step || 1, value: value,
        oninput: () => {
          const v = d.type === 'int' ? parseInt(inp.value, 10) : parseFloat(inp.value);
          out.textContent = fmt(d, v);
          onchange(v);
        },
      });
      return h('div', { class: 'slider' }, inp, out);
    }
    case 'bool':
      return h('label', { class: 'switch' },
        h('input', { type: 'checkbox', checked: !!value, onchange: e => onchange(e.target.checked) }), h('span'));
    case 'select': {
      const s = h('select', { onchange: () => onchange(s.value) },
        Object.entries(d.options).map(([k, l]) => h('option', { value: k, selected: k === value }, l)));
      return s;
    }
    case 'color':
      return h('input', { type: 'color', value: value, oninput: e => onchange(e.target.value) });
    case 'textarea':
      return h('textarea', { rows: 12, value: value, oninput: e => onchange(e.target.value) });
    case 'image': {
      const box = h('div', { class: 'row' });
      const draw = v => {
        put(box,
          v ? h('img', { class: 'thumb', src: '../api/media.php?f=' + v, alt: '' }) : null,
          h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', onchange: async e => {
            const f = e.target.files[0];
            if (!f) return;
            await act(async () => {
              const small = await shrinkImage(f, d.key === 'logo' ? IMG_SIDE_LOGO : IMG_SIDE_QUESTION);
              const fd = new FormData(); fd.append('file', small);
              const r = await api('admin_upload.php', { form: fd });
              onchange(r.file); draw(r.file);
              if (small !== f) toast(tr('Obrázek zmenšen: {before} → {after}.', { before: kB(f.size), after: kB(small.size) }));
            });
          } }),
          v ? h('button', { class: 'small', onclick: () => { onchange(''); draw(''); } }, tr('Odebrat')) : null);
      };
      draw(value);
      return box;
    }
    default:
      return h('input', { type: 'text', id: d.key ? 'set_' + d.key : null, value: value, maxlength: d.max || 200, oninput: e => onchange(e.target.value) });
  }
}

/* ---------- přihlášení ---------- */
function showLogin() {
  const pw = h('input', { type: 'password', autocomplete: 'current-password', autofocus: true });
  const go = async () => act(async () => {
    const r = await api('admin_login.php', { body: { password: pw.value } });
    S.csrf = r.csrf;
    await start();
  });
  pw.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  $app.replaceChildren(h('div', { class: 'card login' },
    h('h1', {}, tr('Správa kvízu')),
    h('label', { class: 'f' }, tr('Heslo')), pw,
    h('p', {}, h('button', { class: 'primary', onclick: go }, tr('Přihlásit')))));
  pw.focus();
}

/* ---------- rozvržení a směrování ---------- */
function layout(active, content) {
  const nav = (href, label, key) => h('a', { href, class: active === key ? 'active' : '' }, label);
  $app.replaceChildren(
    h('header', { class: 'top' },
      h('span', { class: 'brand' }, S.values.app_name || tr('Kvíz')),
      nav('#/quizzes', tr('Kvízy'), 'quizzes'),
      nav('#/generate', tr('✨ Generovat'), 'generate'),
      nav('#/games', tr('Hry'), 'games'),
      nav('#/settings', tr('Nastavení'), 'settings'),
      h('span', { class: 'spacer' }),
      h('a', { href: '#', onclick: async e => { e.preventDefault(); await act(async () => { await api('admin_logout.php', { body: {} }); S.csrf = ''; showLogin(); }); } }, tr('Odhlásit'))),
    h('main', {}, content));
  document.documentElement.style.setProperty('--primary', S.values.color_primary || '#4f46e5');
  document.documentElement.style.setProperty('--accent', S.values.color_accent || '#f59e0b');
}

function route() {
  if (!S.csrf) return;
  if (dirty && !confirm(tr('Máte neuložené změny. Opravdu odejít?'))) { return; }
  dirty = false;
  const hash = location.hash || '#/quizzes';
  const m = hash.match(/^#\/quiz\/(\d+|new)$/);
  const st = hash.match(/^#\/start\/(\d+)$/);
  act(async () => {
    if (m) await viewEditor(m[1] === 'new' ? 0 : parseInt(m[1], 10));
    else if (st) await viewStart(parseInt(st[1], 10));
    else if (hash === '#/games') await viewGames();
    else if (hash === '#/generate') await viewGenerate();
    else if (hash === '#/settings') await viewSettings('general');
    else await viewQuizzes();
  });
}

async function loadSettings() {
  const r = await api('admin_settings.php');
  S.tabs = r.tabs; S.values = r.values; S.categories = r.categories; S.subs = r.subs || {};
  S.defs = Object.fromEntries(r.defs.map(d => [d.key, d]));
}

/* ---------- seznam kvízů ---------- */
async function viewQuizzes() {
  const { quizzes } = await api('admin_quizzes.php');
  const fileIn = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none', onchange: async e => {
    const f = e.target.files[0];
    if (!f) return;
    await act(async () => {
      let data;
      try { data = JSON.parse(await f.text()); } catch (x) { throw new Error(tr('Soubor není platný JSON.')); }
      const r = await api('admin_quizzes.php', { body: { action: 'import', data } });
      toast(tr('Kvíz naimportován.'));
      location.hash = '#/quiz/' + r.id;
    });
  } });
  const rows = quizzes.map(q => h('tr', {},
    h('td', {}, h('a', { href: '#/quiz/' + q.id }, h('strong', {}, q.title)),
      h('div', { class: 'muted' }, [q.category, q.description].filter(Boolean).join(' – '))),
    h('td', {}, tr('{n} otáz.', { n: q.questions_count })),
    h('td', {}, h('div', { class: 'actions' },
      h('a', { class: 'btn small primary', href: '#/start/' + q.id }, tr('▶ Spustit hru')),
      h('a', { class: 'btn small', href: '#/quiz/' + q.id }, tr('Upravit')),
      h('button', { class: 'small', onclick: () => act(async () => { await api('admin_quizzes.php', { body: { action: 'duplicate', id: q.id } }); toast(tr('Zduplikováno.')); route(); }) }, tr('Duplikovat')),
      h('a', { class: 'btn small', href: '../api/admin_export.php?id=' + q.id }, 'Export'),
      h('button', { class: 'small danger', onclick: () => confirm(tr('Smazat kvíz „{title}“?', { title: q.title })) && act(async () => { await api('admin_quizzes.php', { body: { action: 'delete', id: q.id } }); toast(tr('Smazáno.')); route(); }) }, tr('Smazat'))))));
  layout('quizzes', [
    h('div', { class: 'row between' }, h('h1', {}, tr('Kvízy')),
      h('div', { class: 'row' },
        h('button', { onclick: () => fileIn.click() }, 'Import JSON'), fileIn,
        h('a', { class: 'btn primary', href: '#/quiz/new' }, tr('+ Nový kvíz')))),
    h('div', { class: 'card' }, quizzes.length
      ? h('table', {}, h('tbody', {}, rows))
      : h('p', { class: 'muted' }, tr('Zatím tu nic není. Vytvořte první kvíz tlačítkem „Nový kvíz“.')))]);
}

/* ---------- editor kvízu ---------- */
function newQuestion(type) {
  const q = { type, text: '', image: null, time_limit: null, points: null, explanation: '', options: [] };
  setType(q, type);
  return q;
}
function setType(q, type) {
  // anglické „True / False“ se zahazuje jen při odchodu z typu pravda/nepravda (u výběru z možností to může být záměr)
  const leavesEnTf = q.type === 'truefalse' && q.options.length === 2 && q.options[0].text === 'True' && q.options[1].text === 'False';
  q.type = type;
  if (type === 'truefalse') {
    q.options = [{ text: tr('Pravda'), correct: true }, { text: tr('Nepravda'), correct: false }];
  } else {
    if (!q.options.length || q.options.length < 2 || (q.options[0].text === 'Pravda' && q.options.length === 2) || leavesEnTf) {
      q.options = [0, 1, 2, 3].map(() => ({ text: '', correct: false }));
      if (type === 'choice') q.options[0].correct = true;
    }
    if (type === 'poll') q.options.forEach(o => (o.correct = false));
    if (type === 'choice' && !q.options.some(o => o.correct)) q.options[0].correct = true;
  }
}

/** Náhodně zamíchá pořadí odpovědí otázky (Fisher–Yates). Pravda/nepravda se nemíchá. */
function shuffleOptions(q) {
  if (q.type === 'truefalse') return;
  for (let i = q.options.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [q.options[i], q.options[j]] = [q.options[j], q.options[i]];
  }
}
let DRAFT = null;      // návrh otázek z Gemini předaný editoru: {title, category_id, questions}
let lastGen = null;    // poslední parametry generování (pro přegenerování jedné otázky)

async function viewEditor(id) {
  const draft = DRAFT; DRAFT = null;
  const Q = id ? await api('admin_quiz.php?id=' + id)
    : { id: null, title: '', description: '', category_id: null, settings: {}, questions: draft ? [] : [newQuestion('choice')] };
  if (Array.isArray(Q.settings)) Q.settings = {};
  if (draft) {
    if (!id) { Q.title = draft.title; Q.category_id = draft.category_id; }
    Q.questions.push(...draft.questions);
    dirty = true;   // návrh není uložen, dokud ho admin neuloží
  }
  const touch = () => { dirty = true; };
  const eff = () => ({ ...S.values, ...Q.settings });

  // --- nastavení kvízu (přepisy globálních výchozích hodnot)
  const quizDefs = Object.values(S.defs).filter(d => d.quiz);
  const setBox = h('div');
  const settingRow = d => {
    const slot = h('div', { class: 'grow' });
    const drawSlot = () => {
      const isOver = d.key in Q.settings;
      slot.replaceChildren(isOver
        ? control(d, Q.settings[d.key], v => { Q.settings[d.key] = v; touch(); })
        : h('span', { class: 'muted' }, tr('výchozí: {value}', { value: d.type === 'bool' ? (S.values[d.key] ? tr('ano') : tr('ne'))
          : d.type === 'select' ? d.options[S.values[d.key]] : fmt(d, S.values[d.key]) })));
    };
    drawSlot();
    return h('div', { class: 'setting' },
      h('div', {}, h('strong', {}, d.label), h('div', { class: 'muted' }, d.help)),
      h('div', { class: 'row' },
        h('label', { class: 'row muted' }, h('input', { type: 'checkbox', checked: d.key in Q.settings, onchange: e => {
          if (e.target.checked) Q.settings[d.key] = S.values[d.key]; else delete Q.settings[d.key];
          touch(); drawSlot();
        } }), tr('přepsat')), slot));
  };
  const drawSettings = () => setBox.replaceChildren(settingsAccordion(quizDefs, settingRow));
  drawSettings();

  // --- otázky
  const qBox = h('div');
  const drawQs = () => qBox.replaceChildren(...Q.questions.map((q, i) => qCard(q, i)),
    h('div', { class: 'row' },
      h('button', { onclick: () => { Q.questions.push(newQuestion('choice')); touch(); drawQs(); } }, tr('+ Otázka')),
      h('button', { onclick: () => { Q.questions.push(newQuestion('truefalse')); touch(); drawQs(); } }, tr('+ Pravda/nepravda')),
      h('button', { onclick: () => { Q.questions.push(newQuestion('poll')); touch(); drawQs(); } }, tr('+ Anketa'))));

  function optionalNumber(defKey, q, field) {
    const d = S.defs[defKey];
    const slot = h('span');
    const cb = h('input', { type: 'checkbox', checked: q[field] === null });
    const draw = () => slot.replaceChildren(q[field] === null
      ? h('span', { class: 'muted' }, tr('výchozí: {value}', { value: fmt(d, eff()[defKey]) }))
      : control(d, q[field], v => { q[field] = v; touch(); }));
    cb.addEventListener('change', () => { q[field] = cb.checked ? null : eff()[defKey]; touch(); draw(); });
    draw();
    return h('div', { class: 'row' }, h('label', { class: 'row muted' }, cb, tr('výchozí kvízu')), slot);
  }

  function qCard(q, i) {
    const move = d => () => { const j = i + d; if (j < 0 || j >= Q.questions.length) return; [Q.questions[i], Q.questions[j]] = [Q.questions[j], Q.questions[i]]; touch(); drawQs(); };
    const optsBox = h('div');
    const drawOpts = () => put(optsBox,
      ...q.options.map((o, k) => h('div', { class: 'opt' },
        h('span', { class: 'tile c' + k }, SHAPES[k]),
        q.type === 'truefalse'
          ? h('strong', { class: 'grow' }, o.text)
          : h('input', { type: 'text', class: 'grow', placeholder: tr('Odpověď {n}', { n: k + 1 }), maxlength: 200, value: o.text, oninput: e => { o.text = e.target.value; touch(); } }),
        q.type === 'poll' ? null : h('label', { class: 'ok' },
          h('input', { type: q.type === 'truefalse' ? 'radio' : 'checkbox', name: 'ok' + i, checked: o.correct, onchange: e => {
            if (q.type === 'truefalse') q.options.forEach((x, n) => (x.correct = n === k)); else o.correct = e.target.checked;
            touch();
          } }), tr('správná')),
        q.type === 'truefalse' || q.options.length <= 2 ? null
          : h('button', { class: 'small danger', title: tr('Odebrat odpověď'), onclick: () => { q.options.splice(k, 1); touch(); drawOpts(); } }, '✕'))),
      q.type === 'truefalse' || q.options.length >= 6 ? null
        : h('button', { class: 'small', onclick: () => { q.options.push({ text: '', correct: false }); touch(); drawOpts(); } }, tr('+ Přidat odpověď')));
    drawOpts();

    return h('div', { class: 'card qcard' },
      h('div', { class: 'qhead' }, h('h3', {}, tr('Otázka {n}', { n: i + 1 }), q.source === 'gemini' ? h('span', { class: 'muted' }, ' · Gemini') : null),
        q.source === 'gemini' && lastGen ? h('button', { class: 'small', title: tr('Nahradit novou otázkou od Gemini'), onclick: () => act(async () => {
          const avoid = Q.questions.map(x => x.text).filter(Boolean);
          const r = await api('admin_gemini.php', { body: { ...lastGen, action: 'regenerate', type: q.type, avoid_texts: avoid } });
          const n = r.question;
          n.time_limit = q.time_limit; n.points = q.type === 'poll' ? null : q.points;
          Q.questions[i] = n; dirty = true; drawQs(); toast(tr('Otázka přegenerována.'));
        }) }, tr('↻ Přegenerovat')) : null,
        q.type === 'truefalse' ? null : h('button', { class: 'small', title: tr('Zamíchat pořadí odpovědí'), onclick: () => { shuffleOptions(q); touch(); drawQs(); } }, '🔀'),
        h('button', { class: 'small', title: tr('Nahoru'), onclick: move(-1), disabled: i === 0 }, '↑'),
        h('button', { class: 'small', title: tr('Dolů'), onclick: move(1), disabled: i === Q.questions.length - 1 }, '↓'),
        h('button', { class: 'small', title: tr('Duplikovat'), onclick: () => { Q.questions.splice(i + 1, 0, JSON.parse(JSON.stringify(q))); touch(); drawQs(); } }, '⧉'),
        h('button', { class: 'small danger', title: tr('Smazat'), onclick: () => { if (confirm(tr('Smazat otázku {n}?', { n: i + 1 }))) { Q.questions.splice(i, 1); touch(); drawQs(); } } }, '✕')),
      h('select', { onchange: e => { setType(q, e.target.value); touch(); drawQs(); } },
        Object.entries(questionTypes()).map(([k, l]) => h('option', { value: k, selected: k === q.type }, l))),
      h('label', { class: 'f' }, tr('Text otázky')),
      h('textarea', { maxlength: 500, value: q.text, oninput: e => { q.text = e.target.value; touch(); } }),
      h('label', { class: 'f' }, tr('Obrázek (volitelný)')),
      control({ type: 'image' }, q.image || '', v => { q.image = v || null; touch(); }),
      h('label', { class: 'f' }, tr('Odpovědi')), optsBox,
      h('label', { class: 'f' }, tr('Časový limit')), optionalNumber('default_time_limit', q, 'time_limit'),
      q.type === 'poll' ? null : [h('label', { class: 'f' }, tr('Body')), optionalNumber('default_points', q, 'points')],
      h('label', { class: 'f' }, tr('Vysvětlení po odhalení odpovědi (volitelné)')),
      h('input', { type: 'text', maxlength: 500, value: q.explanation || '', oninput: e => { q.explanation = e.target.value; touch(); } }));
  }
  drawQs();

  const title = h('input', { type: 'text', maxlength: 120, value: Q.title, oninput: e => { Q.title = e.target.value; touch(); } });
  const desc = h('input', { type: 'text', maxlength: 500, value: Q.description, oninput: e => { Q.description = e.target.value; touch(); } });
  const cat = h('select', { onchange: e => { Q.category_id = e.target.value ? parseInt(e.target.value, 10) : null; touch(); } },
    h('option', { value: '' }, tr('— bez kategorie —')),
    S.categories.map(c => h('option', { value: c.id, selected: c.id === Q.category_id }, c.name)));

  const save = () => act(async () => {
    const r = await api('admin_quiz.php', { body: Q });
    dirty = false;
    toast(tr('Uloženo.'));
    if (!Q.id) { location.hash = '#/quiz/' + r.id; } else { Q.id = r.id; }
  });

  layout('quizzes', [
    h('div', { class: 'row between' }, h('h1', {}, Q.id ? tr('Úprava kvízu') : tr('Nový kvíz')),
      h('a', { href: '#/quizzes' }, tr('← zpět na seznam'))),
    h('div', { class: 'card' },
      h('label', { class: 'f' }, tr('Název kvízu')), title,
      h('label', { class: 'f' }, tr('Popis (volitelný)')), desc,
      h('label', { class: 'f' }, tr('Kategorie')), cat),
    h('details', { class: 'card' }, h('summary', {}, tr('Nastavení tohoto kvízu (přepisuje globální výchozí hodnoty)')),
      h('p', { class: 'muted' }, tr('Zaškrtněte „přepsat“ u hodnoty, která se má pro tento kvízu lišit od globálního nastavení. Při spuštění hry jde ještě upravit.')),
      setBox),
    qBox,
    h('div', { class: 'savebar' }, h('button', { class: 'primary', onclick: save }, tr('Uložit kvíz')),
      h('button', { title: tr('Náhodně zamíchá pořadí odpovědí ve všech otázkách (pravda/nepravda zůstává)'), onclick: () => { Q.questions.forEach(shuffleOptions); touch(); drawQs(); toast(tr('Pořadí odpovědí zamícháno. Nezapomeňte kvíz uložit.')); } }, tr('🔀 Zamíchat odpovědi ve všech otázkách')),
      h('span', { class: 'muted' }, tr('Změny se projeví až po uložení.'))),
  ]);
}

/* ---------- generování otázek (Gemini) ---------- */
async function viewGenerate() {
  const [{ quizzes }, keySt] = await Promise.all([api('admin_quizzes.php'), api('admin_secrets.php')]);
  const v = S.values;
  const f = { category_id: '', subcategory: '', count: 10, answers: 4, difficulty: 3, time_limit: 20, points: 1000,
    audience: 'dospeli', language: tr('čeština'), types: ['choice'], avoid_existing: true,
    model: v.gemini_model, temperature: v.gemini_temperature, prompt: v.gemini_prompt };
  let target = 'new';
  const sl = (key, label, min, max, step, unit) => h('div', { class: 'setting' }, h('strong', {}, label),
    control({ type: 'int', min, max, step, unit }, f[key], x => { f[key] = x; }));

  // Podkategorie: nabídka podle vybrané kategorie + možnost „Vlastní…“ (volný text)
  const CUSTOM = '__custom__';
  const subWrap = h('div');
  const subInput = h('input', { type: 'text', maxlength: 200, placeholder: tr('Vlastní upřesnění, např. české filmy 90. let, fotbal – MS'),
    oninput: e => { f.subcategory = e.target.value; } });
  const drawSub = () => {
    const c = S.categories.find(x => x.id === f.category_id);
    const list = (c && S.subs && S.subs[c.name]) || [];
    f.subcategory = '';
    subInput.value = '';
    if (!list.length) {   // obecné téma nebo vlastní kategorie: jen volný text
      subInput.style.display = '';
      put(subWrap, subInput);
      return;
    }
    const sel = h('select', { onchange: () => {
      if (sel.value === CUSTOM) { subInput.style.display = ''; f.subcategory = subInput.value; subInput.focus(); }
      else { subInput.style.display = 'none'; f.subcategory = sel.value; }
    } },
      h('option', { value: '' }, tr('— bez upřesnění —')),
      list.map(x => h('option', { value: x }, x)),
      h('option', { value: CUSTOM }, tr('✏️ Vlastní…')));
    subInput.style.display = 'none';
    put(subWrap, sel, subInput);
  };
  const cat = h('select', { onchange: e => { f.category_id = e.target.value ? parseInt(e.target.value, 10) : ''; drawSub(); } },
    h('option', { value: '' }, tr('— obecné / různé —')), S.categories.map(c => h('option', { value: c.id }, c.name)));
  drawSub();
  const aud = h('select', { onchange: e => { f.audience = e.target.value; } },
    [['dospeli', tr('Dospělí')], ['deti', tr('Děti')], ['odbornici', tr('Odborníci')]].map(([k, l]) => h('option', { value: k }, l)));
  const lang = h('input', { type: 'text', maxlength: 30, value: f.language, oninput: e => { f.language = e.target.value; } });
  const typeBox = h('div', { class: 'row' }, [['choice', tr('ABCD (výběr z možností)')], ['truefalse', tr('Pravda / nepravda')], ['poll', tr('Anketa (bez správné odpovědi)')]]
    .map(([k, l]) => h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: f.types.includes(k), onchange: e => {
      f.types = e.target.checked ? [...new Set([...f.types, k])] : f.types.filter(x => x !== k);
    } }), l)));
  const avoid = h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: true, onchange: e => { f.avoid_existing = e.target.checked; } }),
    tr('Nevracet otázky, které už v databázi jsou (platí pro vybranou kategorii)'));
  const tgt = h('select', { onchange: e => { target = e.target.value; } }, h('option', { value: 'new' }, tr('Nový kvíz')),
    quizzes.map(q => h('option', { value: q.id }, tr('Přidat do: {title}', { title: q.title }))));
  const promptBox = h('textarea', { rows: 14, value: f.prompt, oninput: e => { f.prompt = e.target.value; } });
  const model = h('input', { type: 'text', maxlength: 80, value: f.model, oninput: e => { f.model = e.target.value; } });
  const status = h('div', { class: 'muted' });
  const go = h('button', { class: 'primary' }, tr('✨ Vygenerovat návrh'));

  go.addEventListener('click', () => act(async () => {
    go.disabled = true; status.textContent = tr('Generuji, může to trvat i minutu…');
    try {
      const r = await api('admin_gemini.php', { body: { ...f, action: 'generate' } });
      lastGen = { ...f };
      const cname = S.categories.find(c => c.id === f.category_id);
      DRAFT = { title: 'Gemini: ' + [cname ? cname.name : tr('Různé'), f.subcategory].filter(Boolean).join(' – ').slice(0, 100),
        category_id: f.category_id === '' ? null : f.category_id, questions: r.questions };
      if (r.warnings.length) toast(r.warnings.join(' '));
      dirty = false;
      location.hash = target === 'new' ? '#/quiz/new' : '#/quiz/' + target;   // hashchange spustí route()
    } finally { go.disabled = false; status.textContent = ''; }
  }));

  layout('generate', [
    h('h1', {}, tr('✨ Generování otázek (Gemini)')),
    !keySt.gemini_api_key.set ? h('div', { class: 'note' }, tr('Není nastaven API klíč. Zadejte ho v '), h('a', { href: '#/settings' }, tr('Nastavení → Gemini')), '.') : null,
    h('div', { class: 'card' },
      h('label', { class: 'f' }, tr('Kategorie / oblast')), cat,
      h('label', { class: 'f' }, tr('Podkategorie / upřesnění')), subWrap,
      h('label', { class: 'f' }, tr('Cílová skupina')), aud,
      h('label', { class: 'f' }, tr('Jazyk')), lang,
      h('label', { class: 'f' }, tr('Typy otázek')), typeBox, avoid,
      sl('count', tr('Počet otázek'), 1, 50, 1, ''), sl('answers', tr('Počet odpovědí'), 2, 6, 1, ''),
      sl('difficulty', tr('Obtížnost (1 snadné – 5 těžké)'), 1, 5, 1, ''),
      sl('time_limit', tr('Časový limit otázky'), 5, 120, 5, ' s'), sl('points', tr('Body za otázku'), 0, 5000, 50, tr(' b.'))),
    h('details', { class: 'card' }, h('summary', {}, tr('Prompt pro Gemini (lze upravit před odesláním)')),
      h('p', { class: 'muted' }, tr('Zástupné proměnné ({kategorie}, {upresneni}, {pocet}, {obtiznost}, {jazyk}, {pocet_odpovedi}, {cilova_skupina}, {typy_otazek}, {existujici_otazky}) se doplní z formuláře. Výchozí šablonu měníte v Nastavení → Gemini.')),
      promptBox,
      h('div', { class: 'row', style: 'margin-top:.5rem' },
        h('button', { onclick: () => { promptBox.value = f.prompt = S.values.gemini_prompt; } }, tr('Vrátit šablonu z Nastavení')),
        h('button', { onclick: () => act(async () => {
          const r = await api('admin_gemini.php', { body: { ...f, action: 'preview' } });
          alert(r.prompt);
        }) }, tr('Zobrazit hotový prompt')))),
    h('details', { class: 'card' }, h('summary', {}, tr('Pokročilé: model a kreativita')),
      h('label', { class: 'f' }, tr('Model Gemini')), model,
      h('div', { class: 'setting' }, h('strong', {}, tr('Teplota (kreativita)')),
        control(S.defs.gemini_temperature, f.temperature, x => { f.temperature = x; }))),
    h('div', { class: 'card' }, h('label', { class: 'f' }, tr('Kam návrh uložit')), tgt,
      h('p', { class: 'muted' }, tr('Otázky se nejdřív zobrazí v editoru jako návrh. Můžete je upravit, smazat, přegenerovat a teprve pak uložit.'))),
    h('div', { class: 'savebar' }, go, status)]);
}

/* ---------- spuštění hry a přehled her ---------- */
const hostUrl = g => '../host/?game=' + g.pin + '&key=' + g.host_token;

async function viewStart(id) {
  const Q = await api('admin_quiz.php?id=' + id);
  if (!Q.questions.length) { toast(tr('Kvíz nemá žádné otázky.'), true); location.hash = '#/quizzes'; return; }
  const base = { ...S.values, ...(Array.isArray(Q.settings) ? {} : Q.settings) };
  const over = {};
  let mode = 'screen';
  const rows = settingsAccordion(Object.values(S.defs).filter(d => d.quiz), d => h('div', { class: 'setting' },
    h('div', {}, h('strong', {}, d.label), h('div', { class: 'muted' }, d.help)),
    control(d, base[d.key], v => { over[d.key] = v; })));
  const modeSel = h('select', { onchange: e => { mode = e.target.value; } },
    h('option', { value: 'screen' }, tr('Velká obrazovka (projektor / TV)')),
    h('option', { value: 'voice' }, tr('Bez obrazovky – hlasový režim (ovládání z mobilu, vše se předčítá)')));
  layout('quizzes', [
    h('div', { class: 'row between' }, h('h1', {}, tr('Spustit hru: {title}', { title: Q.title })), h('a', { href: '#/quizzes' }, tr('← zpět'))),
    h('div', { class: 'card' }, h('label', { class: 'f' }, tr('Režim zobrazení')), modeSel),
    h('details', { class: 'card', open: true }, h('summary', {}, tr('Nastavení této hry (volitelné)')),
      h('p', { class: 'muted' }, tr('Předvyplněno z globálního nastavení a nastavení kvízu. Změny platí jen pro tuto hru.')), rows),
    h('div', { class: 'savebar' }, h('button', { class: 'primary', onclick: () => act(async () => {
      const g = await api('admin_games.php', { body: { action: 'create', quiz_id: id, mode, settings: over } });
      location.href = hostUrl(g);
    }) }, tr('▶ Vytvořit hru a otevřít obrazovku moderátora')))]);
}

async function viewGames() {
  const { games } = await api('admin_games.php');
  const when = t => new Date(t * 1000).toLocaleString(I18N.lang === 'en' ? 'en-GB' : 'cs-CZ');
  const PH = { lobby: tr('čeká na hráče'), question: tr('běží otázka'), reveal: tr('běží'), leaderboard: tr('běží'), finished: tr('skončila') };
  layout('games', [
    h('h1', {}, tr('Hry')),
    h('div', { class: 'card' }, games.length ? h('table', {}, h('tbody', {}, games.map(g => h('tr', {},
      h('td', {}, h('strong', {}, 'PIN ' + g.pin), h('div', { class: 'muted' }, g.title + ' · ' + when(g.created_at))),
      h('td', {}, PH[g.phase] || g.phase, h('div', { class: 'muted' }, tr('{n} hráčů', { n: g.players_count }))),
      h('td', {}, h('div', { class: 'actions' },
        h('a', { class: 'btn small', href: hostUrl(g) }, tr('Otevřít')),
        h('a', { class: 'btn small', href: '../api/host_export.php?pin=' + g.pin + '&key=' + g.host_token }, 'CSV'),
        h('button', { class: 'small danger', onclick: () => confirm(tr('Smazat hru PIN {pin} včetně výsledků?', { pin: g.pin })) && act(async () => {
          await api('admin_games.php', { body: { action: 'delete', id: g.id } }); toast(tr('Smazáno.')); route();
        }) }, tr('Smazat'))))))))
      : h('p', { class: 'muted' }, tr('Zatím žádné hry. Spusťte ji v seznamu kvízů tlačítkem „Spustit hru“.'))),
  ]);
}

/* ---------- nastavení ---------- */
const edits = {};
async function viewSettings(tab) {
  await loadSettings();
  const t = S.tabs.find(x => x.key === tab) || S.tabs[0];
  const tabDefs = Object.values(S.defs).filter(d => d.tab === t.key);
  const rowOf = d => {
    const cur = d.key in edits ? edits[d.key] : S.values[d.key];
    return h('div', { class: 'setting' },
      h('strong', {}, d.label),
      control(d, cur, v => { edits[d.key] = v; dirty = true; }),
      d.help ? h('div', { class: 'help muted' }, d.help) : null);
  };
  const hasGroups = tabDefs.some(d => d.group);
  const rowsBox = h('div', { class: 'accroot' });
  rowsBox.append(...groupedRows(tabDefs, rowOf, true));
  const rows = [hasGroups ? expandBar(rowsBox) : null, rowsBox];
  const extra = [];
  if (t.key === 'gemini') extra.push(await geminiKeyCard(), categoriesCard());
  if (t.key === 'tts') extra.push(voiceTestCard(), beepTestCard());
  if (t.key === 'maintenance') extra.push(maintenanceCard());

  layout('settings', [
    h('h1', {}, tr('Nastavení')),
    h('div', { class: 'tabs' }, S.tabs.map(x => h('button', { class: x.key === t.key ? 'active' : '', onclick: () => {
      dirty = false; viewSettings(x.key);
    } }, x.title))),
    h('div', { class: 'card' }, t.note ? h('div', { class: 'note' }, t.note) : null, rows),
    ...extra,
    h('div', { class: 'savebar' },
      h('button', { class: 'primary', onclick: () => act(async () => {
        const r = await api('admin_settings.php', { body: { values: edits } });
        for (const k of Object.keys(edits)) delete edits[k];
        dirty = false;
        if (reloadIfLanguageChanged(r)) return;
        toast(tr('Nastavení uloženo.')); await viewSettings(t.key);
      }) }, tr('Uložit nastavení')),
      h('button', { class: 'danger', onclick: () => confirm(tr('Obnovit výchozí hodnoty záložky „{tab}“?', { tab: t.title })) && act(async () => {
        const r = await api('admin_settings.php', { body: { reset: t.key } });
        Object.values(S.defs).filter(d => d.tab === t.key).forEach(d => delete edits[d.key]);
        dirty = false;
        if (reloadIfLanguageChanged(r)) return;
        toast(tr('Výchozí hodnoty obnoveny.')); await viewSettings(t.key);
      }) }, tr('Obnovit výchozí'))),
  ]);
}

/** Po uložení nebo obnovení nastavení: změnil-li se jazyk, načte stránku znovu (přeloží se texty ze serveru i z prohlížeče). */
function reloadIfLanguageChanged(r) {
  const lang = r && r.values && r.values.language;
  if (!lang || lang === I18N.lang) return false;
  location.reload();
  return true;
}

/** Ukázka pípání podle aktuálních (i neuložených) hodnot v nastavení. */
function beepTestCard() {
  const val = k => (k in edits ? edits[k] : S.values[k]);
  const btn = h('button', {}, tr('▶ Přehrát ukázku pípání'));
  const msg = h('span', { class: 'muted' }, '');
  btn.addEventListener('click', () => {
    if (btn.dataset.playing) { Beeper.stop(); btn.textContent = tr('▶ Přehrát ukázku pípání'); delete btn.dataset.playing; msg.textContent = ''; return; }
    const cfg = { seconds: val('beep_seconds'), style: val('beep_style'), final: !!val('beep_final'), volume: val('beep_volume') / 100 };
    if (!Beeper.supported()) { msg.textContent = tr('Tento prohlížeč zvuk nepodporuje.'); return; }
    btn.dataset.playing = '1'; btn.textContent = tr('■ Zastavit');
    msg.textContent = cfg.final ? tr('Hraje {n} pípnutí a závěrečný tón…', { n: cfg.seconds }) : tr('Hraje {n} pípnutí…', { n: cfg.seconds });
    Beeper.preview(cfg, () => { btn.textContent = tr('▶ Přehrát ukázku pípání'); delete btn.dataset.playing; msg.textContent = tr('Hotovo.'); });
  });
  return h('div', { class: 'card' }, h('h3', {}, tr('Vyzkoušet pípání')),
    h('p', { class: 'muted' }, tr('Přehraje sekvenci podle hodnot výše (i neuložených) tak, jak zazní před koncem času na zařízení moderátora. Hlasitost zařízení si nastavte sami.')),
    h('div', { class: 'row' }, btn, msg));
}
/** Výběr a vyzkoušení hlasu v tomto prohlížeči (hlasy závisí na zařízení; moderátorův telefon může mít jiné). */
function voiceTestCard() {
  const box = h('div', { class: 'card' });
  const en = I18N.lang === 'en';
  const isAppLang = v => (en ? /^en/i : /^cs/i).test(v.lang);   // hlas v jazyce aplikace (zvýrazní se ★)
  const draw = () => {
    const sup = 'speechSynthesis' in window;
    const voices = sup ? speechSynthesis.getVoices() : [];
    const sel = h('select', {}, h('option', { value: '' }, tr('— automaticky (první český hlas) —')),
      voices.slice().sort((a, b) => (isAppLang(b) - isAppLang(a)) || a.name.localeCompare(b.name))
        .map(v => h('option', { value: v.name }, v.name + ' (' + v.lang + ')' + (isAppLang(v) ? ' ★' : ''))));
    const cur = document.getElementById('set_tts_voice');
    if (cur) sel.value = cur.value;
    sel.addEventListener('change', () => {
      const inp = document.getElementById('set_tts_voice');
      if (inp) inp.value = sel.value;
      edits.tts_voice = sel.value; dirty = true;
    });
    put(box, h('h3', {}, tr('Vyzkoušet hlas')),
      sup ? null : h('p', { class: 'muted' }, tr('Tento prohlížeč předčítání nepodporuje.')),
      h('p', { class: 'muted' }, tr('Seznam ukazuje hlasy tohoto zařízení (★ = český). Hlas se vybírá podle názvu, takže na telefonu moderátora, který má jiné hlasy, se použije první český.')),
      sup ? sel : null,
      sup && !voices.some(isAppLang) ? h('p', { class: 'muted' }, tr('Tohle zařízení nemá český hlas. V hlasovém režimu pomůže záložní Gemini TTS (viz níže).')) : null,
      sup ? h('div', { class: 'row', style: 'margin-top:.6rem' }, h('button', { onclick: () => {
        speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(tr('Otázka číslo jedna. Jaké je hlavní město České republiky?'));
        // stejný výběr jako Speech.langVoice() na obrazovce moderátora: v angličtině se vybraný neanglický hlas nepoužije
        const own = voices.filter(isAppLang);
        const v = voices.find(x => x.name === sel.value && (!en || isAppLang(x)))
          || (en && (own.find(x => x.default) || own.find(x => /^en[-_]US/i.test(x.lang)) || own.find(x => /^en[-_]GB/i.test(x.lang))))
          || own[0];
        u.lang = !en ? 'cs-CZ' : v ? v.lang.replace('_', '-') : 'en-US';
        if (v) u.voice = v;
        u.rate = edits.tts_rate || S.values.tts_rate || 1;
        speechSynthesis.speak(u);
      } }, tr('▶ Přehrát ukázku'))) : null);
  };
  draw();
  if ('speechSynthesis' in window) speechSynthesis.addEventListener('voiceschanged', draw);
  return box;
}

async function geminiKeyCard() {
  const box = h('div', { class: 'card' });
  const draw = async () => {
    const st = (await api('admin_secrets.php')).gemini_api_key;
    const keyIn = h('input', { type: 'password', autocomplete: 'off', placeholder: st.set ? tr('Zadejte nový klíč pro nahrazení') : tr('Vložte Gemini API klíč'), maxlength: 200 });
    const msg = h('div', { class: 'muted' });
    const stText = !st.set ? tr('Klíč není nastaven.')
      : st.source === 'config' ? tr('Používá se klíč z config.php.')
      : tr('Klíč je uložen šifrovaně na serveru (končí na …{hint}).', { hint: st.hint });
    put(box, h('h3', {}, tr('Gemini API klíč')),
      h('p', { class: st.set ? '' : 'muted' }, (st.set ? '✔ ' : '✘ ') + stText),
      h('p', { class: 'muted' }, tr('Klíč se ukládá zašifrovaně mimo databázi a do prohlížeče se nikdy nevrací. Získáte ho na aistudio.google.com.')),
      keyIn,
      h('div', { class: 'row', style: 'margin-top:.6rem' },
        h('button', { class: 'primary', onclick: () => act(async () => {
          await api('admin_secrets.php', { body: { name: 'gemini_api_key', value: keyIn.value } });
          toast(tr('Klíč uložen.')); await draw();
        }) }, tr('Uložit klíč')),
        h('button', { onclick: () => act(async () => {
          msg.textContent = tr('Zkouším spojení…');
          try { const r = await api('admin_gemini.php', { body: { action: 'test' } }); msg.textContent = tr('✔ Funguje (model {model}).', { model: r.model }); }
          catch (e) { msg.textContent = '✘ ' + e.message; }
        }) }, tr('Otestovat klíč')),
        st.source === 'app' ? h('button', { class: 'danger', onclick: () => confirm(tr('Smazat uložený klíč?')) && act(async () => {
          await api('admin_secrets.php', { body: { name: 'gemini_api_key', action: 'delete' } }); toast(tr('Klíč smazán.')); await draw();
        }) }, tr('Smazat klíč')) : null),
      msg);
  };
  await draw();
  return box;
}

function categoriesCard() {
  const box = h('div', { class: 'card' });
  const draw = () => {
    const nameIn = h('input', { type: 'text', maxlength: 60, placeholder: tr('Nová kategorie') });
    const call = body => act(async () => { const r = await api('admin_categories.php', { body }); S.categories = r.categories; draw(); });
    box.replaceChildren(h('h3', {}, tr('Kategorie pro generování otázek')),
      h('p', { class: 'muted' }, tr('Seznam, ze kterého se vybírá oblast při generování přes Gemini a kategorie kvízu.')),
      ...S.categories.map(c => {
        const inp = h('input', { type: 'text', maxlength: 60, value: c.name });
        return h('div', { class: 'row', style: 'margin:.3rem 0' }, h('div', { class: 'grow' }, inp),
          h('button', { class: 'small', onclick: () => call({ action: 'rename', id: c.id, name: inp.value }) }, tr('Přejmenovat')),
          h('button', { class: 'small danger', onclick: () => confirm(tr('Smazat kategorii „{name}“?', { name: c.name })) && call({ action: 'delete', id: c.id }) }, tr('Smazat')));
      }),
      h('div', { class: 'row', style: 'margin-top:.6rem' }, h('div', { class: 'grow' }, nameIn),
        h('button', { onclick: () => call({ action: 'add', name: nameIn.value }) }, tr('Přidat'))),
      h('div', { class: 'row', style: 'margin-top:.8rem' },
        h('button', { onclick: () => act(async () => {
          const r = await api('admin_categories.php', { body: { action: 'seed' } });
          S.categories = r.categories; toast(tr('Doplněno kategorií: {n}', { n: r.added })); draw();
        }) }, tr('✨ Doplnit doporučené kategorie')),
        h('span', { class: 'muted' }, tr('Přidá chybějící kategorie z výchozí sady (existující nemění).'))));
  };
  draw();
  return box;
}

function maintenanceCard() {
  const days = h('input', { type: 'number', min: 1, max: 3650, value: 30, style: 'width:6rem' });
  return h('div', { class: 'card' }, h('h3', {}, tr('Údržba databáze')),
    h('div', { class: 'row' }, tr('Smazat hry starší než'), days, tr('dní'),
      h('button', { class: 'danger', onclick: () => confirm(tr('Smazat hry starší než {n} dní včetně výsledků?', { n: days.value })) && act(async () => {
        const r = await api('admin_maintenance.php', { body: { action: 'delete_old_games', days: parseInt(days.value, 10) } });
        toast(tr('Smazáno her: {n}', { n: r.deleted }));
      }) }, tr('Smazat staré hry'))),
    h('p', {}, h('a', { class: 'btn', href: '../api/admin_maintenance.php?backup=1' }, tr('Stáhnout zálohu databáze'))),
    h('h3', {}, tr('Obnova ze zálohy')),
    h('p', { class: 'muted' }, tr('Nahradí celou databázi (kvízy, hry, nastavení) nahraným souborem .sqlite. Dosavadní databáze se předtím uloží do složky data/ jako kviz-pred-obnovou-….sqlite. Gemini API klíč se neobnovuje, ten je uložený zvlášť.')),
    h('div', { class: 'row' }, h('input', { type: 'file', id: 'restore_file', accept: '.sqlite,.db,application/octet-stream' }),
      h('button', { class: 'danger', onclick: () => {
        const f = document.getElementById('restore_file').files[0];
        if (!f) { toast(tr('Vyberte soubor se zálohou.'), true); return; }
        if (!confirm(tr('Opravdu nahradit celou databázi souborem „{file}“? Rozehrané hry se přeruší.', { file: f.name }))) return;
        act(async () => {
          const fd = new FormData(); fd.append('backup', f);
          const r = await api('admin_maintenance.php', { form: fd });
          toast(tr('Obnoveno. Původní databáze uložena jako {file}.', { file: r.safety_copy }));
          setTimeout(() => location.reload(), 1500);
        });
      } }, tr('Obnovit ze zálohy'))));
}

/* ---------- start ---------- */
async function start() {
  await loadSettings();
  route();
}

window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

(async () => {
  await initI18n('../');   // jazyk musí být známý před prvním vykreslením (i přihlášení)
  document.title = tr('Správa kvízu');
  try {
    const r = await fetch('../api/admin_session.php', { credentials: 'same-origin' }).then(x => x.json());
    if (r.authenticated) { S.csrf = r.csrf; await start(); } else showLogin();
  } catch (e) {
    $app.replaceChildren(h('div', { class: 'card login' }, tr('Server neodpovídá. Zkontrolujte PHP-FPM a config.php.')));
  }
})();
