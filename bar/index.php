<?php
declare(strict_types=1);
require __DIR__ . '/lib.php';

if (!is_file(BAR_CONFIG)) {
    header('Location: install.php');
    exit;
}
security_headers();
start_session();
?>
<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="theme-color" content="#14171c">
<title>Bar-Kasse</title>
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" href="assets/icon-192.png">
<link rel="apple-touch-icon" href="assets/icon-192.png">
<link rel="stylesheet" href="assets/app.css">
</head>
<body>
<main id="login" class="center" hidden>
  <form id="login-form" class="card" autocomplete="on">
    <h1>Anmelden</h1>
    <label>Name<input name="username" autocomplete="username" required autocapitalize="none"></label>
    <label>Passwort<input name="password" type="password" autocomplete="current-password" required></label>
    <p class="error" id="login-error" role="alert"></p>
    <button class="btn primary">Anmelden</button>
  </form>
</main>
<div id="app" hidden>
  <nav id="nav">
    <button data-view="kasse">Kasse</button>
    <button data-view="tabs">Tabs</button>
    <button data-view="lager">Lager</button>
    <button data-view="berichte">Berichte</button>
    <button data-view="einstellungen">Einstellungen</button>
    <button id="fs-button" class="fs">Vollbild</button>
  </nav>
  <main id="view"></main>
</div>
<div id="toasts" aria-live="polite"></div>
<noscript><p class="center">Bitte JavaScript aktivieren.</p></noscript>
<script src="assets/vendor/zxing-browser.min.js"></script>
<script src="assets/bac.js"></script>
<script src="assets/charts.js"></script>
<script src="assets/app.js"></script>
</body>
</html>
