<?php
declare(strict_types=1);

// Gemeinsame Basis: Konfiguration, DB, Session, Header, Helfer.

date_default_timezone_set('UTC');
ini_set('display_errors', '0');

const BAR_DIR = __DIR__;
const BAR_CONFIG = __DIR__ . '/config.php';
const SESSION_TTL = 43200;

class ApiError extends Exception
{
    public function __construct(string $message, public int $status = 400)
    {
        parent::__construct($message);
    }
}

function security_headers(): void
{
    header("Content-Security-Policy: default-src 'self'; img-src 'self' data:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    header('X-Content-Type-Options: nosniff');
    header('X-Frame-Options: DENY');
    header('Referrer-Policy: no-referrer');
    header('Permissions-Policy: camera=(self), microphone=(), geolocation=()');
    header('Cache-Control: no-store');
}

function h(string $s): string
{
    return htmlspecialchars($s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

function is_https(): bool
{
    return (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
        || ($_SERVER['SERVER_PORT'] ?? '') === '443'
        || ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https';
}

function connect(array $c): PDO
{
    $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $c['host'], $c['port'], $c['name']);
    $pdo = new PDO($dsn, $c['user'], $c['pass'], [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
        PDO::ATTR_TIMEOUT => 8,
    ]);
    $pdo->exec("SET time_zone = '+00:00'");
    return $pdo;
}

function db(): PDO
{
    static $pdo = null;
    if ($pdo === null) {
        $config = require BAR_CONFIG;
        $pdo = connect($config['db']);
    }
    return $pdo;
}

function q(string $sql, array $args = []): PDOStatement
{
    $st = db()->prepare($sql);
    $st->execute($args);
    return $st;
}

/** Transaktion; bei Deadlock bis zu zwei Wiederholungen. */
function tx(callable $fn): mixed
{
    for ($try = 1; ; $try++) {
        db()->beginTransaction();
        try {
            $result = $fn();
            db()->commit();
            return $result;
        } catch (Throwable $e) {
            if (db()->inTransaction()) {
                db()->rollBack();
            }
            if ($e instanceof PDOException && ($e->errorInfo[1] ?? 0) === 1213 && $try < 3) {
                continue;
            }
            throw $e;
        }
    }
}

function start_session(): void
{
    $path = rtrim(str_replace('\\', '/', dirname($_SERVER['SCRIPT_NAME'] ?? '/')), '/') . '/';
    // Eigener Speicherort, damit die Aufräumregeln des Hosters die 12 h nicht verkürzen.
    $dir = BAR_DIR . '/data/sessions';
    if (!is_dir($dir) && @mkdir($dir, 0700, true)) {
        @file_put_contents(BAR_DIR . '/data/.htaccess', "Require all denied\n");
    }
    if (is_dir($dir) && is_writable($dir)) {
        ini_set('session.save_handler', 'files');
        ini_set('session.save_path', $dir);
        ini_set('session.gc_probability', '1');
        ini_set('session.gc_divisor', '100');
    }
    ini_set('session.gc_maxlifetime', (string) SESSION_TTL);
    ini_set('session.use_strict_mode', '1');
    session_name('bar_sess');
    $cookie = ['path' => $path, 'httponly' => true, 'samesite' => 'Lax', 'secure' => is_https()];
    session_set_cookie_params(['lifetime' => SESSION_TTL] + $cookie);
    session_start();
    // Laufzeit verlängert sich bei jeder Nutzung.
    if (isset($_COOKIE['bar_sess']) && !empty($_SESSION['user_id'])) {
        setcookie('bar_sess', session_id(), ['expires' => time() + SESSION_TTL] + $cookie);
    }
    $_SESSION['csrf'] ??= bin2hex(random_bytes(32));
}

function settings(): array
{
    return q('SELECT k, v FROM bar_settings')->fetchAll(PDO::FETCH_KEY_PAIR);
}

function schema(): array
{
    $end = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';
    $tables = [
        'bar_users' => 'id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, username VARCHAR(60) NOT NULL UNIQUE,
            password_hash VARCHAR(255) NOT NULL, created_at DATETIME NOT NULL',
        'bar_settings' => 'k VARCHAR(40) PRIMARY KEY, v VARCHAR(255) NOT NULL',
        'bar_login_attempts' => 'id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, ip VARCHAR(45) NOT NULL,
            created_at DATETIME NOT NULL, KEY (ip, created_at)',
        'bar_products' => "id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(100) NOT NULL,
            category VARCHAR(60) NOT NULL DEFAULT '', kind ENUM('piece','volume') NOT NULL,
            abv DECIMAL(5,2) NOT NULL DEFAULT 0, ml_per_piece DECIMAL(10,1) NULL,
            stock DECIMAL(12,3) NOT NULL DEFAULT 0, min_stock DECIMAL(12,3) NOT NULL DEFAULT 0,
            active TINYINT NOT NULL DEFAULT 1",
        'bar_variants' => 'id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, product_id INT UNSIGNED NOT NULL,
            label VARCHAR(40) NOT NULL, amount DECIMAL(12,3) NOT NULL, price_cents INT NOT NULL,
            barcode VARCHAR(64) NULL UNIQUE, active TINYINT NOT NULL DEFAULT 1,
            FOREIGN KEY (product_id) REFERENCES bar_products(id)',
        'bar_tabs' => "id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(80) NOT NULL,
            sex ENUM('m','f') NULL, age SMALLINT NULL, weight_kg DECIMAL(5,1) NULL, height_cm DECIMAL(5,1) NULL,
            status ENUM('open','paid','cancelled') NOT NULL DEFAULT 'open', opened_at DATETIME NOT NULL,
            closed_at DATETIME NULL, payment_method ENUM('cash','card') NULL, KEY (status)",
        'bar_sales' => "id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, tab_id INT UNSIGNED NULL,
            payment ENUM('cash','card') NULL, created_at DATETIME NOT NULL, paid_at DATETIME NULL,
            request_id CHAR(36) NOT NULL UNIQUE, KEY (created_at), KEY (paid_at),
            FOREIGN KEY (tab_id) REFERENCES bar_tabs(id)",
        'bar_sale_items' => 'id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, sale_id INT UNSIGNED NOT NULL,
            variant_id INT UNSIGNED NOT NULL, product_id INT UNSIGNED NOT NULL, name VARCHAR(100) NOT NULL,
            label VARCHAR(40) NOT NULL, price_cents INT NOT NULL, amount DECIMAL(12,3) NOT NULL,
            ml DECIMAL(10,1) NOT NULL, abv DECIMAL(5,2) NOT NULL, qty INT NOT NULL, consumed_at DATETIME NOT NULL,
            cancelled_at DATETIME NULL, cancel_reason VARCHAR(200) NULL,
            FOREIGN KEY (sale_id) REFERENCES bar_sales(id)',
        'bar_stock_movements' => "id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, product_id INT UNSIGNED NOT NULL,
            delta DECIMAL(12,3) NOT NULL, type ENUM('purchase','sale','cancel','correction') NOT NULL,
            sale_item_id INT UNSIGNED NULL, cost_cents INT NULL, note VARCHAR(200) NOT NULL DEFAULT '',
            created_at DATETIME NOT NULL, KEY (product_id, id),
            FOREIGN KEY (product_id) REFERENCES bar_products(id)",
    ];
    $sql = [];
    foreach ($tables as $name => $columns) {
        $sql[$name] = "CREATE TABLE $name ($columns)$end";
    }
    return $sql;
}
