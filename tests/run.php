<?php
/**
 * Integrační test celé hry přes HTTP API (bez prohlížeče).
 *
 *   php tests/run.php --url=http://127.0.0.1:8000 --password=HESLO_ADMINA [--db=/cesta/k/kviz.sqlite]
 *
 * Vytvoří dočasné kvízy a hry a na konci je smaže. Spouštějte jen proti VÝVOJOVÉ instalaci.
 * Volitelné --db umožní navíc zkontrolovat, že se u tajného hlasování nic neukládá.
 * Test trvá asi 15 s (jedna kontrola čeká na vypršení limitu otázky).
 */
if (PHP_SAPI !== 'cli') {
    exit("Spouští se z příkazové řádky.\n");
}
$o = getopt('', ['url:', 'password:', 'db::']);
$URL = rtrim($o['url'] ?? '', '/');
$PASS = $o['password'] ?? '';
$DB = $o['db'] ?? null;
if ($URL === '' || $PASS === '') {
    exit("Chybí --url a --password.\n");
}

/* ---------------------------------------------------------------- pomocné funkce */
$cookie = tempnam(sys_get_temp_dir(), 'kvztest');
$csrf = '';
$pass = 0;
$fail = 0;
$cleanup = ['games' => [], 'quizzes' => []];

/** Vrací [HTTP kód, dekódovaný JSON nebo surové tělo]. */
function http(string $method, string $path, ?array $body = null, bool $admin = false, array $extraHeaders = []): array
{
    global $URL, $cookie, $csrf;
    $ch = curl_init($URL . $path);
    $h = array_merge(['Accept: application/json'], $extraHeaders);
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 30, CURLOPT_CUSTOMREQUEST => $method, CURLOPT_HEADER => false]);
    if ($admin) {
        curl_setopt_array($ch, [CURLOPT_COOKIEFILE => $cookie, CURLOPT_COOKIEJAR => $cookie]);
        if ($csrf !== '') {
            $h[] = 'X-CSRF-Token: ' . $csrf;
        }
    }
    if ($body !== null) {
        curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($body, JSON_UNESCAPED_UNICODE));
        $h[] = 'Content-Type: application/json';
    }
    curl_setopt($ch, CURLOPT_HTTPHEADER, $h);
    $raw = (string)curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    $j = json_decode($raw, true);
    return [$code, is_array($j) ? $j : $raw];
}
function ok(string $name, bool $cond, string $detail = ''): void
{
    global $pass, $fail;
    if ($cond) {
        $pass++;
        echo "  OK    $name\n";
    } else {
        $fail++;
        echo "  CHYBA $name" . ($detail !== '' ? "  ($detail)" : '') . "\n";
    }
}
function admin(string $path, ?array $body = null): array
{
    [$c, $j] = http($body === null ? 'GET' : 'POST', $path, $body, true);
    if ($c >= 400 && is_array($j) && isset($j['message'])) {
        return ['_error' => $j['message'], '_code' => $c];
    }
    return is_array($j) ? $j : [];
}
function newQuiz(array $questions, string $title = '__test__'): int
{
    global $cleanup;
    $r = admin('/api/admin_quiz.php', ['title' => $title, 'questions' => $questions]);
    $cleanup['quizzes'][] = $r['id'];
    return (int)$r['id'];
}
function newGame(int $quiz, array $settings, string $mode = 'screen'): array
{
    global $cleanup;
    $g = admin('/api/admin_games.php', ['action' => 'create', 'quiz_id' => $quiz, 'mode' => $mode, 'settings' => $settings]);
    $cleanup['games'][] = $g['id'];
    return $g;
}
function join_(array $g, string $name): array
{
    [, $r] = http('POST', '/api/join.php', ['pin' => $g['pin'], 'name' => $name]);
    return is_array($r) ? $r : [];
}
function stateOf(array $g, string $role, string $token): array
{
    [$c, $j] = http('GET', '/api/state.php?game=' . $g['pin'] . '&role=' . $role . '&token=' . $token);
    return is_array($j) ? $j + ['_code' => $c] : ['_code' => $c];
}
function host(array $g, string $action, array $extra = []): array
{
    [, $j] = http('POST', '/api/host_control.php', ['pin' => $g['pin'], 'key' => $g['host_token'], 'action' => $action] + $extra);
    return is_array($j) ? $j : [];
}
function hostState(array $g): array
{
    return stateOf($g, 'host', $g['host_token']);
}
function answer(array $g, array $player, array $choice): array
{
    [$c, $j] = http('POST', '/api/answer.php', ['pin' => $g['pin'], 'token' => $player['token'], 'choice' => $choice]);
    return ['_code' => $c] + (is_array($j) ? $j : []);
}
$opt = fn(string $t, bool $c) => ['text' => $t, 'correct' => $c];

/** Hodnota na cestě „a.b.0.c“; chybějící klíč vrátí MISSING (na rozdíl od ?? rozliší null od „neexistuje“). */
const MISSING = '__missing__';
function v(array $a, string $path)
{
    foreach (explode('.', $path) as $k) {
        if (!is_array($a) || !array_key_exists($k, $a)) {
            return MISSING;
        }
        $a = $a[$k];
    }
    return $a;
}

