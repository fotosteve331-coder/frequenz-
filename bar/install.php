<?php
declare(strict_types=1);

if (version_compare(PHP_VERSION, '8.1.0', '<')) {
    header('Content-Type: text/plain; charset=utf-8');
    exit('Diese Anwendung braucht mindestens PHP 8.1, empfohlen ist 8.5 (aktuell ' . PHP_VERSION . '). Bitte im Ionos-Kundencenter umstellen.');
}
require __DIR__ . '/lib.php';
security_headers();

function page(string $body, int $status = 200): never
{
    http_response_code($status);
    echo '<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
        . '<title>Installation Bar-Kasse</title><link rel="stylesheet" href="assets/app.css"></head>'
        . '<body class="installer"><main class="card">' . $body . '</main></body></html>';
    exit;
}

if (file_exists(BAR_CONFIG)) {
    page('<h1>Installation gesperrt</h1><p>Die Anwendung ist bereits installiert. Bitte <strong>install.php vom Server löschen</strong>.</p>'
        . '<p><a class="btn primary" href="index.php">Zur Kasse</a></p>', 403);
}

$problems = [];
if (!extension_loaded('pdo_mysql')) {
    $problems[] = 'Die PHP-Erweiterung pdo_mysql fehlt.';
}
if (!extension_loaded('mbstring')) {
    $problems[] = 'Die PHP-Erweiterung mbstring fehlt.';
}
if (!is_writable(__DIR__)) {
    $problems[] = 'Der Ordner der Anwendung ist nicht beschreibbar (config.php kann nicht angelegt werden).';
}

$f = ['db_host' => '', 'db_port' => '3306', 'db_name' => '', 'db_user' => '', 'admin' => 'admin',
    'bar_name' => 'Meine Bar', 'currency' => '€', 'threshold' => '0,8', 'demo' => ''];
$errors = [];

function install(array $f, string $dbPass, string $password, float $threshold): void
{
    try {
        $pdo = connect(['host' => $f['db_host'], 'port' => (int) $f['db_port'], 'name' => $f['db_name'], 'user' => $f['db_user'], 'pass' => $dbPass]);
    } catch (PDOException $e) {
        error_log('bar install: ' . $e->getMessage());
        throw new ApiError(match ((int) $e->getCode()) {
            1045 => 'Anmeldung an der Datenbank abgelehnt: Benutzer oder Passwort ist falsch.',
            1044, 1049 => 'Die Datenbank wurde nicht gefunden oder der Benutzer darf nicht darauf zugreifen.',
            2002, 2005, 2006 => 'Der Datenbankserver ist nicht erreichbar. Bitte Host und Port prüfen.',
            default => 'Verbindung zur Datenbank fehlgeschlagen (Fehlercode ' . (int) $e->getCode() . ').',
        });
    }
    $schema = schema();
    $existing = $pdo->query('SHOW TABLES')->fetchAll(PDO::FETCH_COLUMN);
    if (array_intersect(array_keys($schema), array_map('strtolower', $existing))) {
        throw new ApiError('In dieser Datenbank gibt es bereits Tabellen dieser Anwendung (bar_…). Sie werden nicht überschrieben. '
            . 'Bitte eine leere Datenbank verwenden oder die Tabellen vorher sichern und entfernen.');
    }
    $created = [];
    $tmp = BAR_CONFIG . '.tmp';
    try {
        foreach ($schema as $table => $sql) {
            $pdo->exec($sql);
            $created[] = $table;
        }
        $run = function (string $sql, array $args) use ($pdo): int {
            $pdo->prepare($sql)->execute($args);
            return (int) $pdo->lastInsertId();
        };
        $pdo->beginTransaction();
        $run('INSERT INTO bar_users (username, password_hash, created_at) VALUES (?,?,?)',
            [$f['admin'], password_hash($password, PASSWORD_DEFAULT), gmdate('Y-m-d H:i:s')]);
        foreach (['bar_name' => $f['bar_name'], 'currency' => $f['currency'], 'threshold' => (string) $threshold] as $k => $v) {
            $run('INSERT INTO bar_settings (k, v) VALUES (?,?)', [$k, $v]);
        }
        if ($f['demo']) {
            // Name, Kategorie, Art, %, ml, Bestand, Mindestbestand, Portionen
            $demo = [
                ['Helles vom Fass', 'Bier', 'volume', 5.0, null, 60, 10, [['0,3 l', 0.3, 300], ['0,5 l', 0.5, 450]]],
                ['Bowle', 'Offen', 'volume', 8.0, null, 10, 2, [['0,25 l', 0.25, 400]]],
                ['Pils Flasche', 'Bier', 'piece', 4.9, 330, 48, 12, [['Flasche', 1, 320]]],
                ['Cola', 'Alkoholfrei', 'piece', 0, 330, 48, 12, [['Flasche', 1, 280]]],
                ['Wasser', 'Alkoholfrei', 'piece', 0, 500, 24, 6, [['Flasche', 1, 220]]],
                ['Erdnüsse', 'Snacks', 'piece', 0, null, 20, 5, [['Tüte', 1, 150]]],
            ];
            foreach ($demo as [$name, $cat, $kind, $abv, $ml, $stock, $min, $variants]) {
                $id = $run('INSERT INTO bar_products (name, category, kind, abv, ml_per_piece, stock, min_stock) VALUES (?,?,?,?,?,?,?)',
                    [$name, $cat, $kind, $abv, $ml, $stock, $min]);
                $run("INSERT INTO bar_stock_movements (product_id, delta, type, note, created_at) VALUES (?,?,'correction','Anfangsbestand',?)",
                    [$id, $stock, gmdate('Y-m-d H:i:s')]);
                foreach ($variants as [$label, $amount, $price]) {
                    $run('INSERT INTO bar_variants (product_id, label, amount, price_cents) VALUES (?,?,?,?)', [$id, $label, $amount, $price]);
                }
            }
        }
        $pdo->commit();
        // config.php entsteht zuletzt und vollständig (temporäre Datei + Umbenennen).
        $config = ['db' => ['host' => $f['db_host'], 'port' => (int) $f['db_port'], 'name' => $f['db_name'], 'user' => $f['db_user'], 'pass' => $dbPass]];
        if (@file_put_contents($tmp, "<?php\nreturn " . var_export($config, true) . ";\n") === false || !@rename($tmp, BAR_CONFIG)) {
            throw new ApiError('config.php konnte nicht geschrieben werden. Bitte Schreibrechte prüfen.');
        }
        @chmod(BAR_CONFIG, 0640);
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        @unlink($tmp);
        foreach (array_reverse($created) as $table) {
            $pdo->exec("DROP TABLE $table");
        }
        if ($e instanceof ApiError) {
            throw $e;
        }
        error_log('bar install: ' . $e);
        throw new ApiError('Die Tabellen konnten nicht angelegt werden. Hat der Datenbankbenutzer das Recht dazu?');
    }
}

