<?php
declare(strict_types=1);
require __DIR__ . '/lib.php';

security_headers();
header('Content-Type: application/json; charset=utf-8');

function out(array $data, int $status = 200): never
{
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

// ---------- Validierung ----------

function str_in(array $in, string $key, int $max, bool $required = true): string
{
    $v = $in[$key] ?? '';
    if (!is_string($v) || !mb_check_encoding($v, 'UTF-8')) {
        throw new ApiError("Ungültige Eingabe: $key");
    }
    $v = trim($v);
    if ($required && $v === '') {
        throw new ApiError('Bitte alle Pflichtfelder ausfüllen.');
    }
    if (mb_strlen($v) > $max) {
        throw new ApiError("Eingabe zu lang (höchstens $max Zeichen).");
    }
    return $v;
}

function num_in(mixed $v, float $min, float $max, string $label): float
{
    if (is_string($v)) {
        $v = str_replace(',', '.', trim($v));
    }
    if (!is_numeric($v) || !is_finite((float) $v) || (float) $v < $min || (float) $v > $max) {
        throw new ApiError("$label: bitte eine Zahl zwischen $min und $max angeben.");
    }
    return (float) $v;
}

function opt_num(array $in, string $key, float $min, float $max, string $label): ?float
{
    $v = $in[$key] ?? null;
    return ($v === null || $v === '') ? null : num_in($v, $min, $max, $label);
}

function int_in(mixed $v, int $min, int $max, string $label): int
{
    $f = num_in($v, $min, $max, $label);
    if ($f !== floor($f)) {
        throw new ApiError("$label: bitte eine ganze Zahl angeben.");
    }
    return (int) $f;
}

function id_in(array $in, string $key = 'id'): int
{
    return int_in($in[$key] ?? null, 1, 2147483647, 'ID');
}

function payment_in(mixed $v): string
{
    if ($v !== 'cash' && $v !== 'card') {
        throw new ApiError('Unbekannte Zahlungsart.');
    }
    return $v;
}

function now(): string
{
    return gmdate('Y-m-d H:i:s');
}

function iso(?string $v): ?string
{
    return $v === null ? null : str_replace(' ', 'T', $v) . 'Z';
}

function utc_in(mixed $v): string
{
    $t = is_string($v) && preg_match('/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?Z$/', $v) ? strtotime($v) : false;
    if ($t === false) {
        throw new ApiError('Ungültiger Zeitpunkt.');
    }
    return gmdate('Y-m-d H:i:s', $t);
}

// ---------- Lesen ----------

function items_for(array $saleIds): array
{
    if (!$saleIds) {
        return [];
    }
    $marks = implode(',', array_fill(0, count($saleIds), '?'));
    $rows = q("SELECT * FROM bar_sale_items WHERE sale_id IN ($marks) ORDER BY consumed_at, id", $saleIds)->fetchAll();
    return array_map(fn ($r) => [
        'id' => $r['id'], 'sale_id' => $r['sale_id'], 'variant_id' => $r['variant_id'],
        'name' => $r['name'], 'label' => $r['label'], 'price_cents' => $r['price_cents'], 'qty' => $r['qty'],
        'ml' => (float) $r['ml'], 'abv' => (float) $r['abv'], 'consumed_at' => iso($r['consumed_at']),
        'cancelled_at' => iso($r['cancelled_at']), 'cancel_reason' => $r['cancel_reason'],
    ], $rows);
}

function tab_out(array $t): array
{
    return [
        'id' => $t['id'], 'name' => $t['name'], 'sex' => $t['sex'], 'age' => $t['age'],
        'weight_kg' => $t['weight_kg'] === null ? null : (float) $t['weight_kg'],
        'height_cm' => $t['height_cm'] === null ? null : (float) $t['height_cm'],
        'status' => $t['status'], 'opened_at' => iso($t['opened_at']), 'closed_at' => iso($t['closed_at']),
        'payment_method' => $t['payment_method'],
    ];
}

function tab_list(string $where): array
{
    $tabs = [];
    foreach (q("SELECT * FROM bar_tabs WHERE $where LIMIT 200")->fetchAll() as $t) {
        $tabs[$t['id']] = tab_out($t) + ['total_cents' => 0, 'drinks' => []];
    }
    if ($tabs) {
        $marks = implode(',', array_fill(0, count($tabs), '?'));
        $rows = q("SELECT s.tab_id, i.price_cents, i.qty, i.ml, i.abv, i.consumed_at FROM bar_sales s
            JOIN bar_sale_items i ON i.sale_id = s.id WHERE s.tab_id IN ($marks) AND i.cancelled_at IS NULL", array_keys($tabs));
        foreach ($rows as $r) {
            $tabs[$r['tab_id']]['total_cents'] += $r['price_cents'] * $r['qty'];
            if ($r['abv'] > 0 && $r['ml'] > 0) {
                $tabs[$r['tab_id']]['drinks'][] = ['ml' => $r['ml'] * $r['qty'], 'abv' => (float) $r['abv'], 'time' => iso($r['consumed_at'])];
            }
        }
    }
    return array_values($tabs);
}

function state(): array
{
    $products = [];
    foreach (q('SELECT * FROM bar_products ORDER BY category, name') as $p) {
        foreach (['abv', 'stock', 'min_stock'] as $k) {
            $p[$k] = (float) $p[$k];
        }
        $p['ml_per_piece'] = $p['ml_per_piece'] === null ? null : (float) $p['ml_per_piece'];
        $p['variants'] = [];
        $products[$p['id']] = $p;
    }
    foreach (q('SELECT * FROM bar_variants WHERE active = 1 ORDER BY amount, id') as $v) {
        $v['amount'] = (float) $v['amount'];
        $products[$v['product_id']]['variants'][] = $v;
    }
    return [
        'settings' => settings(),
        'products' => array_values($products),
        'tabs' => tab_list("status = 'open' ORDER BY opened_at"),
    ];
}

// ---------- Bestand ----------

function move_stock(int $productId, float $delta, string $type, ?int $itemId = null, ?int $cost = null, string $note = ''): void
{
    $d = number_format($delta, 3, '.', '');
    q('UPDATE bar_products SET stock = stock + ? WHERE id = ?', [$d, $productId]);
    q('INSERT INTO bar_stock_movements (product_id, delta, type, sale_item_id, cost_cents, note, created_at)
       VALUES (?,?,?,?,?,?,?)', [$productId, $d, $type, $itemId, $cost, $note, now()]);
}

function lock_product(int $id): array
{
    $p = q('SELECT * FROM bar_products WHERE id = ? FOR UPDATE', [$id])->fetch();
    if (!$p) {
        throw new ApiError('Artikel nicht gefunden.', 404);
    }
    return $p;
}

function lock_open_tab(int $id): array
{
    $tab = q('SELECT * FROM bar_tabs WHERE id = ? FOR UPDATE', [$id])->fetch();
    if (!$tab) {
        throw new ApiError('Tab nicht gefunden.', 404);
    }
    if ($tab['status'] !== 'open') {
        throw new ApiError('Dieser Tab ist bereits abgeschlossen.', 409);
    }
    return $tab;
}

function tab_total(int $id): int
{
    return (int) q('SELECT COALESCE(SUM(i.price_cents * i.qty), 0) FROM bar_sales s JOIN bar_sale_items i ON i.sale_id = s.id
        WHERE s.tab_id = ? AND i.cancelled_at IS NULL', [$id])->fetchColumn();
}

// ---------- Aktionen ----------

function sale_result(string $requestId): ?array
{
    $sale = q('SELECT * FROM bar_sales WHERE request_id = ?', [$requestId])->fetch();
    if (!$sale) {
        return null;
    }
    $total = 0;
    foreach (items_for([$sale['id']]) as $i) {
        $total += $i['price_cents'] * $i['qty'];
    }
    return ['sale_id' => $sale['id'], 'tab_id' => $sale['tab_id'], 'total_cents' => $total, 'warnings' => []];
}

function checkout(array $in): array
{
    $requestId = str_in($in, 'request_id', 36);
    if (!preg_match('/^[0-9a-f-]{36}$/', $requestId)) {
        throw new ApiError('Ungültige Anfrage-ID.');
    }
    if ($done = sale_result($requestId)) {
        return $done + ['duplicate' => true];
    }
    $mode = $in['mode'] ?? '';
    if ($mode !== 'tab') {
        payment_in($mode);
    }
    if (!is_array($in['items'] ?? null) || !$in['items'] || count($in['items']) > 100) {
        throw new ApiError('Der Warenkorb ist leer oder ungültig.');
    }
    $wanted = [];
    foreach ($in['items'] as $line) {
        $vid = id_in((array) $line, 'variant_id');
        $wanted[$vid] = ($wanted[$vid] ?? 0) + int_in($line['qty'] ?? null, 1, 999, 'Menge');
    }

    try {
        return tx(function () use ($in, $mode, $wanted, $requestId) {
            $tabId = null;
            if ($mode === 'tab') {
                if (!empty($in['tab_id'])) {
                    $tabId = lock_open_tab(id_in($in, 'tab_id'))['id'];
                } else {
                    q('INSERT INTO bar_tabs (name, opened_at) VALUES (?, ?)', [str_in($in, 'new_tab', 80), now()]);
                    $tabId = (int) db()->lastInsertId();
                }
            }
            $marks = implode(',', array_fill(0, count($wanted), '?'));
            $variants = q("SELECT v.*, p.name, p.kind, p.abv, p.ml_per_piece, p.active AS p_active FROM bar_variants v
                JOIN bar_products p ON p.id = v.product_id WHERE v.id IN ($marks)", array_keys($wanted))->fetchAll();
            if (count($variants) !== count($wanted)) {
                throw new ApiError('Ein Artikel im Warenkorb existiert nicht mehr.', 409);
            }
            // feste Sperrreihenfolge gegen Deadlocks
            usort($variants, fn ($a, $b) => [$a['product_id'], $a['id']] <=> [$b['product_id'], $b['id']]);
            $total = 0;
            foreach ($variants as $v) {
                if (!$v['active'] || !$v['p_active']) {
                    throw new ApiError($v['name'] . ' ist nicht mehr verfügbar.', 409);
                }
                $total += $v['price_cents'] * $wanted[$v['id']];
            }
            if (isset($in['expected_total']) && (int) $in['expected_total'] !== $total) {
                throw new ApiError('Preise haben sich geändert. Bitte Summe prüfen und erneut buchen.', 409);
            }
            $now = now();
            $paid = $mode === 'tab' ? null : $mode;
            q('INSERT INTO bar_sales (tab_id, payment, created_at, paid_at, request_id) VALUES (?,?,?,?,?)',
                [$tabId, $paid, $now, $paid ? $now : null, $requestId]);
            $saleId = (int) db()->lastInsertId();
            $warnings = [];
            foreach ($variants as $v) {
                $qty = $wanted[$v['id']];
                lock_product($v['product_id']);
                $ml = $v['kind'] === 'volume' ? $v['amount'] * 1000 : (float) $v['ml_per_piece'] * $v['amount'];
                q('INSERT INTO bar_sale_items (sale_id, variant_id, product_id, name, label, price_cents, amount, ml, abv, qty, consumed_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?)', [$saleId, $v['id'], $v['product_id'], $v['name'], $v['label'],
                    $v['price_cents'], $v['amount'], number_format((float) $ml, 1, '.', ''), $v['abv'], $qty, $now]);
                move_stock($v['product_id'], -$v['amount'] * $qty, 'sale', (int) db()->lastInsertId());
                $left = (float) q('SELECT stock FROM bar_products WHERE id = ?', [$v['product_id']])->fetchColumn();
                if ($left < 0) {
                    $warnings[$v['product_id']] = 'Achtung: Bestand von ' . $v['name'] . ' ist negativ.';
                }
            }
            return ['sale_id' => $saleId, 'tab_id' => $tabId, 'total_cents' => $total, 'warnings' => array_values($warnings)];
        });
    } catch (PDOException $e) {
        // paralleler Doppelklick: die andere Anfrage hat gewonnen
        if (($e->errorInfo[1] ?? 0) === 1062 && ($done = sale_result($requestId))) {
            return $done + ['duplicate' => true];
        }
        throw $e;
    }
}

function item_cancel(array $in): array
{
    $itemId = id_in($in, 'item_id');
    $qty = int_in($in['qty'] ?? null, 1, 999, 'Menge');
    $have = int_in($in['have'] ?? null, 1, 999, 'Menge');
    $reason = str_in($in, 'reason', 200, false);
    $head = q('SELECT s.tab_id FROM bar_sales s JOIN bar_sale_items i ON i.sale_id = s.id WHERE i.id = ?', [$itemId])->fetch();
    if (!$head) {
        throw new ApiError('Position nicht gefunden.', 404);
    }
    return tx(function () use ($itemId, $qty, $have, $reason, $head) {
        if ($head['tab_id']) {
            q('SELECT id FROM bar_tabs WHERE id = ? FOR UPDATE', [$head['tab_id']]);
        }
        $i = q('SELECT * FROM bar_sale_items WHERE id = ? FOR UPDATE', [$itemId])->fetch();
        if ($i['cancelled_at'] !== null || $i['qty'] !== $have || $qty > $i['qty']) {
            throw new ApiError('Die Position wurde inzwischen geändert. Bitte neu laden.', 409);
        }
        lock_product($i['product_id']);
        $now = now();
        $cancelledId = $itemId;
        if ($qty < $i['qty']) {
            q('UPDATE bar_sale_items SET qty = qty - ? WHERE id = ?', [$qty, $itemId]);
            q('INSERT INTO bar_sale_items (sale_id, variant_id, product_id, name, label, price_cents, amount, ml, abv, qty, consumed_at, cancelled_at, cancel_reason)
               SELECT sale_id, variant_id, product_id, name, label, price_cents, amount, ml, abv, ?, consumed_at, ?, ? FROM bar_sale_items WHERE id = ?',
                [$qty, $now, $reason, $itemId]);
            $cancelledId = (int) db()->lastInsertId();
        } else {
            q('UPDATE bar_sale_items SET cancelled_at = ?, cancel_reason = ? WHERE id = ?', [$now, $reason, $itemId]);
        }
        move_stock($i['product_id'], $i['amount'] * $qty, 'cancel', $cancelledId, null, $reason);
        $paid = q('SELECT payment FROM bar_sales WHERE id = ?', [$i['sale_id']])->fetchColumn();
        return ['refund_cents' => $paid ? $i['price_cents'] * $qty : 0, 'payment' => $paid];
    });
}

function tab_save(array $in): array
{
    $sex = $in['sex'] ?? null;
    $age = opt_num($in, 'age', 1, 120, 'Alter');
    $data = [
        str_in($in, 'name', 80),
        $sex === 'm' || $sex === 'f' ? $sex : null,
        $age === null ? null : (int) $age,
        opt_num($in, 'weight_kg', 20, 300, 'Gewicht (kg)'),
        opt_num($in, 'height_cm', 80, 250, 'Größe (cm)'),
    ];
    if (empty($in['id'])) {
        q('INSERT INTO bar_tabs (name, sex, age, weight_kg, height_cm, opened_at) VALUES (?,?,?,?,?,?)', [...$data, now()]);
        return ['id' => (int) db()->lastInsertId()];
    }
    $id = id_in($in);
    // Personendaten dürfen auch nach dem Bezahlen korrigiert werden (keine Buchung).
    q('UPDATE bar_tabs SET name = ?, sex = ?, age = ?, weight_kg = ?, height_cm = ? WHERE id = ?', [...$data, $id]);
    return ['id' => $id];
}

function tab_finish(array $in, bool $pay): array
{
    $id = id_in($in);
    $method = $pay ? payment_in($in['payment'] ?? null) : null;
    return tx(function () use ($in, $id, $method, $pay) {
        lock_open_tab($id);
        $total = tab_total($id);
        if (!$pay) {
            if ($total !== 0) {
                throw new ApiError('Der Tab ist nicht leer und muss bezahlt werden.', 409);
            }
            q("UPDATE bar_tabs SET status = 'cancelled', closed_at = ? WHERE id = ?", [now(), $id]);
            return [];
        }
        if ((int) ($in['expected_total'] ?? -1) !== $total) {
            throw new ApiError('Die Tab-Summe hat sich geändert. Bitte erneut prüfen.', 409);
        }
        $now = now();
        q('UPDATE bar_sales SET payment = ?, paid_at = ? WHERE tab_id = ? AND payment IS NULL', [$method, $now, $id]);
        q("UPDATE bar_tabs SET status = 'paid', payment_method = ?, closed_at = ? WHERE id = ?", [$method, $now, $id]);
        return ['total_cents' => $total];
    });
}

function item_time(array $in): array
{
    $id = id_in($in, 'item_id');
    $time = utc_in($in['consumed_at'] ?? null);
    if (strtotime($time) > time() + 300 || strtotime($time) < time() - 366 * 86400) {
        throw new ApiError('Die Konsumzeit darf nicht in der Zukunft liegen.');
    }
    q('UPDATE bar_sale_items SET consumed_at = ? WHERE id = ?', [$time, $id]);
    return [];
}

function product_save(array $in): array
{
    $kind = $in['kind'] ?? '';
    if ($kind !== 'piece' && $kind !== 'volume') {
        throw new ApiError('Bitte die Artikelart wählen.');
    }
    $data = [
        str_in($in, 'name', 100),
        str_in($in, 'category', 60, false),
        $kind,
        num_in($in['abv'] ?? 0, 0, 96, 'Alkoholgehalt'),
        $kind === 'piece' ? opt_num($in, 'ml_per_piece', 1, 100000, 'Inhalt in ml') : null,
        num_in($in['min_stock'] ?? 0, 0, 1000000, 'Mindestbestand'),
        empty($in['active']) ? 0 : 1,
    ];
    if ($kind === 'piece' && $data[3] > 0 && $data[4] === null) {
        throw new ApiError('Für alkoholische Stückartikel bitte den Inhalt in ml angeben.');
    }
    $variants = [];
    $codes = [];
    foreach (is_array($in['variants'] ?? null) ? $in['variants'] : [] as $v) {
        $v = (array) $v;
        $code = str_in($v, 'barcode', 64, false);
        if ($code !== '') {
            if (isset($codes[$code])) {
                throw new ApiError('Ein Barcode ist doppelt eingetragen.');
            }
            $codes[$code] = true;
        }
        $variants[] = [
            'id' => empty($v['id']) ? null : id_in($v),
            'row' => [str_in($v, 'label', 40), num_in($v['amount'] ?? null, 0.001, 10000, 'Abzug vom Bestand'),
                int_in($v['price_cents'] ?? null, 0, 10000000, 'Preis (Cent)'), $code === '' ? null : $code],
        ];
    }
    if (!$variants) {
        throw new ApiError('Mindestens eine Portion mit Preis ist nötig.');
    }
    $initial = empty($in['id']) ? opt_num($in, 'initial_stock', -1000000, 1000000, 'Anfangsbestand') : null;

    try {
        return tx(function () use ($in, $data, $variants, $kind, $initial) {
            if (empty($in['id'])) {
                q('INSERT INTO bar_products (name, category, kind, abv, ml_per_piece, min_stock, active) VALUES (?,?,?,?,?,?,?)', $data);
                $id = (int) db()->lastInsertId();
                if ($initial) {
                    move_stock($id, $initial, 'correction', null, null, 'Anfangsbestand');
                }
            } else {
                $id = id_in($in);
                if (lock_product($id)['kind'] !== $kind && q('SELECT 1 FROM bar_stock_movements WHERE product_id = ? LIMIT 1', [$id])->fetch()) {
                    throw new ApiError('Die Artikelart kann nach Bestandsbewegungen nicht mehr geändert werden.');
                }
                q('UPDATE bar_products SET name=?, category=?, kind=?, abv=?, ml_per_piece=?, min_stock=?, active=? WHERE id=?', [...$data, $id]);
            }
            // Erst alle Codes lösen, damit Codes zwischen Portionen wandern können.
            q('UPDATE bar_variants SET active = 0, barcode = NULL WHERE product_id = ?', [$id]);
            foreach ($variants as $v) {
                if ($v['id']) {
                    q('UPDATE bar_variants SET label=?, amount=?, price_cents=?, barcode=?, active=1 WHERE id=? AND product_id=?', [...$v['row'], $v['id'], $id]);
                } else {
                    q('INSERT INTO bar_variants (label, amount, price_cents, barcode, product_id) VALUES (?,?,?,?,?)', [...$v['row'], $id]);
                }
            }
            return ['id' => $id];
        });
    } catch (PDOException $e) {
        if (($e->errorInfo[1] ?? 0) === 1062) {
            throw new ApiError('Dieser Barcode ist bereits einem anderen Artikel zugeordnet.', 409);
        }
        throw $e;
    }
}

function receive(array $in): array
{
    $id = id_in($in, 'product_id');
    $qty = num_in($in['qty'] ?? null, 0.001, 1000000, 'Menge');
    $cost = opt_num($in, 'cost_cents', 0, 1000000000, 'Einkaufspreis');
    $note = str_in($in, 'note', 200, false);
    tx(function () use ($id, $qty, $cost, $note) {
        lock_product($id);
        move_stock($id, $qty, 'purchase', null, $cost === null ? null : (int) $cost, $note);
    });
    return [];
}

function correct(array $in): array
{
    $id = id_in($in, 'product_id');
    $counted = num_in($in['counted'] ?? null, 0, 1000000, 'Gezählter Bestand');
    $note = str_in($in, 'note', 200, false);
    tx(function () use ($id, $counted, $note) {
        $delta = round($counted - (float) lock_product($id)['stock'], 3);
        if ($delta != 0) {
            move_stock($id, $delta, 'correction', null, null, $note);
        }
    });
    return [];
}

function save_settings(array $in): array
{
    $values = [
        'bar_name' => str_in($in, 'bar_name', 60),
        'currency' => str_in($in, 'currency', 5),
        'threshold' => (string) num_in($in['threshold'] ?? null, 0.1, 5, 'Promillewarnschwelle'),
    ];
    foreach ($values as $k => $v) {
        q('REPLACE INTO bar_settings (k, v) VALUES (?, ?)', [$k, $v]);
    }
    return [];
}

function change_password(array $in): array
{
    $old = (string) ($in['old'] ?? '');
    $new = (string) ($in['new'] ?? '');
    $hash = q('SELECT password_hash FROM bar_users WHERE id = ?', [$_SESSION['user_id']])->fetchColumn();
    if (!password_verify($old, (string) $hash)) {
        throw new ApiError('Das aktuelle Passwort ist falsch.');
    }
    if (mb_strlen($new) < 8) {
        throw new ApiError('Das neue Passwort braucht mindestens 8 Zeichen.');
    }
    q('UPDATE bar_users SET password_hash = ? WHERE id = ?', [password_hash($new, PASSWORD_DEFAULT), $_SESSION['user_id']]);
    session_regenerate_id(true);
    return [];
}

function login(array $in): array
{
    $ip = substr((string) ($_SERVER['REMOTE_ADDR'] ?? ''), 0, 45);
    $since = gmdate('Y-m-d H:i:s', time() - 900);
    q('DELETE FROM bar_login_attempts WHERE created_at < ?', [$since]);
    // Versuch zuerst zählen, damit parallele Anfragen die Bremse nicht umgehen.
    q('INSERT INTO bar_login_attempts (ip, created_at) VALUES (?, ?)', [$ip, now()]);
    $attempt = (int) db()->lastInsertId();
    $count = (int) q('SELECT COUNT(*) FROM bar_login_attempts WHERE ip = ? AND id <= ?', [$ip, $attempt])->fetchColumn();
    if ($count > 5) {
        q('DELETE FROM bar_login_attempts WHERE id = ?', [$attempt]);
        throw new ApiError('Zu viele Fehlversuche. Bitte in 15 Minuten erneut versuchen.', 429);
    }
    $user = q('SELECT * FROM bar_users WHERE username = ?', [str_in($in, 'username', 60)])->fetch();
    $password = (string) ($in['password'] ?? '');
    if (!$user || !password_verify($password, $user['password_hash'])) {
        throw new ApiError('Name oder Passwort falsch.', 403);
    }
    q('DELETE FROM bar_login_attempts WHERE ip = ?', [$ip]);
    session_regenerate_id(true);
    $_SESSION = ['user_id' => $user['id'], 'csrf' => bin2hex(random_bytes(32))];
    return ['auth' => true, 'csrf' => $_SESSION['csrf']];
}

// ---------- Verteiler ----------

try {
    if (!is_file(BAR_CONFIG)) {
        throw new ApiError('Die Anwendung ist noch nicht installiert.', 503);
    }
    start_session();
    $action = is_string($_GET['a'] ?? null) ? $_GET['a'] : '';
    $auth = !empty($_SESSION['user_id']);

    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        if (!hash_equals($_SESSION['csrf'], (string) ($_SERVER['HTTP_X_CSRF_TOKEN'] ?? ''))) {
            // abgelaufene Sitzung soll als 401 ankommen, nicht als CSRF-Fehler
            throw new ApiError($auth || $action === 'login' ? 'Sicherheits-Token ungültig. Bitte neu laden.' : 'Bitte neu anmelden.',
                $auth || $action === 'login' ? 403 : 401);
        }
        $in = json_decode((string) file_get_contents('php://input', false, null, 0, 200000), true);
        if (!is_array($in)) {
            throw new ApiError('Ungültige Anfrage.');
        }
        if ($action === 'login') {
            out(login($in));
        }
        if (!$auth) {
            throw new ApiError('Bitte neu anmelden.', 401);
        }
        out(match ($action) {
            'logout' => (function () {
                $_SESSION = [];
                session_destroy();
                return [];
            })(),
            'checkout' => checkout($in),
            'item_cancel' => item_cancel($in),
            'item_time' => item_time($in),
            'tab_save' => tab_save($in),
            'tab_pay' => tab_finish($in, true),
            'tab_close' => tab_finish($in, false),
            'product_save' => product_save($in),
            'receive' => receive($in),
            'correct' => correct($in),
            'settings' => save_settings($in),
            'password' => change_password($in),
            default => throw new ApiError('Unbekannte Aktion.', 404),
        });
    }

    if ($action === 'session') {
        out(['auth' => $auth, 'csrf' => $_SESSION['csrf']]);
    }
    if (!$auth) {
        throw new ApiError('Bitte neu anmelden.', 401);
    }
    session_write_close();

    if ($action === 'state') {
        out(state());
    }
    if ($action === 'tabs_paid') {
        out(['tabs' => tab_list("status <> 'open' ORDER BY closed_at DESC")]);
    }
    if ($action === 'tab') {
        $tab = q('SELECT * FROM bar_tabs WHERE id = ?', [id_in($_GET)])->fetch();
        if (!$tab) {
            throw new ApiError('Tab nicht gefunden.', 404);
        }
        $sales = q('SELECT id FROM bar_sales WHERE tab_id = ?', [$tab['id']])->fetchAll(PDO::FETCH_COLUMN);
        out(['tab' => tab_out($tab), 'items' => items_for($sales)]);
    }
    if ($action === 'recent') {
        $sales = q('SELECT s.id, s.payment, s.created_at, s.tab_id, t.name AS tab_name FROM bar_sales s
            LEFT JOIN bar_tabs t ON t.id = s.tab_id ORDER BY s.id DESC LIMIT 40')->fetchAll();
        $items = items_for(array_column($sales, 'id'));
        foreach ($sales as &$s) {
            $s['created_at'] = iso($s['created_at']);
            $s['items'] = array_values(array_filter($items, fn ($i) => $i['sale_id'] === $s['id']));
        }
        out(['sales' => $sales]);
    }
    if ($action === 'report') {
        $from = utc_in($_GET['from'] ?? null);
        $to = utc_in($_GET['to'] ?? null);
        if (strtotime($to) - strtotime($from) > 367 * 86400 || $to <= $from) {
            throw new ApiError('Bitte einen Zeitraum von höchstens einem Jahr wählen.');
        }
        $rows = q('SELECT s.id AS sale_id, s.created_at, s.paid_at, s.payment, t.name AS tab_name, i.name, i.label, i.qty,
                i.price_cents, i.cancelled_at, i.cancel_reason
            FROM bar_sales s JOIN bar_sale_items i ON i.sale_id = s.id LEFT JOIN bar_tabs t ON t.id = s.tab_id
            WHERE (s.created_at >= ? AND s.created_at < ?) OR (s.paid_at >= ? AND s.paid_at < ?)
            ORDER BY s.created_at, i.id', [$from, $to, $from, $to])->fetchAll();
        foreach ($rows as &$r) {
            foreach (['created_at', 'paid_at', 'cancelled_at'] as $k) {
                $r[$k] = iso($r[$k]);
            }
        }
        $open = (int) q("SELECT COALESCE(SUM(i.price_cents * i.qty), 0) FROM bar_tabs t JOIN bar_sales s ON s.tab_id = t.id
            JOIN bar_sale_items i ON i.sale_id = s.id WHERE t.status = 'open' AND i.cancelled_at IS NULL")->fetchColumn();
        out(['lines' => $rows, 'open_cents' => $open]);
    }
    if ($action === 'movements') {
        $rows = q('SELECT delta, type, cost_cents, note, created_at FROM bar_stock_movements WHERE product_id = ?
            ORDER BY id DESC LIMIT 100', [id_in($_GET)])->fetchAll();
        foreach ($rows as &$r) {
            $r['delta'] = (float) $r['delta'];
            $r['created_at'] = iso($r['created_at']);
        }
        out(['movements' => $rows]);
    }
    throw new ApiError('Unbekannte Aktion.', 404);
} catch (ApiError $e) {
    out(['error' => $e->getMessage()], $e->status);
} catch (Throwable $e) {
    error_log('bar api: ' . $e);
    out(['error' => 'Serverfehler. Bitte erneut versuchen.'], 500);
}
