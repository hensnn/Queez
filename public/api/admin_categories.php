<?php
// GET = seznam; POST {action: add|rename|delete, id, name}
require __DIR__ . '/../../src/bootstrap.php';
Http::run(function () {
    Auth::require();
    if (Http::method() === 'POST') {
        $in = Http::input();
        $name = mb_substr(trim((string)($in['name'] ?? '')), 0, 60);
        $id = (int)($in['id'] ?? 0);
        switch ($in['action'] ?? '') {
            case 'add':
                if ($name === '') {
                    throw new InvalidArgumentException(tr('Zadejte název kategorie.'));
                }
                if (Db::one('SELECT 1 FROM categories WHERE name IN (?,?)', [$name, Defaults::storedCategoryName($name)])) {
                    throw new InvalidArgumentException(tr('Taková kategorie už existuje.'));
                }
                Db::exec('INSERT INTO categories(name,sort) VALUES(?,?)',
                    [$name, (int)Db::val('SELECT COALESCE(MAX(sort),0)+1 FROM categories')]);
                break;
            case 'rename':
                if ($name === '') {
                    throw new InvalidArgumentException(tr('Zadejte název kategorie.'));
                }
                if (Db::one('SELECT 1 FROM categories WHERE name IN (?,?) AND id<>?', [$name, Defaults::storedCategoryName($name), $id])) {
                    throw new InvalidArgumentException(tr('Taková kategorie už existuje.'));
                }
                // odeslaný beze změny přeložený název výchozí kategorie → uložený český název zůstane
                if ($name !== Defaults::categoryName((string)Db::val('SELECT name FROM categories WHERE id=?', [$id]))) {
                    Db::exec('UPDATE categories SET name=? WHERE id=?', [$name, $id]);
                }
                break;
            case 'delete':
                Db::exec('DELETE FROM categories WHERE id=?', [$id]);
                break;
            case 'seed':   // doplní doporučené kategorie, které chybí
                $n = Defaults::seedCategories();
                return ['categories' => Defaults::categoryList(), 'added' => $n];
            default:
                throw new InvalidArgumentException(tr('Neznámá akce.'));
        }
    }
    return ['categories' => Defaults::categoryList()];
});
