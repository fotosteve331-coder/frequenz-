# Bar-Kasse

Tablet-Kasse mit Bar-Tabs, Lager, Berichten und Promilleschätzung. PHP 8.5 empfohlen (mindestens 8.1), MySQL 5.7/8 oder MariaDB.

## Installation auf Ionos Webspace

1. Im Ionos-Kundencenter eine MySQL/MariaDB-Datenbank anlegen. Host, Datenbankname, Benutzer und Passwort notieren.
2. Für die Domain PHP 8.5 wählen.
3. SSL aktivieren und die Seite nur über `https://` aufrufen (nötig für die Kamera).
4. Den Inhalt dieses Ordners als ZIP hochladen und entpacken (oder per SFTP kopieren), inklusive `.htaccess`.
5. `https://deine-domain.de/ordner/install.php` öffnen und ausfüllen.
6. Danach `install.php` vom Server löschen.

## Hinweise

- Auf dem Tablet "Zum Home-Bildschirm" wählen, dann startet die Kasse im Vollbild.
- `config.php` enthält die Datenbankzugangsdaten; nicht weitergeben. `data/` enthält die Sitzungen.
- Datensicherung über die Datenbank-Sicherung im Kundencenter.
- Die Promillewerte sind nur Schätzungen und taugen nicht zur Beurteilung der Fahrtüchtigkeit.
- Der Barcode-Leser ist ZXing (`assets/vendor/`, Lizenz liegt dabei).