/* ---------------------------------------------------------------- 1) přihlášení */
echo "Přihlášení a ochrana adminu\n";
[$c] = http('POST', '/api/admin_login.php', ['password' => $PASS . '-spatne']);
ok('špatné heslo → 401', $c === 401, "HTTP $c");
[, $login] = http('POST', '/api/admin_login.php', ['password' => $PASS], true);
$csrf = $login['csrf'] ?? '';
ok('správné heslo → CSRF token', $csrf !== '');
[$c] = http('POST', '/api/admin_categories.php', ['action' => 'add', 'name' => 'x'], true, ['X-CSRF-Token: spatny']);
ok('špatný CSRF token → 403', $c === 403, "HTTP $c");
[$c] = http('GET', '/api/admin_quizzes.php');
ok('admin API bez přihlášení → 401', $c === 401, "HTTP $c");

/* ---------------------------------------------------------------- 2) kvíz */
echo "Kvíz: validace a uložení\n";
$bad = admin('/api/admin_quiz.php', ['title' => 'x', 'questions' => [['type' => 'choice', 'text' => 'a', 'options' => [$opt('1', false), $opt('2', false)]]]]);
ok('otázka bez správné odpovědi je odmítnuta (422)', ($bad['_code'] ?? 0) === 422);
$questions = [
    ['type' => 'choice', 'text' => 'Hlavní město ČR?', 'options' => [$opt('Praha', true), $opt('Brno', false), $opt('Plzeň', false)]],
    ['type' => 'truefalse', 'text' => 'Země je plochá', 'points' => 500, 'options' => [$opt('Pravda', false), $opt('Nepravda', true)]],
    ['type' => 'poll', 'text' => 'Oblíbená barva?', 'options' => [$opt('Červená', false), $opt('Modrá', false)]],
];
$qid = newQuiz($questions);
$saved = admin('/api/admin_quiz.php?id=' . $qid);
ok('kvíz se uložil se 3 otázkami', count($saved['questions'] ?? []) === 3);
[$c, $ej] = http('GET', '/api/admin_export.php?id=' . $qid, null, true);
ok('export vrací formát kviz-v1', is_array($ej) && ($ej['format'] ?? '') === 'kviz-v1');
$imp = admin('/api/admin_quizzes.php', ['action' => 'import', 'data' => $ej]);
if (isset($imp['id'])) {
    $cleanup['quizzes'][] = $imp['id'];
}
ok('import exportovaného kvízu', isset($imp['id']) && count(admin('/api/admin_quiz.php?id=' . $imp['id'])['questions'] ?? []) === 3);

/* ---------------------------------------------------------------- 3) hra od začátku do konce */
echo "Hra: připojení, odpovědi, bodování, pořadí\n";
$base = ['default_time_limit' => 0, 'allow_change_answer' => false, 'secret_voting' => false, 'streak_bonus' => 100,
         'speed_weight' => 50, 'visibility_host' => 'after_question', 'visibility_players' => 'after_question'];
$g = newGame($qid, $base);
ok('PIN má 6 číslic', (bool)preg_match('/^\d{6}$/', $g['pin'] ?? ''));
$bk = http('POST', '/api/host_control.php', ['pin' => $g['pin'], 'key' => 'spatny', 'action' => 'start']);
ok('špatný klíč moderátora → 403', $bk[0] === 403, 'HTTP ' . $bk[0]);
$pa = join_($g, 'Anna');
$pb = join_($g, 'Bob');
$pc = join_($g, 'anna');
ok('duplicitní jméno dostane číslo', ($pc['name'] ?? '') === 'anna 2');
[, $xss] = http('POST', '/api/join.php', ['pin' => $g['pin'], 'name' => '<b>x</b>']);
ok('HTML ve jméně je odmítnuto', is_array($xss) && isset($xss['error']));
$hs = hostState($g);
ok('lobby: moderátor vidí 3 hráče', ($hs['phase'] ?? '') === 'lobby' && count($hs['players'] ?? []) === 3);
[$c, $nc] = http('GET', '/api/state.php?game=' . $g['pin'] . '&role=host&token=' . $g['host_token'] . '&since=' . $hs['version']);
ok('since = aktuální verze → changed:false', ($nc['changed'] ?? true) === false);
ok('špatný token hráče → 401', stateOf($g, 'player', 'neexistuje')['_code'] === 401);

