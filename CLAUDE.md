# CLAUDE.md – průvodce projektem pro vývoj

Kvízová webová aplikace ve stylu Kahoot (hospoda / přátelé / firemní školení). Zdrojový jazyk UI je **čeština**, volitelně angličtina (viz „Jazyky“).
Server–klient, **PHP 8.2+ (php-fpm) + SQLite**, vanilla JS, žádný framework, žádný build, žádné CDN.
Tento soubor je určen pro každého (člověka i Claude), kdo na projektu pokračuje. Uživatel je **laik**: odpovídej česky,
postupy na serveru piš po jednotlivých krocích a příkazy dávej do samostatných bloků.

- Původní zadání (zdroj požadavků): `docs/ZADANI.md`
- Instalace a provoz pro uživatele: `README.md`
- Počáteční návrh etapy 1 (historický, v detailech zastaralý): `docs/NAVRH-puvodni.md`

## Rychlý start pro vývoj (lokálně)

```bash
cp config.example.php config.php
php -r "echo password_hash('testovaci-heslo', PASSWORD_DEFAULT);"   # hash vložit do config.php (admin_password_hash)
php -S 127.0.0.1:8000 -t public
```

- Admin: `http://127.0.0.1:8000/admin/`, hráči `/play/`, moderátor `/host/?game=PIN&key=KLÍČ` (odkaz vzniká v adminu: Kvízy → ▶ Spustit hru).
- `config.php` ukládejte jako **UTF-8 bez BOM** (BOM rozbije JSON odpovědi).
- Na Windows potřebuje PHP v `php.ini` rozšíření `curl, fileinfo, mbstring, openssl, pdo_sqlite, sqlite3`.
- Vestavěný server `php -S` je **jednovláknový** – hodí se na vývoj, ne na posuzování výkonu.
- `base_url` v `config.php` určuje adresu v QR kódu (lokálně `http://127.0.0.1:8000`).

## Testy

```bash
php tests/run.php --url=http://127.0.0.1:8000 --password=testovaci-heslo      # integrační test celé hry (API)
php tools/loadtest.php --url=http://127.0.0.1:8000 --password=... --players=24  # zátěž: všichni hráči pollují naráz
```

- `tests/run.php` si vytvoří dočasný kvíz a hry a na konci je smaže. Spouštějte jen proti vývojové instalaci. Stav k poslednímu commitu: **121 kontrol, 0 chyb** (běží ~1,5 min, protože část testů čeká na časovače). Nový test patří do sekce podle tématu (`ok('popis', podmínka)`); pomocníci `newGame()`, `join_()`, `host()`, `hostState()`, `answer()`, `v()` jsou na začátku souboru.
- Zátěžový test s 24 hráči na vestavěném `php -S` slouží jen jako kontrola správnosti (v poslední kontrole p95 ≈ 130 ms, 0 chyb); výkon se posuzuje na PHP-FPM.
- Gemini jde testovat bez klíče: `php -S 127.0.0.1:8001 tests/fake_gemini.php` a do `config.php` přidejte `'gemini_base_url' => 'http://127.0.0.1:8001'`
  (v adminu uložte libovolný klíč; chování podle začátku klíče je popsané v záhlaví `tests/fake_gemini.php`, vrací i záměrně vadné otázky a audio pro TTS).
  Skutečné API zatím vyzkoušeno nebylo (viz „Neověřené“). Po testu `gemini_base_url` z `config.php` zase zakomentujte a smažte uložený testovací klíč (Nastavení → Gemini).
- Po změně JS/CSS ověřte v prohlížeči na mobilní šířce (360 px) i desktopu; měřit lze `document.documentElement.scrollWidth > innerWidth`.

## Architektura

### Struktura

```
public/              ← webroot (jediná složka dostupná z webu)
  index.php          → přesměruje na /play/
  play/ host/ admin/ ← HTML stránky (načítají skripty z assets/)
  api/*.php          ← JSON API (viz níže); každý soubor je tenký, logika je v src/
  assets/            ← common.js play.js host.js admin.js tts.js, game.css admin.css, vendor/qrcode.js, fonts/ (Nunito), icon.svg (favicon/logo)
src/                 ← třídy (autoload podle názvu souboru, bez namespace)
data/                ← SQLite, uploady, TTS cache, secrets/ (šifrovaný klíč) – zapisovatelné, MIMO web, není v Gitu
logs/                ← error.log, není v Gitu
config.php           ← tajné/startovací věci, není v Gitu (vzor config.example.php)
deploy/ tools/ tests/ docs/ (docs/img/ = logo aplikace (logo.png) a snímky obrazovek do README)
```

