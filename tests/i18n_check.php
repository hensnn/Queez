<?php
/**
 * Kontrola překladů: každý text zapsaný jako tr('…') musí mít anglický překlad ve slovníku.
 * Spuštění:  php tests/i18n_check.php   (nepotřebuje server ani databázi)
 */
if (PHP_SAPI !== 'cli') {
    exit("Spouští se z příkazové řádky.\n");
}
$root = dirname(__DIR__);
const STR = '(\'(?:[^\'\\\\\n]|\\\\.)*\'|"(?:[^"\\\\\n]|\\\\.)*")';

function unq(string $q): string
{
    return stripcslashes(substr($q, 1, -1));
}
function keysUsed(string $file): array
{
    preg_match_all('/(?<![A-Za-z0-9_$>:.])tr\(\s*' . STR . '/u', file_get_contents($file), $m);
    return array_map('unq', $m[1]);
}
function jsDict(string $file): array
{
    preg_match_all('/' . STR . '\s*:/u', file_get_contents($file), $m);
    return array_fill_keys(array_map('unq', $m[1]), true);
}

$missing = 0;
$total = 0;
$check = function (array $files, array $dict, string $name) use (&$missing, &$total, $root) {
    foreach ($files as $f) {
        foreach (array_unique(keysUsed($f)) as $k) {
            $total++;
            if (!isset($dict[$k])) {
                $missing++;
                echo "  CHYBÍ ($name) " . str_replace($root . '/', '', str_replace('\\', '/', $f)) . ": $k\n";
            }
        }
    }
};

$a = $root . '/public/assets';
$gameDict = jsDict("$a/lang-en-game.js");
$check(["$a/common.js", "$a/play.js", "$a/host.js", "$a/tts.js", "$a/beeper.js"], $gameDict, 'hra');
$check(["$a/admin.js", "$a/beeper.js"], jsDict("$a/lang-en-admin.js") + $gameDict, 'admin');

$php = require $root . '/src/lang/en.php';
$phpFiles = array_filter(
    array_merge(glob("$root/src/*.php"), glob("$root/public/api/*.php")),
    fn($f) => basename($f) !== 'I18n.php'
);
$check($phpFiles, $php, 'server');

echo "\nPřekladů zkontrolováno: $total, chybí: $missing.\n";
exit($missing ? 1 : 0);