host($g, 'start');
$ps = stateOf($g, 'player', $pa['token']);
$hq = hostState($g);
ok('hráč vidí text otázky (výchozí phone_content), ale ne texty odpovědí', v($ps, 'question.text') === 'Hlavní město ČR?' && v($ps, 'question.options.0.text') === null);
ok('stav hráče neobsahuje žádné správné odpovědi', !preg_match('/"correct"\s*:\s*\[/', json_encode($ps)) && !isset($ps['reveal']));
ok('moderátor vidí text i odpovědi', ($hq['question']['options'][0]['text'] ?? '') === 'Praha');
answer($g, $pa, [0]);
$again = answer($g, $pa, [1]);
ok('druhý hlas (změna) je při vypnuté změně odmítnut', $again['_code'] === 422);
ok('neplatná pozice odpovědi je odmítnuta', answer($g, $pb, [9])['_code'] === 422);
answer($g, $pb, [1]);
$mid = hostState($g);
ok('počet odpovědí 2, výsledky zatím skryté', v($mid, 'question.answered_count') === 2 && v($mid, 'question.counts') === null);
answer($g, $pc, [0]);
$rv = hostState($g);
ok('všichni odpověděli → odhalení', ($rv['phase'] ?? '') === 'reveal');
ok('správná odpověď [0], počty 2/1/0', ($rv['reveal']['correct'] ?? []) === [0] && ($rv['reveal']['counts'] ?? []) === [2, 1, 0]);
ok('netajné hlasování: moderátor vidí, kdo jak hlasoval', count($rv['reveal']['votes'] ?? []) === 3);
$ra = stateOf($g, 'player', $pa['token']);
$rb = stateOf($g, 'player', $pb['token']);
ok('Anna +1000 (bez limitu plný základ)', ($ra['me']['points_gained'] ?? 0) === 1000 && ($ra['me']['was_correct'] ?? null) === true);
ok('Bob 0 bodů', ($rb['me']['score'] ?? -1) === 0 && ($rb['me']['was_correct'] ?? null) === false);
ok('hráč nedostane cizí hlasy (votes)', !isset($ra['reveal']['votes']));
host($g, 'next');
$lb = hostState($g);
ok('žebříček: Anna i anna 2 sdílí 1. místo, Bob 3.', ($lb['phase'] ?? '') === 'leaderboard' && ($lb['leaderboard'][0]['rank'] ?? 0) === 1 && ($lb['leaderboard'][1]['rank'] ?? 0) === 1 && ($lb['leaderboard'][2]['rank'] ?? 0) === 3);
host($g, 'next');
answer($g, $pa, [1]);
answer($g, $pb, [1]);
answer($g, $pc, [0]);
$sa = stateOf($g, 'player', $pa['token']);
ok('série: 500 + 100 = 600, celkem 1600', ($sa['me']['points_gained'] ?? 0) === 600 && ($sa['me']['score'] ?? 0) === 1600 && ($sa['me']['streak'] ?? 0) === 2);
host($g, 'next');
host($g, 'next');
answer($g, $pa, [0]);
answer($g, $pb, [1]);
answer($g, $pc, [0]);
$sp = stateOf($g, 'player', $pa['token']);
ok('anketa: 0 bodů, série se nepřeruší, score 1600', v($sp, 'phase') === 'reveal' && v($sp, 'me.points_gained') === 0 && v($sp, 'me.was_correct') === null && v($sp, 'me.score') === 1600);
host($g, 'next');
ok('poslední otázka: is_last a konečné pořadí', (hostState($g)['game']['is_last'] ?? false) === true);
host($g, 'next');
$fin = hostState($g);
ok('hra skončila, souhrn otázek', ($fin['phase'] ?? '') === 'finished' && count($fin['question_results'] ?? []) === 3);
ok('do skončené hry se nejde připojit', isset(join_($g, 'Pozdě')['error']));
$csvRaw = file_get_contents($URL . '/api/host_export.php?pin=' . $g['pin'] . '&key=' . $g['host_token']);
ok('CSV export: BOM, hlavička a řádky hráčů', str_starts_with((string)$csvRaw, "\xEF\xBB\xBF") && str_contains((string)$csvRaw, 'Anna'));

/* ---------------------------------------------------------------- 4) režimy průběžného pořadí */
echo "Průběžné pořadí: režimy\n";
foreach ([['every', 3, ['leaderboard', 'leaderboard', 'leaderboard']],
          ['interval', 2, ['question', 'leaderboard', 'finished']],
          ['end', 3, ['question', 'question', 'leaderboard']],
          ['never', 3, ['question', 'question', 'finished']]] as [$mode, $n, $expect]) {
    $gm = newGame($qid, ['default_time_limit' => 0, 'allow_change_answer' => false, 'leaderboard_mode' => $mode, 'leaderboard_every' => $n]);
    $pm = join_($gm, 'T');
    host($gm, 'start');
    $trace = [];
    for ($i = 0; $i < 3; $i++) {
        answer($gm, $pm, [0]);                       // jediný hráč → okamžité odhalení
        host($gm, 'next');                           // reveal → ?
        $ph = hostState($gm)['phase'];
        $trace[] = $ph;
        if ($ph === 'leaderboard') {
            host($gm, 'next');
        }
        if ($ph === 'finished') {
            break;
        }
    }
    ok("režim $mode (N=$n): " . implode(' → ', $expect), $trace === $expect, implode(' → ', $trace));
}

/* ---------------------------------------------------------------- 5) tajné hlasování a viditelnost */
echo "Tajné hlasování a viditelnost výsledků\n";
$gs = newGame($qid, ['default_time_limit' => 0, 'allow_change_answer' => false, 'secret_voting' => true,
                     'visibility_host' => 'live', 'visibility_players' => 'never']);
$e = join_($gs, 'Ema');
$f = join_($gs, 'Filip');
host($gs, 'start');
answer($gs, $e, [0]);
$h1 = hostState($gs);
$p1 = stateOf($gs, 'player', $f['token']);
ok('moderátor vidí živé počty [1,0,0]', ($h1['question']['counts'] ?? []) === [1, 0, 0]);
ok('hráč počty nevidí (visibility_players=never)', v($p1, 'question.counts') === null);
answer($gs, $f, [1]);
$h2 = hostState($gs);
ok('tajné: po otázce nejsou k dispozici hlasy jednotlivců (votes)', !isset($h2['reveal']['votes']) && ($h2['reveal']['counts'] ?? []) === [1, 1, 0]);
if ($DB && is_file($DB)) {
    $pdo = new PDO('sqlite:' . $DB);
    $n = (int)$pdo->query('SELECT COUNT(*) FROM responses WHERE game_id=' . (int)$gs['id'] . ' AND choice IS NOT NULL')->fetchColumn();
    $tot = (int)$pdo->query('SELECT COUNT(*) FROM responses WHERE game_id=' . (int)$gs['id'])->fetchColumn();
    ok('tajné: v databázi nezůstala žádná volba (jen body)', $n === 0 && $tot === 2, "s volbou: $n, celkem: $tot");
} else {
    echo "  přeskočeno: kontrola databáze (zadejte --db=cesta/k/kviz.sqlite)\n";
}

