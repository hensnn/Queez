'use strict';
/*
 * Překlady rozhraní. Zdrojovým jazykem je čeština: tr('Český text') vrátí v angličtině překlad ze slovníku
 * (lang-en-*.js), jinak původní český text. Proměnné se píší jako {jmeno}: tr('Hráčů: {n}', { n: 5 }).
 * Jazyk aplikace určuje nastavení „language“; stránky ho dostanou z api/config_public.php.
 */
const I18N = {
  lang: 'cs',
  dict: {},
  add(d) { Object.assign(this.dict, d); },
  set(lang) {
    this.lang = lang === 'en' ? 'en' : 'cs';
    document.documentElement.lang = this.lang;
  },
};

function tr(cs, vars) {
  let s = cs;
  if (I18N.lang !== 'cs' && Object.prototype.hasOwnProperty.call(I18N.dict, cs)) s = I18N.dict[cs];
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));
  return s;
}

/** Zjistí jazyk aplikace ze serveru (použije se před prvním vykreslením). prefix = cesta ke kořeni webu. */
async function initI18n(prefix) {
  try {
    const c = await fetch(prefix + 'api/config_public.php', { cache: 'no-store' }).then(r => r.json());
    I18N.set(c.lang);
    return c;
  } catch (e) { return null; }
}