### Třídy v `src/`

| Soubor | Úloha |
|---|---|
| `bootstrap.php` | načte `config.php`, autoload, logování chyb do souboru, `cfg()`, `now_ms()` |
| `Http` | `json()`, `fail()`, `input()` (JSON tělo / $_POST), `run(callable)` (výjimky → JSON) |
| `Net` | `clientIp()` (X-Forwarded-For jen od důvěryhodné proxy z `trusted_proxies`), `isHttps()` |
| `Db` | PDO SQLite (WAL, `busy_timeout`, FK), migrace (`PRAGMA user_version`), `tx()` = `BEGIN IMMEDIATE`, `restore()` |
| `RateLimit` | pevné okno v tabulce `rate_limits` |
| `Auth` | admin session, CSRF (`X-CSRF-Token`), limit pokusů o přihlášení |
| `Settings` | **definice všech nastavení na jednom místě** (`DEFS`), uložení, validace, kvízové přepisy |
| `Defaults` | výchozí kategorie a nabídka podkategorií pro generování |
| `Media` | upload obrázků (jpg/png/webp, kontrola MIME); velké obrázky zmenšuje už prohlížeč před nahráním (`shrinkImage()` v `admin.js`: logo 1000 px, obrázek k otázce 1600 px nejdelší strana; server GD nepotřebuje). Dříve nahrané obrázky se nemění. |
| `Quiz` | CRUD kvízu, validace otázek (`cleanQuestion`), export/import JSON (`kviz-v1`) |
| `Game` | **jádro hry** (stavový automat, hráči, odpovědi, filtrace stavu podle role) |
| `Scoring` | výpočet bodů (jediné místo) |
| `Gemini` | generování otázek (response schema, validace) |
| `Tts` | serverové TTS přes Gemini s cache souborů |
| `Secrets` | šifrované úložiště tajných hodnot (AES-256-GCM) mimo DB |

### Stavový automat hry (`Game`)