/* ---------------------------------------------------------------- 6) hlasový režim */
echo "Hlasový režim: čtení otázky před odpočtem\n";
$gv = newGame($qid, ['default_time_limit' => 10, 'allow_change_answer' => true], 'voice');
$v = join_($gv, 'Pepa');
host($gv, 'start');
$hv = hostState($gv);
$pv = stateOf($gv, 'player', $v['token']);
ok('otázka se čte (reading) a odpočet neběží', v($hv, 'question.reading') === true && v($hv, 'question.ends_at') === null);
ok('hráči dostanou text otázky i odpovědí', ($pv['question']['text'] ?? '') !== '' && ($pv['question']['options'][0]['text'] ?? '') === 'Praha');
ok('během čtení nelze odpovědět', answer($gv, $v, [0])['_code'] === 422);
host($gv, 'tts_done');
$hv2 = hostState($gv);
$left = ($hv2['question']['ends_at'] ?? 0) - ($hv2['server_time'] ?? 0);
ok('po tts_done běží odpočet ~10 s', ($hv2['question']['reading'] ?? true) === false && $left > 8000 && $left <= 10000, "zbývá $left ms");
ok('po začátku odpočtu jde odpovědět', answer($gv, $v, [0])['_code'] === 200);
$gp = newGame($qid, ['default_time_limit' => 10], 'voice');
join_($gp, 'Pepa');
host($gp, 'start');
host($gp, 'pause');
host($gp, 'tts_done');
$hp = hostState($gp);
ok('pauza při čtení: čtení skončilo, odpočet čeká', ($hp['paused'] ?? false) === true && ($hp['question']['paused_remaining'] ?? 0) === 10000);
host($gp, 'resume');
ok('po Pokračovat odpočet běží', ($h = hostState($gp)) && ($h['question']['ends_at'] ?? 0) > ($h['server_time'] ?? PHP_INT_MAX));

/* ---------------------------------------------------------------- 6b) pípání (zvukový signál před koncem času) */
echo "Pípání: nastavení ve stavu hry\n";
$gb0 = newGame($qid, ['default_time_limit' => 0]);
join_($gb0, 'B');
$b0 = v(hostState($gb0), 'beep');
ok('výchozí: pípání vypnuto, 10 s, prodlužující se tóny, závěrečný tón', is_array($b0) && $b0['enabled'] === false && $b0['seconds'] === 10 && $b0['style'] === 'lengthening' && $b0['final'] === true);
$gb1 = newGame($qid, ['default_time_limit' => 0, 'beep_enabled' => true, 'beep_seconds' => 5, 'beep_style' => 'rising', 'beep_final' => false]);
join_($gb1, 'B');
$b1 = v(hostState($gb1), 'beep');
ok('přepsání při spuštění hry: zapnuto, 5 s, stoupající, bez závěrečného tónu', is_array($b1) && $b1['enabled'] === true && $b1['seconds'] === 5 && $b1['style'] === 'rising' && $b1['final'] === false);
ok('hráč nastavení pípání nedostává', v(stateOf($gb1, 'player', join_($gb1, 'C')['token']), 'beep') === MISSING);
/* ---------------------------------------------------------------- 7) časovač a pauza */
echo "Časovač: vypršení limitu a pauza\n";
$gt = newGame($qid, ['default_time_limit' => 5, 'allow_change_answer' => true, 'end_mode' => 'limit', 'secret_voting' => false]);
$t = join_($gt, 'Cyril');
host($gt, 'start');
answer($gt, $t, [1]);
answer($gt, $t, [0]);
$tl = hostState($gt);
ok('změna odpovědi je povolena (počet odpovědí 1)', ($tl['question']['answered_count'] ?? 0) === 1);
host($gt, 'pause');
sleep(6);
$tp = hostState($gt);
ok('pauza zastaví odpočet (stále otázka)', ($tp['phase'] ?? '') === 'question' && ($tp['paused'] ?? false) === true);
ok('při pauze nelze odpovídat', answer($gt, $t, [2])['_code'] === 422);
host($gt, 'resume');
sleep(6);
ok('po vypršení limitu server sám přejde na odhalení', (hostState($gt)['phase'] ?? '') === 'reveal');
ok('odpověď po limitu je odmítnuta', answer($gt, $t, [1])['_code'] === 422);

/* ---------------------------------------------------------------- 7b) ukončení po poslední odpovědi, odpočet před hlasováním, čas vyhodnocení */
echo "Ukončení po poslední odpovědi, odpočet před hlasováním, čas vyhodnocení\n";
$ge = newGame($qid, ['default_time_limit' => 30, 'allow_change_answer' => true, 'end_mode' => 'all']);
$e1 = join_($ge, 'Eva');
$e2 = join_($ge, 'Emil');
host($ge, 'start');
answer($ge, $e1, [0]);
ok('změna odpovědi povolena, jeden hráč ještě neodpověděl → otázka běží', (hostState($ge)['phase'] ?? '') === 'question');
answer($ge, $e2, [1]);
ok('end_mode=all: odpověděl poslední hráč → rovnou odhalení (i se změnou odpovědi)', (hostState($ge)['phase'] ?? '') === 'reveal');
$gf = newGame($qid, ['default_time_limit' => 30, 'allow_change_answer' => true, 'end_mode' => 'limit']);
$f1 = join_($gf, 'Fanda');
host($gf, 'start');
answer($gf, $f1, [0]);
ok('end_mode=limit: otázka čeká na limit, i když odpověděl každý', (hostState($gf)['phase'] ?? '') === 'question');

