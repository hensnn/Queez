<?php
declare(strict_types=1);

/**
 * Překlady na serveru. Zdrojovým jazykem je čeština: tr('Český text') vrátí v angličtině překlad
 * ze src/lang/en.php, jinak původní text. Proměnné se píší jako {jmeno}.
 */
final class I18n
{
    private static ?string $lang = null;
    private static ?array $dict = null;

    /** 'cs' (výchozí) nebo 'en' podle nastavení „language“. Čte přímo z DB, aby nevznikla smyčka se Settings. */
    public static function lang(): string
    {
        if (self::$lang !== null) {
            return self::$lang;
        }
        try {
            $v = json_decode((string)Db::val("SELECT value FROM settings WHERE key='language'"), true);
        } catch (Throwable $e) {
            return 'cs';   // databáze ještě není k dispozici
        }
        return self::$lang = ($v === 'en' ? 'en' : 'cs');
    }

    /** Zahodí zapamatovaný jazyk (po změně nastavení). */
    public static function reset(): void
    {
        self::$lang = null;
    }

    public static function t(string $cs, array $vars = []): string
    {
        $s = $cs;
        if (self::lang() !== 'cs') {
            if (self::$dict === null) {
                self::$dict = require __DIR__ . '/lang/en.php';
            }
            $s = self::$dict[$cs] ?? $cs;
        }
        foreach ($vars as $k => $v) {
            $s = str_replace('{' . $k . '}', (string)$v, $s);
        }
        return $s;
    }
}