Fáze (`games.phase`): `lobby → question → reveal → leaderboard → question … → finished`. Změna stavu zvedne `games.version`.
- Všechny změny běží v `Db::tx()` (**BEGIN IMMEDIATE**), takže souběžné požadavky se řadí za sebe.
- Žádný cron/démon: `state.php` volá `Game::tick()`, které provede čekající přechod (vypršel limit, automatický postup, pojistka čtení v hlasovém režimu).
- Čas počítá **server**: `question_started_at`, `question_ends_at` (ms). Klient jen zobrazuje odpočet; `Clock` v `common.js` dorovná posun hodin podle `server_time`.
- `closeQuestion()` spočítá body, naplní `option_counts`, při **tajném hlasování nuluje `responses.choice`** (zůstanou jen body + agregace).
- Průběžné pořadí řídí `leaderboard_mode` (`every|interval|end|never`, `Game::showLeaderboardAfter()`); po poslední otázce se pořadí jmenuje „Konečné“ (`game.is_last`).
- Předčasné uzavření otázky: nastavení `end_mode` (`all` = hned, jakmile odpoví všichni, výchozí; `limit` = až po limitu). `answer()` při `all` rovnou zavolá `closeQuestion()` (`Game::endsWhenAllAnswered()`; starší hry bez `end_mode` se řídí dřívějším chováním). Prodleva po dočtení otázky (`tts_read_delay`) byla sloučena s odpočtem před hlasováním a už neexistuje.
- Odpočet před hlasováním (`pre_countdown_enabled` + `pre_countdown_seconds`, ve hře s obrazovkou i v hlasovém režimu; `Game::preDelayMs()`): `openQuestion()` (u hlasového režimu až `startCountdown()` po dočtení otázky) nastaví `question_started_at` do budoucnosti (= okamžik otevření hlasování) a `question_ends_at = started_at + limit`. `answer()` do té doby odpověď odmítne, body se počítají od `started_at`. Klienti dostanou `question.opens_at` a `game.pre_countdown` a odpočet kreslí přes `waitMs(q)` (`common.js`). Pauza v odpočtu: `pause` si do `phase_changed_at` uloží okamžik pauzy a `resume` podle toho pozná, že `started_at` ležel v budoucnosti → odpočet před hlasováním začne znovu, limit zůstane celý.
- Hlasování předem (`early_vote`): tlačítka na telefonu jsou odemčená už při čtení / odpočtu, výběr se drží jen v klientu (`local.sel` v `play.js`) a při otevření hlasování se sám odešle (`local.autoSent`). Server žádnou odpověď před `started_at` nepřijme (a moderátor nic nevidí), takže se nic neprozradí.
- Pravidla hry za běhu: `Game::rules()` / `Game::updateRules()` + `api/host_rules.php` (klíč moderátora). Dají se měnit jen v čekárně (`lobby`) a po pauze (`rulesEditable`); nastavení „zapečená“ do pořadí při vytvoření hry (`LOCKED_RULES`: míchání otázek a odpovědí) jen zobrazují. Změna `default_time_limit` / `default_points` se přepíše do `game_questions` pro otázky, které ještě nezačaly (idx > aktuální; v čekárně všechny) a jen tam, kde otázka v kvízu nemá vlastní hodnotu (`questions.time_limit/points IS NULL`). Hráči mají totéž jen ke čtení: `api/rules.php?game=PIN` (`Game::rules($g, true)`, whitelist `PLAYER_RULES`), tlačítko 📋 Pravidla hry v `play.js`. Okno s pravidly (`openRules()` v `host.js`, tlačítko 📋 Pravidla) se vkládá do `document.body`, protože `shell()` při každém stavu maže `#app`. Skupiny řádků (`group`) jsou v `Settings::GAME_GROUPS`; v okně i v administraci se zobrazují jako zabalovací oddíly (`ruleGroups()` v `common.js`, `settingsAccordion()` / `groupedRows()` v `admin.js`: kategorie = záložka → podkategorie = skupina).
- Aktualizace otevřených stránek: `Assets::build()` (otisk mtime a velikostí JS/CSS/HTML) jde ve stavu jako `build`; `BuildWatch` v `common.js` stránku sám znovu načte, jakmile se otisk změní a zrovna neběží otázka. Caddy má posílat `Cache-Control: no-cache` (viz `Caddyfile.example`), jinak prohlížeč drží starý JS až 5 minut.
- Čas na vyhodnocení odpovědi: `reveal_seconds` (0 = použije se `auto_advance_delay`) platí v `due()` pro fázi `reveal` při zapnutém `auto_advance`; pořadí hráčů dál drží `auto_advance_delay`.
- Hlasový režim (`games.mode='voice'`): po otevření otázky je `reading=1`, odpočet začne po `host_control action=tts_done` (nebo po 45 s pojistce).
- Při vytvoření hry se **efektivní nastavení zmrazí** do `games.settings_json` (globální → kvíz → přepisy při spuštění; plus `_title`, `_total`) a otázky do `game_questions`. Pozdější změna nastavení běžící hru neovlivní.
- Pozice odpovědí (`pos`) jsou pozice **po případném zamíchání** v dané hře, ne v kvízu.

### `state.php` (jediný endpoint pro polling)

`GET /api/state.php?game=PIN&role=player|host&token=…&since=VERZE` → `{changed:false}` když se nic nezměnilo, jinak celý stav.
Obsah se **filtruje podle role a nastavení** (`Game::state()`): hráč nikdy nedostane správné odpovědi dopředu ani cizí hlasy;
texty otázky/odpovědí na telefonu řídí `phone_content` (`buttons|question|full`), v hlasovém režimu vždy plné.
Klient má vrstvu `PollTransport` (`common.js`) – kvůli případné výměně za SSE bez přepisu zbytku.

### API (`public/api/`)

- Hráč/veřejné: `join.php`, `state.php`, `answer.php`, `rules.php` (pravidla jen ke čtení), `config_public.php`, `media.php`
- Moderátor (klíč `host_token` v URL, ne session): `host_control.php` (`start|next|pause|resume|finish|kick|tts_done`), `host_rules.php` (pravidla hry: GET čtení, POST úprava), `host_export.php` (CSV), `tts_gemini.php`
- Admin (session + CSRF): `admin_login/logout/session`, `admin_quizzes` (seznam, smazání, duplikace, import), `admin_quiz` (čtení/uložení), `admin_export`,
  `admin_upload`, `admin_games`, `admin_settings`, `admin_categories`, `admin_secrets`, `admin_gemini`, `admin_maintenance` (záloha/obnova/mazání her)