$gp = newGame($qid, ['default_time_limit' => 20, 'allow_change_answer' => false, 'pre_countdown_enabled' => true, 'pre_countdown_seconds' => 2]);
$p1 = join_($gp, 'Petr');
host($gp, 'start');
$pq = hostState($gp);
$num = fn(array $a, string $path): int => is_numeric(v($a, $path)) ? (int)v($a, $path) : -1;
ok('odpočet před hlasováním: stav nese pre_countdown 2 a opens_at v budoucnosti',
    v($pq, 'game.pre_countdown') === 2 && $num($pq, 'question.opens_at') > $num($pq, 'server_time'));
ok('limit se počítá od otevření hlasování (20 s)', $num($pq, 'question.ends_at') - $num($pq, 'question.opens_at') === 20000);
ok('během odpočtu nelze hlasovat', answer($gp, $p1, [0])['_code'] === 422);
sleep(3);
ok('po odpočtu se hlasovat dá', answer($gp, $p1, [0])['_code'] === 200);
ok('odpověděl jediný hráč (změna vypnuta) → odhalení', (hostState($gp)['phase'] ?? '') === 'reveal');

$gq = newGame($qid, ['default_time_limit' => 20, 'allow_change_answer' => false, 'pre_countdown_enabled' => true, 'pre_countdown_seconds' => 2]);
$q1 = join_($gq, 'Quido');
host($gq, 'start');
host($gq, 'pause');
sleep(3);
host($gq, 'resume');
$rq = hostState($gq);
ok('pauza v odpočtu: po pokračování začne odpočet znovu a limit zůstane celý',
    $num($rq, 'question.opens_at') > $num($rq, 'server_time') && $num($rq, 'question.ends_at') - $num($rq, 'question.opens_at') === 20000);
$gvv = newGame($qid, ['default_time_limit' => 20, 'allow_change_answer' => false, 'pre_countdown_enabled' => true, 'pre_countdown_seconds' => 2], 'voice');
$vv = join_($gvv, 'Vlasta');
host($gvv, 'start');
ok('hlasový režim: během čtení odpočet ještě neběží (reading)', v(hostState($gvv), 'question.reading') === true && v(hostState($gvv), 'game.pre_countdown') === 2);
host($gvv, 'tts_done');
$vq = hostState($gvv);
ok('hlasový režim: po dočtení následuje odpočet před hlasováním (opens_at v budoucnosti)', v($vq, 'question.reading') === false && $num($vq, 'question.opens_at') > $num($vq, 'server_time'));
ok('hlasový režim: limit se počítá až od konce odpočtu', $num($vq, 'question.ends_at') - $num($vq, 'question.opens_at') === 20000);
ok('hlasový režim: během odpočtu nelze hlasovat', answer($gvv, $vv, [0])['_code'] === 422);
sleep(3);
ok('hlasový režim: po odpočtu se hlasovat dá', answer($gvv, $vv, [0])['_code'] === 200);

/* ---------------------------------------------------------------- 7c) hlasování předem, pravidla hry, verze souborů, nastavení kvízu */
echo "Hlasování předem, pravidla hry (úprava moderátorem), verze souborů, nastavení kvízu\n";
$ev = newGame($qid, ['default_time_limit' => 10, 'early_vote' => true]);
join_($ev, 'Eda');
ok('stav hry nese early_vote', v(hostState($ev), 'game.early_vote') === true);
ok('výchozí: early_vote vypnuto', v(hostState($gf), 'game.early_vote') === false);

$br = hostState($ev);
ok('stav obsahuje otisk verze souborů (build)', is_string($br['build'] ?? null) && $br['build'] !== '');
[, $nc2] = http('GET', '/api/state.php?game=' . $ev['pin'] . '&role=host&token=' . $ev['host_token'] . '&since=' . $br['version']);
ok('i odpověď changed:false nese build', ($nc2['build'] ?? '') === $br['build']);

$rl = http('GET', '/api/host_rules.php?pin=' . $ev['pin'] . '&key=' . $ev['host_token'])[1];
$rkeys = array_column($rl['defs'] ?? [], 'key');
ok('pravidla: obsahují všechna nová nastavení', !array_diff(['end_mode', 'pre_countdown_enabled', 'pre_countdown_seconds', 'early_vote', 'reveal_seconds'], $rkeys));
ok('pravidla: v čekárně jdou upravit', ($rl['editable'] ?? false) === true && ($rl['phase'] ?? '') === 'lobby');
$lockedKeys = array_column(array_filter($rl['defs'] ?? [], fn($d) => !empty($d['locked'])), 'key');
sort($lockedKeys);
ok('pravidla: za hry nejde změnit jen míchání otázek a odpovědí (locked)', $lockedKeys === ['shuffle_answers', 'shuffle_questions']);
ok('pravidla: špatný klíč → 403', http('GET', '/api/host_rules.php?pin=' . $ev['pin'] . '&key=spatny')[0] === 403);
$sv = http('POST', '/api/host_rules.php', ['pin' => $ev['pin'], 'key' => $ev['host_token'], 'values' => [
    'end_mode' => 'limit', 'reveal_seconds' => 7, 'early_vote' => false, 'shuffle_questions' => true, 'neexistuje' => 1]]);
