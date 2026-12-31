# Blank для Windows

Аналог Apple Notes: ядро на Rust (`src/`), интерфейс на WebView2 (`ui/`), редактор TipTap.

- Сборка под Windows из Linux: `installer/release.sh` (см. `env.sh`).
  На самой Windows: в папке `ui` выполните `npm ci`, затем `build.sh` (нужен Node.js), после этого `cargo build --release`
  и положить `WebView2Loader.dll` рядом с exe.
- Тесты ядра: `cargo test`.
- Языки: надписи в коде русские и служат ключами словаря `ui/src/en.js`; системные окна переведены в `src/win.rs`.
  Новую русскую надпись оборачивайте в `L(...)` и добавляйте в словарь.
- Сноски — пометка `footnote` в `ui/src/editor.js` и `footnote.js`; меню по правой кнопке — `textmenu.js`; перетаскивание
  фрагмента между заметками — `textdrag.js` (своё, не системное: иначе не работает колесо мыши).
- Экспорт и импорт: тексты и части документов Word готовят `ui/src/export.js` и `docx.js`, архив пишет `src/export.rs`;
  разбор импортируемого (в том числе ZIP) — `ui/src/import.js`.
- Резервные копии и восстановление: `src/backup.rs`, `ui/src/backup.js`. Одна копия в день в `Документы\Blank Backup`
  (папку можно сменить, она записана в `%APPDATA%\Blank\backup.txt`); прежняя удаляется только после проверки новой.
- Трей и автозапуск: `src/win.rs`, `src/winsys.rs` (параметры запуска `--tray` и `--quit`).
- Предпросмотр ссылок: `src/preview.rs` (ureq + системный TLS). В сеть приложение выходит только за страницей,
  ссылку на которую пользователь сам добавил или попросил обновить, за курсами валют и на Яндекс Диск.
- Яндекс Диск: `src/yadisk.rs` и `ui/src/disk.js`. OAuth с PKCE (секрета приложения нет), права только
  `cloud_api:disk.read`, Redirect URI `http://localhost:47813/` и `https://oauth.yandex.ru/verification_code`.
  Ключ доступа лежит в `%APPDATA%\Blank\yandex.key` под DPAPI.
- Пересчёт валют: `ui/src/currency.js` и `math.js`, курсы — `src/rates.rs` (ExchangeRate-API, запасной источник — Банк России).
- Лицензии библиотек для окна «О программе» собирает `ui/licenses.mjs` из самой сборки (нужен `cargo`).
- Данные: `%APPDATA%\Blank\data` (по файлу на заметку, вложения в `assets`).
- Шифрование (по желанию): XChaCha20-Poly1305 (`src/vault.rs`), ключ на этом компьютере защищён DPAPI. Без пароля
  хранилище на другом компьютере не открыть; восстановить пароль нельзя.
- Windows Hello, быстрая заметка (отдельное окно) и перехват PrtScn / Win+Shift+S: `src/win.rs`, `src/winsys.rs`.
  На этих службах Windows вне самой Windows проверяется только сборка.