- Chyby: `{"error":"kod","message":"česky"}`; validační chyby `InvalidArgumentException` → HTTP 422 s českou hláškou pro uživatele.

### Nastavení (`Settings`)

- Jediné místo definice: `Settings::defs()` (typ, rozsah, popisek, nápověda, výchozí). **Admin UI se z toho generuje automaticky** (posuvníky, přepínače, výběry).
- Hodnoty jsou v tabulce `settings` (JSON). Příznak `'quiz' => true` = lze přepsat v kvízu (`quizzes.settings_json`) i při spuštění hry.
- **Nové nastavení:** přidat do `defs()`, použít v kódu přes `$g['s']['klic']` (hra) nebo `Settings::get()`; UI nic dalšího nepotřebuje.

### Hlasatel (TTS)

- Mluví **prohlížeč moderátora** (`host.js`), server posílá jen nastavení v `state.tts` (hodnoty `tts_*` ze zmrazeného nastavení hry; skládá je `Game::state()`) a `game.letters` (písmena A–F u odpovědí podle `tts_option_letters`).
- **Co a kdy říct** určují `phrasesFor(st, ctx)` (věty pro fázi: otázka, odhalení, pořadí, konec) a `timeCue(st, r)` (časová upozornění: polovina času, před koncem, odpočet 3-2-1; každé jednou za otázku, při skoku času jen nejnovější). Obě jsou čisté funkce, dají se zkoušet v konzoli.
- Další spouštěče: začátek hry (`ctx.first`), „čas vypršel“ (`ctx.timeUp` – otázka skončila vypršením `ends_at`), pauza/pokračování (`handlePause`).
- Fronta vět a výběr hlasu je v `tts.js` (`Speech`); u zařízení bez českého hlasu záložní Gemini TTS (`api/tts_gemini.php`).
- Nastavení hlasatele (záložka *Hlasatel (TTS)*) se v adminu seskupuje podle klíče `group` v `Settings::defs()`. Obsahové volby mají `'quiz' => true` (jdou přepsat u kvízu i při spuštění hry); hlas, rychlost, výška a hlasitost jsou globální (závisí na zařízení).
### Pípání (zvukový signál před koncem času)

- `public/assets/beeper.js` (`Beeper`): tóny přes Web Audio API (bez souborů a bez řeči). Styly `lengthening` (100 → 600 ms), `rising` (600 → 1500 Hz), `steady`; jedno pípnutí za vteřinu od `beep_seconds` před koncem; volitelně závěrečný dlouhý tón (440 Hz, 1 s) po vypršení.
- Nastavení `beep_*` (záložka Hlasatel (TTS), skupina „Zvukový signál před koncem“) přichází hostovi ve `state.beep`; hráči ho nedostávají. Zvuk hraje jen **zařízení moderátora**.
- Logika času je v `host.js` (`beepTick(st, r)`): každé pípnutí jednou za otázku, po skoku času (pauza) jen nejnovější; závěrečný tón se spustí i při přepnutí na odhalení dřív, než tiká časovač. Moderátor pípání vypíná tlačítkem 🔔 (`localStorage kviz_beep`).
- Prohlížeč povolí zvuk až po klepnutí (`Beeper.unlock()` při každé interakci); jinak se zobrazí lišta „Povolit zvuk“.
- Ukázka v administraci (`beepTestCard`) přehraje sekvenci podle aktuálních, i neuložených hodnot.

### Generování otázek: pořadí odpovědí

`Gemini::normalize()` odpovědi u `choice` a `poll` **náhodně zamíchá** (Gemini rád dává správnou odpověď na stejné místo); `truefalse` zůstává vždy Pravda, Nepravda. V editoru kvízu je navíc tlačítko 🔀 u každé otázky a „Zamíchat odpovědi ve všech otázkách“ (`shuffleOptions` v `admin.js`) pro starší kvízy.
### Bodování (`Scoring::evaluate`)

`základ × (1 − R × čas/limit)` + `streak_bonus × min(série_před_otázkou, streak_max)`; více správných: `all_or_nothing` / `proportional`; anketa = 0 bodů a série se nepřeruší.
Vzorec je popsán uživateli v Nastavení → Hra (`Settings::tabs()`), při změně aktualizujte oba.

### Frontend