ok('pravidla: uložení v čekárně vrátí počet změn (3, míchání se ignoruje)', ($sv[1]['changed'] ?? -1) === 3, json_encode($sv[1]));
$rl2 = http('GET', '/api/host_rules.php?pin=' . $ev['pin'] . '&key=' . $ev['host_token'])[1];
ok('pravidla: změny se propsaly (reveal_seconds 7, early_vote vypnuto, limit beze změny)',
    ($rl2['values']['reveal_seconds'] ?? 0) === 7 && ($rl2['values']['early_vote'] ?? true) === false && ($rl2['values']['default_time_limit'] ?? 0) === 10);
ok('pravidla: změna se projeví ve stavu hry (early_vote vypnuto)', v(hostState($ev), 'game.early_vote') === false);
$bad = http('POST', '/api/host_rules.php', ['pin' => $ev['pin'], 'key' => $ev['host_token'], 'values' => ['reveal_seconds' => 'abc']]);
ok('pravidla: neplatná hodnota → 422', $bad[0] === 422);
host($ev, 'start');
$run = http('POST', '/api/host_rules.php', ['pin' => $ev['pin'], 'key' => $ev['host_token'], 'values' => ['reveal_seconds' => 9]]);
ok('pravidla: za běhu hry (bez pauzy) upravit nejdou → 422', $run[0] === 422);
host($ev, 'pause');
$rp = http('GET', '/api/host_rules.php?pin=' . $ev['pin'] . '&key=' . $ev['host_token'])[1];
ok('pravidla: po pauze jdou upravit', ($rp['editable'] ?? false) === true);
$pp = http('POST', '/api/host_rules.php', ['pin' => $ev['pin'], 'key' => $ev['host_token'], 'values' => ['reveal_seconds' => 9, 'end_mode' => 'all']]);
ok('pravidla: uložení po pauze', $pp[0] === 200 && ($pp[1]['changed'] ?? 0) === 2);

$sd = admin('/api/admin_settings.php');
$newKeys = ['end_mode', 'pre_countdown_enabled', 'pre_countdown_seconds', 'early_vote', 'reveal_seconds'];
$flags = [];
foreach ($sd['defs'] ?? [] as $d) {
    if (in_array($d['key'], $newKeys, true)) {
        $flags[$d['key']] = !empty($d['quiz']) && ($d['tab'] ?? '') === 'game' && !empty($d['group']);
    }
}
ok('nastavení: všech 5 nových je v záložce Hra, ve skupině a lze je přepsat u kvízu a hry', count($flags) === 5 && !in_array(false, $flags, true), json_encode($flags));
$qs = newQuiz([['type' => 'choice', 'text' => 'Test?', 'options' => [$opt('A', true), $opt('B', false)]]], '__test_nastaveni__');
admin('/api/admin_quiz.php', ['id' => $qs, 'title' => '__test_nastaveni__', 'questions' => [['type' => 'choice', 'text' => 'Test?', 'options' => [$opt('A', true), $opt('B', false)]]],
    'settings' => ['pre_countdown_enabled' => true, 'pre_countdown_seconds' => 4, 'early_vote' => true, 'end_mode' => 'limit', 'reveal_seconds' => 5]]);
$qread = admin('/api/admin_quiz.php?id=' . $qs);
ok('nastavení kvízu: nová nastavení se uložila', ($qread['settings']['pre_countdown_seconds'] ?? 0) === 4 && ($qread['settings']['early_vote'] ?? false) === true && ($qread['settings']['reveal_seconds'] ?? 0) === 5);
$gq2 = newGame($qs, []);
join_($gq2, 'Qéčko');
$s2 = hostState($gq2);
ok('hra bez přepisů převezme nastavení kvízu (odpočet 4 s, hlasování předem)', v($s2, 'game.pre_countdown') === 4 && v($s2, 'game.early_vote') === true);
$gq3 = newGame($qs, ['pre_countdown_seconds' => 9, 'early_vote' => false]);
join_($gq3, 'Qéčko');
$s3 = hostState($gq3);
ok('přepis při spuštění hry má přednost před nastavením kvízu', v($s3, 'game.pre_countdown') === 9 && v($s3, 'game.early_vote') === false);