if ($_SERVER['REQUEST_METHOD'] === 'POST' && !$problems) {
    foreach ($f as $k => $v) {
        $f[$k] = is_string($_POST[$k] ?? null) ? trim($_POST[$k]) : '';
    }
    $dbPass = (string) ($_POST['db_pass'] ?? '');
    $password = (string) ($_POST['password'] ?? '');
    $threshold = (float) str_replace(',', '.', $f['threshold']);
    foreach (['db_host' => 'DB-Host', 'db_name' => 'DB-Name', 'db_user' => 'DB-Benutzer', 'admin' => 'Admin-Name', 'bar_name' => 'Barname', 'currency' => 'Währung'] as $k => $label) {
        if ($f[$k] === '') {
            $errors[] = "$label fehlt.";
        }
    }
    if (preg_match('/[;=]/', $f['db_host'] . $f['db_name'])) {
        $errors[] = 'DB-Host und DB-Name dürfen kein ; oder = enthalten.';
    }
    if (!ctype_digit($f['db_port']) || (int) $f['db_port'] < 1 || (int) $f['db_port'] > 65535) {
        $errors[] = 'Der DB-Port ist ungültig.';
    }
    if (mb_strlen($f['admin']) > 60 || mb_strlen($f['bar_name']) > 60 || mb_strlen($f['currency']) > 5) {
        $errors[] = 'Admin-Name, Barname (je 60 Zeichen) oder Währung (5 Zeichen) ist zu lang.';
    }
    if (mb_strlen($password) < 8) {
        $errors[] = 'Das Admin-Passwort braucht mindestens 8 Zeichen.';
    }
    if ($password !== (string) ($_POST['password2'] ?? '')) {
        $errors[] = 'Die Passwort-Wiederholung stimmt nicht überein.';
    }
    if ($threshold < 0.1 || $threshold > 5) {
        $errors[] = 'Die Promillewarnschwelle muss zwischen 0,1 und 5 liegen.';
    }
    if (!$errors) {
        ignore_user_abort(true);
        try {
            install($f, $dbPass, $password, $threshold);
            page('<h1>Installation abgeschlossen</h1><p>Bitte jetzt die Datei <strong>install.php vom Server löschen</strong>.</p>'
                . '<p><a class="btn primary" href="index.php">Zur Anmeldung</a></p>');
        } catch (ApiError $e) {
            $errors[] = $e->getMessage();
        }
    }
}

function field(string $name, string $label, string $value = '', string $type = 'text', string $extra = 'required'): string
{
    return '<label>' . h($label) . '<input type="' . $type . '" name="' . $name . '" value="' . h($value) . '" ' . $extra . ' autocapitalize="none"></label>';
}

$html = '<h1>Installation Bar-Kasse</h1>';
foreach (array_merge($problems, $errors) as $e) {
    $html .= '<p class="error" role="alert">' . h($e) . '</p>';
}
if (!$problems) {
    $html .= '<form method="post" action="install.php"><h2>Datenbank</h2>'
        . field('db_host', 'Host (bei Ionos z. B. db123456.hosting-data.io)', $f['db_host'])
        . field('db_port', 'Port', $f['db_port'], 'number')
        . field('db_name', 'Datenbankname', $f['db_name'])
        . field('db_user', 'Benutzer', $f['db_user'])
        . field('db_pass', 'Passwort', '', 'password', 'autocomplete="off"')
        . '<h2>Administrator</h2>'
        . field('admin', 'Name', $f['admin'])
        . field('password', 'Passwort (min. 8 Zeichen)', '', 'password', 'required minlength="8" autocomplete="new-password"')
        . field('password2', 'Passwort wiederholen', '', 'password', 'required autocomplete="new-password"')
        . '<h2>Grundeinstellungen</h2>'
        . field('bar_name', 'Barname', $f['bar_name'])
        . field('currency', 'Währung', $f['currency'])
        . field('threshold', 'Promillewarnschwelle (‰)', $f['threshold'])
        . '<label class="check"><input type="checkbox" name="demo" value="1"' . ($f['demo'] ? ' checked' : '') . '> Beispielartikel anlegen</label>'
        . '<button class="btn primary">Installieren</button></form>';
}
page($html);