- `common.js`: `h()` (tvorba DOM, vše přes `textContent`), **`put(el, …)`** (nahrazení obsahu; `replaceChildren(null)` by vypsalo text „null“),
  `Clock`, `PollTransport`, `postJson`, `avatar()`, `confetti()`, `setRing()`.
- `play.js` (hráč), `host.js` (moderátor/projektor + hlasový režim), `tts.js` (Web Speech API + záloha Gemini TTS, fronta vět), `admin.js` (SPA s hash routingem).
- Vzhled: `game.css` (hráč+moderátor) a `admin.css`; design tokeny v `:root`, teplý přechod odvozený z `color_primary` v nastavení, písmo Nunito lokálně.
- Rozložení odpovědních tlačítek řídí nastavení `answer_layout` (`auto|grid|list`) → `state.game.layout` → třída `lay-grid` / `lay-list` na `.tiles` (hráč) a `.h-tiles` (moderátor); `auto` = bez třídy, o rozložení rozhodují media queries v `game.css` (odpovědi s textem se na úzkém displeji řadí pod sebe).
- Animace „vyskočení“ se spouští jen při změně obrazovky (třída `still` na `#app`), jinak by blikaly při každém pollu.
- **Pozor na pořadí:** odpočet hráče se zastavuje funkcí `stopTick()` v `render()` **před** vytvořením obrazovky (obrazovka si spouští vlastní interval).

## Jazyky (čeština / angličtina)

- Nastavení `language` (`cs` výchozí, `en`; záložka Obecné, globální, obnovením výchozích hodnot se nemění). Zdrojem je čeština: **každý nový text pro uživatele se píše jako `tr('Český text')`** (proměnné `{jmeno}`, klíč vždy doslovný řetězec) a doplní se anglický překlad do slovníku:
  `src/lang/en.php` (server, `I18n` + globální `tr()`), `public/assets/lang-en-game.js` (hráč, moderátor), `public/assets/lang-en-admin.js` (administrace); mechanismus v klientu je `public/assets/i18n.js`.
- Nevolejte `tr()` při načtení skriptu (jazyk ještě není znám) ani během migrace DB (`I18n::lang()` čte DB). Uživatelský obsah (kvízy, jména, vlastní kategorie) se nepřekládá.
- Definice nastavení v `Settings::defs()` zůstávají česky a překládají se až na výstupu (`forAdmin()`, `Game::rules()`); každý nový popisek / nápověda / volba potřebuje záznam v `en.php` – hlídá to integrační test (sekce „Anglický jazyk“). Výchozí kategorie se překládají jen při zobrazení.
- V angličtině: výchozí šablona promptu a jazyk generování jsou anglické, hlasatel (`phrasesFor`) má anglické věty a `tts.js` vybírá anglický hlas. Jazyk je součástí `Assets::build()`, takže se otevřené stránky po přepnutí samy obnoví.
- `php tests/i18n_check.php` zkontroluje, že všechny literální klíče `tr()` mají překlad (nepotřebuje server).

## Postup změny (osvědčený)

1. Úprava → `php -l` na změněných `.php`, `node --check` na změněných `.js`, `php tests/i18n_check.php` (nesmí chybět žádný překlad).
2. Lokální server `php -S 127.0.0.1:8000 -t public` + `php tests/run.php …` (musí projít vše), v prohlížeči zkontrolovat změněné obrazovky (hráč, moderátor, admin).
3. Nové nastavení: jen do `Settings::defs()` (+ případně `GAME_GROUPS`); nové chování do `Game`; nový test do `tests/run.php`; popis do tohoto souboru (a do README, jde-li o věc, kterou uživatel ovládá).
4. Sken citlivých údajů (viz Konvence), commit jako `hensnn`, push až po souhlasu uživatele, pak na serveru `git pull --ff-only`.
5. Po testech uklidit: smazat `data/`, `logs/`, `tests/last_request.json`, `tests/tts_calls.txt` v lokální kopii (jsou v `.gitignore`).

## Konvence