/* ---- změna limitu a bodů za hry, pravidla pro hráče ---- */
echo "Změna limitu a bodů za hry, pravidla pro hráče\n";
$qr = newQuiz([
    ['type' => 'choice', 'text' => 'Výchozí 1', 'options' => [$opt('A', true), $opt('B', false)]],
    ['type' => 'choice', 'text' => 'Vlastní', 'time_limit' => 40, 'points' => 500, 'options' => [$opt('A', true), $opt('B', false)]],
    ['type' => 'choice', 'text' => 'Výchozí 3', 'options' => [$opt('A', true), $opt('B', false)]],
], '__test_limity__');
$gl = newGame($qr, ['default_time_limit' => 10, 'default_points' => 1000, 'leaderboard_mode' => 'never']);
join_($gl, 'Limit');
$rpost = fn(array $vals) => http('POST', '/api/host_rules.php', ['pin' => $gl['pin'], 'key' => $gl['host_token'], 'values' => $vals]);
ok('limit a body se v čekárně dají změnit', $rpost(['default_time_limit' => 25, 'default_points' => 700])[0] === 200);
host($gl, 'start');
$l0 = hostState($gl);
ok('první otázka dostala nový limit 25 s a body 700', v($l0, 'question.time_limit') === 25 && v($l0, 'question.points') === 700);
host($gl, 'pause');
ok('po pauze jdou limit a body změnit dál', $rpost(['default_time_limit' => 15, 'default_points' => 300])[0] === 200);
$l0b = hostState($gl);
ok('běžící otázka se tím nemění (25 s, 700 b.)', v($l0b, 'question.time_limit') === 25 && v($l0b, 'question.points') === 700);
host($gl, 'resume');
host($gl, 'next');   // uzavře otázku 1
host($gl, 'next');   // další otázka (průběžné pořadí je vypnuto)
$l1 = hostState($gl);
ok('otázka s vlastním limitem a body zůstala (40 s, 500 b.)', v($l1, 'question.time_limit') === 40 && v($l1, 'question.points') === 500, json_encode([v($l1, 'phase'), v($l1, 'question.time_limit')]));
host($gl, 'next');
host($gl, 'next');
$l2 = hostState($gl);
ok('další otázka bez vlastní hodnoty převzala změnu (15 s, 300 b.)', v($l2, 'question.time_limit') === 15 && v($l2, 'question.points') === 300);

$pr = http('GET', '/api/rules.php?game=' . $gq2['pin'])[1];
$pkeys = array_column($pr['defs'] ?? [], 'key');
ok('pravidla pro hráče: čtení bez klíče, nejsou editovatelná', ($pr['editable'] ?? true) === false && count($pkeys) > 5);
ok('pravidla pro hráče: obsahují hlasování a body, ne technická nastavení', in_array('allow_change_answer', $pkeys, true) && in_array('streak_bonus', $pkeys, true) && !in_array('max_players', $pkeys, true) && !in_array('poll_interval_ms', $pkeys, true));
ok('pravidla pro hráče: délka odpočtu je vidět, když je odpočet zapnutý', in_array('pre_countdown_seconds', $pkeys, true));
$pr2 = http('GET', '/api/rules.php?game=' . $gf['pin'])[1];
ok('pravidla pro hráče: délka odpočtu se skryje, když je odpočet vypnutý', !in_array('pre_countdown_seconds', array_column($pr2['defs'] ?? [], 'key'), true));
ok('pravidla pro hráče: žádný klíč moderátora v odpovědi', !str_contains(json_encode($pr), $gq2['host_token']));
ok('pravidla pro hráče: neexistující hra → 404', http('GET', '/api/rules.php?game=000000')[0] === 404);

$gr = newGame($qid, ['default_time_limit' => 0, 'allow_change_answer' => false, 'auto_advance' => true, 'auto_advance_delay' => 30, 'reveal_seconds' => 3]);
$r1 = join_($gr, 'Radek');
host($gr, 'start');
answer($gr, $r1, [0]);
ok('čas vyhodnocení: po odpovědi je odhalení', (hostState($gr)['phase'] ?? '') === 'reveal');
sleep(4);
ok('po 3 s (a ne po 30 s prodlevě) se automaticky přejde dál', (hostState($gr)['phase'] ?? '') !== 'reveal');

/* ---------------------------------------------------------------- 8) CSV a vyhození hráče */
echo "CSV a vyhození hráče\n";
$gc = newGame($qid, ['default_time_limit' => 0, 'allow_change_answer' => false]);
$c1 = join_($gc, '=SUM(1)');
$c2 = join_($gc, 'Jana');
host($gc, 'start');
answer($gc, $c1, [0]);
answer($gc, $c2, [1]);
$csv = (string)file_get_contents($URL . '/api/host_export.php?pin=' . $gc['pin'] . '&key=' . $gc['host_token']);
ok('CSV: vzorec ve jménu je zneškodněn apostrofem', str_contains($csv, "\"'=SUM(1)\""));
$bk = http('GET', '/api/host_export.php?pin=' . $gc['pin'] . '&key=spatny');
ok('CSV se špatným klíčem → 403', $bk[0] === 403);
$gk = newGame($qid, ['default_time_limit' => 0]);
$k1 = join_($gk, 'Karel');
$lobby = hostState($gk);
$kid = $lobby['players'][0]['id'] ?? 0;
host($gk, 'kick', ['player_id' => $kid]);
ok('vyhozený hráč dostane 403', stateOf($gk, 'player', $k1['token'])['_code'] === 403);

/* ---------------------------------------------------------------- 9) anglický jazyk */
echo "Anglický jazyk\n";
$origLang = admin('/api/admin_settings.php')['values']['language'] ?? 'cs';
$czech = '/[ěščřžýáíéúůťďňóĚŠČŘŽÝÁÍÉÚŮŤĎŇÓ]/u';
$isEn = fn($x): bool => !preg_match($czech, is_string($x) ? $x : json_encode($x, JSON_UNESCAPED_UNICODE));
$offenders = function (array $items) use ($czech): string {
    $bad = [];
    array_walk_recursive($items, function ($v) use (&$bad, $czech) {
        if (is_string($v) && preg_match($czech, $v)) {
            $bad[] = mb_substr($v, 0, 50);
        }
    });
    return implode(' | ', array_slice($bad, 0, 5));
};