- PHP: `declare(strict_types=1)`, prepared statements všude, žádné závislosti (bez Composeru). Komentáře a hlášky česky.
- Výstup do DOM jen přes `textContent`/`h()`; CSRF na všech nečtecích admin požadavcích.
- Soubory **UTF-8 bez BOM, koncovky LF**. V Gitu není a nesmí být `config.php`, `data/`, `logs/`, databáze, klíče.
- Žádné CDN za běhu; knihovny jsou v `public/assets/vendor/` a písmo v `public/assets/fonts/` (licence: MIT, SIL OFL). Nové stahování souborů vždy odsouhlasit s uživatelem.
- **Do repozitáře nepatří osobní údaje** (domény, IP, e-maily, hesla, cesty z počítače). Před každým pushem je prohledat. Commity jako `hensnn <hensnn@users.noreply.github.com>`.
- Změna schématu DB = nová verze v `Db::migrate()` (`SCHEMA_VERSION`), migrace musí být zpětně kompatibilní (ALTER TABLE / INSERT OR IGNORE).

## Nasazení a provoz (jak to běží u uživatele)

- Debian LXC s Caddy (`:87`) + PHP-FPM 8.4, před tím Nginx Proxy Manager (HTTPS, veřejná doména). Konfigurace: `Caddyfile.example`, `deploy/php-fpm-kviz.conf`, `deploy/npm-advanced.conf`.
- PHP-FPM má **dva pooly**: `kviz` (hra, `request_terminate_timeout=20s`) a `kviz-slow` (Gemini/TTS/záloha, 130 s). Výchozí pool `www` se **nesmí vypínat** (jiné weby v témže PHP).
- Administrace je z internetu zablokovaná v NPM; admin se otevírá na LAN adrese nebo na druhé doméně chráněné NPM Access Listem.
- **Aktualizace na serveru** (složka `/var/www/kviz` je klon tohoto repozitáře; `config.php`, `data/`, `logs/` jsou ignorované):
  `git -C /var/www/kviz pull --ff-only && systemctl reload php8.4-fpm` (databáze se při potřebě migruje sama).
  Na serveru neupravovat soubory aplikace ručně (kromě `config.php`), nikdy `git clean`.
- Gemini API klíč se zadává v adminu (Nastavení → Gemini), ukládá se zašifrovaně do `data/secrets/`, do prohlížeče se nevrací.

## Rozhodnutí a odchylky od původního návrhu

- Moderátor se autorizuje **tajným klíčem v URL** (`host_token`), ne admin session; odkaz je v adminu v části Hry.
- Samostatný `rejoin.php` neexistuje – obnovu hráče řeší `state.php` (token v `localStorage`).
- Věty ke čtení skládá **prohlížeč moderátora** ze stavu (`host.js: phrasesFor`), server je neposílá.
- Odpověď se vyhodnotí a ukáže hned jen při vypnuté změně odpovědi (jinak by šlo hádat); předčasné uzavření otázky „všichni odpověděli“ jen při vypnuté změně odpovědi.
- Okno pro odpověď je přesné: po `question_ends_at` server odpověď odmítne (žádná tolerance).
- Název hráče: 1–20 znaků, bez `<>` a řídicích znaků; duplicity dostanou číslo.

## Neověřené / omezení

- **Gemini TTS** (název modelu `gemini-2.5-flash-preview-tts`, hlas `Kore`) a **generování otázek** byly testovány proti simulaci, ne proti živému API – názvy modelů v Nastavení mohou být potřeba upravit.
- **Předčítání v prohlížeči** závisí na hlasech zařízení (český hlas musí být nainstalovaný, na Windows nejlépe Edge s hlasy Vlasta/Antonín).
- Zátěž byla ověřena na produkčním PHP-FPM (24 hráčů naráz, p95 ≈ 30 ms), ale ne dlouhodobě ani nad ~50 hráčů.
- Obnova ze zálohy DB (`Db::restore`) nemigruje nic navíc kromě standardního `migrate()` při dalším otevření.

## Otevřené body (k ověření při příští hře)

- Hlasový režim s odpočtem před hlasováním a hlasování předem (`early_vote`) na více skutečných telefonech.
- Hlas a pípání na zařízení moderátora, chování Gemini TTS na živém API.

## Nápady do budoucna

- Aktualizovat ukázkový snímek `docs/img/admin-settings.jpg` (nastavení je teď v zabalovacích oddílech).
- Rozložení „Nastavení této hry“ při spuštění na záložky podle kategorií (dnes zabalovací oddíly pod sebou).
- Úprava nabídky podkategorií v adminu (dnes pevně v `Defaults::SUBCATEGORIES`).
- SSE místo pollingu (`PollTransport` je na to připravený).
- Týmový režim, časový bonus za sérii, export statistik po otázkách.