admin('/api/admin_settings.php', ['values' => ['language' => 'cs']]);
$jcz = http('POST', '/api/join.php', ['pin' => '000000', 'name' => 'x'])[1];
ok('čeština: hlášky serveru jsou česky', !$isEn($jcz['message'] ?? ''), json_encode($jcz, JSON_UNESCAPED_UNICODE));

admin('/api/admin_settings.php', ['values' => ['language' => 'en']]);
$pc = http('GET', '/api/config_public.php')[1];
ok('angličtina: veřejná konfigurace nese lang=en', ($pc['lang'] ?? '') === 'en');
$se = admin('/api/admin_settings.php');
$defs = array_values(array_filter($se['defs'] ?? [], fn($d) => $d['key'] !== 'language'));
$texts = array_map(fn($d) => [$d['label'] ?? '', $d['help'] ?? '', $d['unit'] ?? '', $d['zero_label'] ?? '', $d['group'] ?? '', array_values($d['options'] ?? [])], $defs);
ok('angličtina: popisky, nápovědy, skupiny a volby všech nastavení', count($defs) > 50 && $offenders($texts) === '', $offenders($texts));
ok('angličtina: záložky nastavení', $offenders(array_map(fn($t) => [$t['title'], $t['note']], $se['tabs'] ?? [])) === '', $offenders($se['tabs'] ?? []));
$cats = [array_column($se['categories'] ?? [], 'name'), $se['subs'] ?? []];
ok('angličtina: výchozí kategorie a podkategorie', $offenders($cats) === '' && $isEn(array_keys($se['subs'] ?? [])), $offenders($cats));
ok('angličtina: šablona promptu je anglická se stejnými proměnnými', $isEn($se['values']['gemini_prompt'] ?? 'č') && str_contains($se['values']['gemini_prompt'] ?? '', '{jazyk}') && str_contains($se['values']['gemini_prompt'] ?? '', '{pocet}'));
$pv = admin('/api/admin_gemini.php', ['action' => 'preview', 'count' => 3, 'difficulty' => 3, 'types' => ['choice', 'truefalse', 'poll']]);
ok('angličtina: sestavený prompt pro generování chce angličtinu a neobsahuje češtinu', str_contains($pv['prompt'] ?? '', 'English') && $isEn($pv['prompt'] ?? 'č'), mb_substr($pv['prompt'] ?? json_encode($pv), 0, 300));
$bad = http('POST', '/api/join.php', ['pin' => '000000', 'name' => 'x'])[1];
ok('angličtina: chybová hláška při připojení', ($bad['message'] ?? '') !== '' && $isEn($bad['message']), json_encode($bad, JSON_UNESCAPED_UNICODE));

$qe = newQuiz([['type' => 'choice', 'text' => 'Capital of France?', 'options' => [$opt('Paris', true), $opt('Lyon', false)]]], '__test_en__');
$ge1 = newGame($qe, ['default_time_limit' => 0]);
$en1 = join_($ge1, 'John');
$hr = http('GET', '/api/host_rules.php?pin=' . $ge1['pin'] . '&key=' . $ge1['host_token'])[1];
$prr = http('GET', '/api/rules.php?game=' . $ge1['pin'])[1];
$rt = [array_map(fn($d) => [$d['label'], $d['help'] ?? '', $d['unit'] ?? '', $d['zero_label'] ?? '', $d['group'] ?? '', array_values($d['options'] ?? [])], array_merge($hr['defs'] ?? [], $prr['defs'] ?? []))];
ok('angličtina: pravidla u moderátora i u hráče', count($hr['defs'] ?? []) > 10 && $offenders($rt) === '', $offenders($rt));
ok('angličtina: otisk verze obsahuje jazyk (otevřené stránky se obnoví)', str_ends_with(hostState($ge1)['build'] ?? '', '-en'));
host($ge1, 'start');
$na = answer($ge1, $en1, [9]);
ok('angličtina: hláška u neplatné odpovědi', ($na['message'] ?? '') !== '' && $isEn($na['message']), json_encode($na, JSON_UNESCAPED_UNICODE));
$csvEn = (string)file_get_contents($URL . '/api/host_export.php?pin=' . $ge1['pin'] . '&key=' . $ge1['host_token']);
ok('angličtina: CSV export', $csvEn !== '' && $isEn($csvEn), mb_substr($csvEn, 0, 150));
$nq = admin('/api/admin_quiz.php', ['title' => '', 'questions' => []]);
ok('angličtina: hláška při ukládání neplatného kvízu', isset($nq['_error']) && $isEn($nq['_error']), $nq['_error'] ?? '');

admin('/api/admin_settings.php', ['values' => ['language' => $origLang]]);
ok('jazyk se po testu vrátil zpět', (http('GET', '/api/config_public.php')[1]['lang'] ?? '') === $origLang);

/* ---------------------------------------------------------------- úklid a shrnutí */
foreach ($cleanup['games'] as $id) {
    admin('/api/admin_games.php', ['action' => 'delete', 'id' => $id]);
}
foreach (array_unique($cleanup['quizzes']) as $id) {
    admin('/api/admin_quizzes.php', ['action' => 'delete', 'id' => $id]);
}
@unlink($cookie);
echo "\nVýsledek: $pass v pořádku, $fail chyb.\n";
exit($fail ? 1 : 0);
