//! Окна Windows: WebView2, системные диалоги, горячая клавиша, открытие файлов.

use crate::{
    api, backup, export, preview, rates, yadisk,
    store::{self, Store},
    winsys,
};
use global_hotkey::{hotkey::HotKey, GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
use serde_json::{json, Value};
use std::{
    borrow::Cow,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tao::{
    dpi::{LogicalSize, PhysicalPosition, PhysicalSize},
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, DeviceEventFilter, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget},
    platform::windows::{IconExtWindows, WindowBuilderExtWindows, WindowExtWindows},
    window::{Icon, Theme, Window, WindowBuilder},
};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_ALREADY_EXISTS, HWND, POINT},
    Graphics::Dwm::DwmSetWindowAttribute,
    System::Threading::CreateMutexW,
    UI::{Shell::ShellExecuteW, WindowsAndMessaging::*},
};
use tray_icon::{
    menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem},
    MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent,
};
use wry::{
    MemoryUsageLevel, WebViewExtWindows,
    http::{Request, Response},
    NewWindowResponse, PermissionKind, PermissionResponse, RequestAsyncResponder, WebContext,
    WebView, WebViewBuilder, WebViewBuilderExtWindows,
};

const CLASS: &str = "BlankMainWindow";
const ORIGIN: &str = "https://app.localhost/";

enum UserEvent {
    Os {
        op: String,
        query: String,
        body: Vec<u8>,
        responder: RequestAsyncResponder,
    },
    DataDir(Option<PathBuf>, RequestAsyncResponder),
    HotKey,
    Capture(&'static str),
    /// Пункт меню значка в трее или щелчок по нему; сюда же приходят сигналы второго запуска.
    Tray(String),
}

struct Dirs {
    config: PathBuf,
    cache: PathBuf,
    temp: PathBuf,
}

fn wide(s: impl AsRef<std::ffi::OsStr>) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    s.as_ref().encode_wide().chain([0]).collect()
}

fn message_box(text: &str, flags: MESSAGEBOX_STYLE) -> MESSAGEBOX_RESULT {
    unsafe { MessageBoxW(std::ptr::null_mut(), wide(text).as_ptr(), wide("Blank").as_ptr(), flags) }
}

fn fatal(text: &str) -> ! {
    message_box(text, MB_OK | MB_ICONERROR);
    std::process::exit(1)
}

/// Открывает файл, папку или ссылку программой по умолчанию.
fn shell_open(target: impl AsRef<std::ffi::OsStr>) -> bool {
    let r = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            wide("open").as_ptr(),
            wide(target).as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    r as usize > 32
}

const SHOW_EVENT: &str = "Local\\BlankShow";
const QUIT_EVENT: &str = "Local\\BlankQuit";

/// Уже запущена ли программа. Дескриптор остаётся открытым до конца процесса.
fn already_running() -> bool {
    unsafe {
        let handle = CreateMutexW(std::ptr::null(), 0, wide("Local\\BlankSingleInstance").as_ptr());
        !handle.is_null() && GetLastError() == ERROR_ALREADY_EXISTS
    }
}

/// Второй запуск просит уже открытую программу показать окно (или, по --quit, выйти).
fn wake_running(quit: bool) {
    unsafe { AllowSetForegroundWindow(ASFW_ANY) };
    if winsys::signal(if quit { QUIT_EVENT } else { SHOW_EVENT }) || quit {
        return;
    }
    // Старая версия сигналов не слушает: поднимаем её окно сами.
    unsafe {
        let hwnd = FindWindowW(wide(CLASS).as_ptr(), std::ptr::null());
        if !hwnd.is_null() {
            ShowWindow(hwnd, if IsIconic(hwnd) != 0 { SW_RESTORE } else { SW_SHOW });
            SetForegroundWindow(hwnd);
        }
    }
}

/// Значок в трее с меню. Щелчок левой кнопкой открывает окно.
fn tray_icon(english: bool) -> Option<TrayIcon> {
    let pick = |ru, en| store::pick(english, ru, en);
    let item = |id: &str, text: &str| MenuItem::with_id(id, text, true, None);
    let menu = Menu::with_items(&[
        &item("open", pick("Открыть Blank", "Open Blank")),
        &item("new", pick("Новая заметка", "New note")),
        &item("quick", pick("Быстрая заметка", "Quick note")),
        &PredefinedMenuItem::separator(),
        &item("quit", pick("Выход", "Quit")),
    ])
    .ok()?;
    TrayIconBuilder::new()
        .with_menu(Box::new(menu))
        .with_menu_on_left_click(false)
        .with_tooltip("Blank")
        .with_icon(tray_icon::Icon::from_resource(1, None).ok()?)
        .build()
        .ok()
}

fn dirs() -> Dirs {
    let var = |name: &str| std::env::var_os(name).map(PathBuf::from);
    let temp = std::env::temp_dir();
    let config = data_home(&var("APPDATA").unwrap_or_else(|| temp.clone()));
    let cache = var("LOCALAPPDATA").unwrap_or_else(|| temp.clone()).join("Blank");
    Dirs {
        config,
        cache,
        temp: temp.join("Blank-open"),
    }
}

/// Версия 1.0 называлась «Заметки»: переносим её папку вместе с заметками.
/// Если перенести не удалось (старая программа ещё открыта), работаем в прежней.
fn data_home(roaming: &Path) -> PathBuf {
    let config = roaming.join("Blank");
    let old = roaming.join("Zametki");
    if !config.exists() && old.is_dir() && fs::rename(&old, &config).is_err() {
        return old;
    }
    config
}

fn open_store(dirs: &Dirs) -> Store {
    let default = dirs.config.join("data");
    let pointer = dirs.config.join("location.txt");
    let mut dir = default.clone();
    if let Some(custom) = fs::read_to_string(&pointer).ok().map(|s| PathBuf::from(s.trim())) {
        if custom.join("notes").is_dir() {
            dir = custom;
        } else if !custom.as_os_str().is_empty() {
            // Не создаём молча пустое хранилище: заметки могут быть на отключённом диске.
            // Настройки лежат в той самой недоступной папке, поэтому язык берётся у системы.
            let text = if store::system_english() {
                format!(
                    "The notes folder is unavailable:\n{}\n\nOpen the default folder instead?\n\
                     “No” closes the app so you can connect the drive or wait for sync.",
                    custom.display()
                )
            } else {
                format!(
                    "Папка с заметками недоступна:\n{}\n\nОткрыть стандартную папку вместо неё?\n\
                     «Нет» — закрыть программу, подключить диск или дождаться синхронизации.",
                    custom.display()
                )
            };
            if message_box(&text, MB_YESNO | MB_ICONWARNING) != IDYES {
                std::process::exit(0);
            }
            let _ = fs::remove_file(&pointer);
        }
    }
    let mut store = Store::open(dir).unwrap_or_else(|e| fatal(&e));
    winsys::unseal(&mut store, &dirs.config);
    store
}

fn to_response(r: api::Reply) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(r.status)
        .header("Content-Type", r.mime)
        .header("Content-Security-Policy", api::CSP)
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(Cow::Owned(r.body))
        .expect("корректный ответ")
}

fn answer(responder: RequestAsyncResponder, result: Result<Value, String>) {
    responder.respond(to_response(api::json_reply(result)));
}

// ---------- вид окна ----------

fn colorref(hex: &str) -> Option<u32> {
    let v = u32::from_str_radix(hex.strip_prefix('#')?, 16).ok()?;
    (hex.len() == 7).then_some((v >> 16) | (v & 0xff00) | ((v & 0xff) << 16))
}

fn dwm(window: &Window, attribute: u32, value: u32) {
    unsafe {
        DwmSetWindowAttribute(
            window.hwnd() as HWND,
            attribute as _,
            &value as *const u32 as *const _,
            4,
        );
    }
}

fn apply_theme(window: &Window, dark: bool, bg: &str, fg: &str) {
    dwm(window, 20, dark as u32); // тёмный заголовок (Windows 10 2004+)
    if let Some(c) = colorref(bg) {
        dwm(window, 35, c); // цвет заголовка (Windows 11)
        dwm(window, 34, c); // цвет рамки
        let v = u32::from_str_radix(&bg[1..], 16).unwrap_or(0);
        window.set_background_color(Some(((v >> 16) as u8, (v >> 8) as u8, v as u8, 255)));
    }
    if let Some(c) = colorref(fg) {
        dwm(window, 36, c);
    }
}

// ---------- положение окна ----------

#[derive(Clone, Copy)]
struct Placement {
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    max: bool,
}

fn load_placement(dirs: &Dirs) -> Option<Placement> {
    let v: Value = serde_json::from_slice(&fs::read(dirs.config.join("window.json")).ok()?).ok()?;
    Some(Placement {
        x: v["x"].as_i64()? as i32,
        y: v["y"].as_i64()? as i32,
        w: v["w"].as_u64()?.clamp(400, 16000) as u32,
        h: v["h"].as_u64()?.clamp(300, 16000) as u32,
        max: v["max"].as_bool()?,
    })
}

fn save_placement(dirs: &Dirs, p: Placement) {
    let v = json!({ "x": p.x, "y": p.y, "w": p.w, "h": p.h, "max": p.max });
    let _ = fs::create_dir_all(&dirs.config);
    let _ = store::write_atomic(&dirs.config.join("window.json"), v.to_string().as_bytes());
}

/// Окно могли оставить на мониторе, которого больше нет.
fn on_screen(window: &Window, p: Placement) -> bool {
    window.available_monitors().any(|m| {
        let (pos, size) = (m.position(), m.size());
        p.x + 100 > pos.x
            && p.x < pos.x + size.width as i32 - 100
            && p.y >= pos.y - 20
            && p.y < pos.y + size.height as i32 - 100
    })
}

// ---------- файлы ----------

/// Только эти типы открываются прямо из заметки: вложение не должно запускать программы.
const OPENABLE: &[&str] = &[
    "pdf", "txt", "md", "csv", "tsv", "rtf", "log", "json", "xml", "doc", "docx", "xls", "xlsx",
    "ppt", "pptx", "odt", "ods", "odp", "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff",
    "heic", "mp3", "m4a", "wav", "ogg", "weba", "flac", "aac", "mp4", "mov", "avi", "mkv", "webm",
    "zip", "7z", "rar", "epub", "djvu", "fb2",
];

fn safe_filename(name: &str, fallback: &str) -> String {
    let clean: String = name
        .chars()
        .filter(|c| !c.is_control() && !"\\/:*?\"<>|".contains(*c))
        .take(120)
        .collect();
    let clean = clean.trim().trim_end_matches(['.', ' ']);
    if clean.is_empty() {
        return fallback.to_string();
    }
    let stem = clean.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")));
    if reserved {
        format!("_{clean}")
    } else {
        clean.to_string()
    }
}

fn open_asset(data: Option<Vec<u8>>, temp: &Path, name: &str, filename: &str) -> Result<Value, String> {
    let mut file = safe_filename(filename, name);
    // Расширение берём у самого вложения, если у названия его нет.
    let ext_of = |s: &str| s.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase());
    if ext_of(&file).is_none() {
        if let Some(e) = ext_of(name) {
            file = format!("{file}.{e}");
        }
    }
    if !ext_of(&file).is_some_and(|e| OPENABLE.contains(&e.as_str())) {
        return Err("Этот тип файла не открывается из заметки. Сохраните его (значок ↓) и откройте вручную.".into());
    }
    let data = data.ok_or("Файл не найден")?;
    let dir = temp.join(store::new_id());
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(file);
    fs::write(&path, data).map_err(|e| e.to_string())?;
    if !shell_open(&path) {
        return Err("Нет программы, которая открывает такие файлы".into());
    }
    Ok(json!({ "ok": true }))
}

/// Диалог «Сохранить как» в отдельном потоке, чтобы не блокировать окно.
fn save_dialog(window: &Window, filename: String, data: Vec<u8>, responder: RequestAsyncResponder) {
    let mut dialog = rfd::FileDialog::new().set_parent(window).set_file_name(&filename);
    if let Some((_, ext)) = filename.rsplit_once('.') {
        dialog = dialog.add_filter(ext.to_uppercase(), &[ext]);
    }
    std::thread::spawn(move || {
        let result = match dialog.save_file() {
            Some(path) => fs::write(&path, data)
                .map(|_| json!({ "saved": true }))
                .map_err(|e| format!("Не удалось сохранить: {e}")),
            None => Ok(json!({ "saved": false })),
        };
        answer(responder, result);
    });
}

fn switch_data_dir(store: &mut Store, dirs: &Dirs, chosen: &Path) -> Result<Value, String> {
    let target = store::pick_target(chosen);
    if !store.migrate_to(&target)? {
        return Ok(json!({ "changed": false }));
    }
    let next = Store::open(target.clone())?;
    fs::create_dir_all(&dirs.config).map_err(|e| e.to_string())?;
    store::write_atomic(&dirs.config.join("location.txt"), target.to_string_lossy().as_bytes())?;
    *store = next;
    Ok(json!({ "changed": true }))
}

// ---------- страницы ----------

/// Обслуживает запросы страницы: данные — сразу, системные команды — через очередь окна.
fn protocol(
    store: Arc<Mutex<Store>>,
    proxy: EventLoopProxy<UserEvent>,
    config: PathBuf,
    temp: PathBuf,
) -> impl Fn(&str, Request<Vec<u8>>, RequestAsyncResponder) + Send + Sync + 'static {
    move |_, request, responder| {
        let path = api::percent_decode(request.uri().path());
        let query = request.uri().query().unwrap_or("").to_string();
        let method = request.method().as_str().to_string();
        if let Some(op) = path.strip_prefix("/api/os/") {
            let op = op.to_string();
            let _ = proxy.send_event(UserEvent::Os {
                op,
                query,
                body: request.into_body(),
                responder,
            });
            return;
        }
        if path == "/api/preview" {
            // Сеть может отвечать секундами: окно при этом не должно замирать.
            let body = request.into_body();
            std::thread::spawn(move || responder.respond(to_response(preview::reply(&body))));
            return;
        }
        if path == "/api/disk/preview" {
            let (config, query) = (config.clone(), query.clone());
            std::thread::spawn(move || responder.respond(to_response(yadisk::thumbnail(&config, &query))));
            return;
        }
        if path == "/api/disk" {
            let (config, body) = (config.clone(), request.into_body());
            std::thread::spawn(move || responder.respond(to_response(yadisk::reply(&config, &body))));
            return;
        }
        if path == "/api/rates" {
            let cache = config.join("rates.json");
            std::thread::spawn(move || responder.respond(to_response(rates::reply(&cache))));
            return;
        }
        let reply = {
            let mut store = store.lock().unwrap();
            let old_vault = (path == "/api/vault/disable").then(|| store.vault_id()).flatten();
            let reply = api::handle(&mut store, &method, &path, &query, request.body());
            if reply.status == 200 {
                match path.as_str() {
                    "/api/vault/enable" | "/api/vault/unlock" => {
                        if let Some((id, key)) = store.vault_secret() {
                            winsys::save_key(&config, &id, &key);
                        }
                    }
                    "/api/vault/disable" => {
                        if let Some(id) = &old_vault {
                            winsys::forget_key(&config, id);
                        }
                    }
                    _ => {}
                }
            }
            // Шифрование могли включить на другом компьютере: пробуем известный здесь ключ.
            winsys::unseal(&mut store, &config);
            reply
        };
        if path == "/api/lock/relock" {
            let _ = fs::remove_dir_all(&temp);
        }
        responder.respond(to_response(reply));
    }
}

/// Общие настройки обоих окон: только свои страницы, без лишних возможностей браузера.
fn page<'a>(
    context: &'a mut WebContext,
    handler: impl Fn(&str, Request<Vec<u8>>, RequestAsyncResponder) + Send + Sync + 'static,
    url: &str,
) -> WebViewBuilder<'a> {
    WebViewBuilder::new_with_web_context(context)
        .with_asynchronous_custom_protocol("app".into(), handler)
        .with_https_scheme(true)
        .with_url(url)
        .with_navigation_handler(|url| url.starts_with(ORIGIN))
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_browser_accelerator_keys(false)
        .with_devtools(false)
        // «Вставить» в меню по правой кнопке читает буфер обмена.
        .with_clipboard(true)
        .with_focused(true)
}

fn is_dark(store: &Store, window: &Window) -> bool {
    match store.setting("theme").and_then(Value::as_str) {
        Some("dark") => true,
        Some("light") => false,
        _ => window.theme() == Theme::Dark,
    }
}

/// Масштаб всего интерфейса. Наименьший размер окна растёт вместе с ним, но не больше экрана.
fn apply_zoom(window: &Window, webview: &WebView, factor: f64) {
    let _ = webview.zoom(factor);
    let (mut w, mut h) = (760.0 * factor.max(1.0), 480.0 * factor.max(1.0));
    if let Some(m) = window.current_monitor() {
        let size = m.size().to_logical::<f64>(m.scale_factor());
        (w, h) = (w.min(size.width * 0.9), h.min(size.height * 0.85));
    }
    window.set_min_inner_size(Some(LogicalSize::new(w, h)));
    let now = window.inner_size().to_logical::<f64>(window.scale_factor());
    if !window.is_maximized() && !window.is_minimized() && (now.width < w || now.height < h) {
        window.set_inner_size(LogicalSize::new(now.width.max(w), now.height.max(h)));
    }
}

// ---------- быстрая заметка ----------

struct Quick {
    window: Window,
    webview: WebView,
    /// Окно, в котором работали до вызова: после закрытия фокус возвращается туда.
    previous: isize,
}

/// Карточка 420×340 и по 18 точек прозрачных полей вокруг неё под тень.
fn quick_size(factor: f64) -> LogicalSize<f64> {
    LogicalSize::new(456.0 * factor, 376.0 * factor)
}

fn quick_window(
    target: &EventLoopWindowTarget<UserEvent>,
    context: &mut WebContext,
    handler: impl Fn(&str, Request<Vec<u8>>, RequestAsyncResponder) + Send + Sync + 'static,
    factor: f64,
    english: bool,
) -> Result<Quick, String> {
    let window = WindowBuilder::new()
        .with_title(store::pick(english, "Быстрая заметка", "Quick note"))
        .with_visible(false)
        .with_inner_size(quick_size(factor))
        .with_resizable(false)
        .with_decorations(false)
        .with_always_on_top(true)
        .with_skip_taskbar(true)
        .with_window_classname("BlankQuickWindow")
        .with_window_icon(Icon::from_resource(1, Some(PhysicalSize::new(32, 32))).ok())
        // Системная рамка с тенью у окна без заголовка рисуется криво и в тёмной теме белой.
        .with_transparent(true)
        .with_undecorated_shadow(false)
        .build(target)
        .map_err(|e| e.to_string())?;
    dwm(&window, 33, 1); // углы рисует страница, системное скругление не нужно
    dwm(&window, 34, 0xFFFF_FFFE); // и цветную рамку Windows 11 тоже
    let webview = page(context, handler, "app://localhost/quick.html")
        .with_transparent(true)
        .build(&window)
        .map_err(|e| e.to_string())?;
    let _ = webview.zoom(factor);
    Ok(Quick { window, webview, previous: 0 })
}

/// Окошко появляется на том экране, где сейчас указатель мыши.
fn place_quick(window: &Window) {
    let mut point = POINT { x: 0, y: 0 };
    unsafe { GetCursorPos(&mut point) };
    let monitor = window
        .available_monitors()
        .find(|m| {
            let (p, s) = (m.position(), m.size());
            point.x >= p.x && point.x < p.x + s.width as i32 && point.y >= p.y && point.y < p.y + s.height as i32
        })
        .or_else(|| window.primary_monitor());
    if let Some(m) = monitor {
        let (p, screen, size) = (m.position(), m.size(), window.outer_size());
        window.set_outer_position(PhysicalPosition::new(
            p.x + (screen.width as i32 - size.width as i32) / 2,
            p.y + (screen.height as i32 - size.height as i32) / 3,
        ));
    }
}

/// Пока окна не видно, прячем и сам WebView2: свёрнутое окно он сам по себе считает видимым
/// и держит всё нужное для рисования. Спрятанный отдаёт память под кэши и выгружает лишнее на диск.
fn rest(webview: &WebView, resting: bool) {
    if resting {
        let _ = webview.set_visible(false);
        let _ = webview.set_memory_usage_level(MemoryUsageLevel::Low);
    } else {
        let _ = webview.set_memory_usage_level(MemoryUsageLevel::Normal);
        let _ = webview.set_visible(true);
    }
}

fn hide_quick(quick: &Quick) {
    let front = unsafe { GetForegroundWindow() } == quick.window.hwnd() as HWND;
    quick.window.set_visible(false);
    rest(&quick.webview, true);
    let previous = quick.previous as HWND;
    if front && !previous.is_null() && unsafe { IsWindow(previous) } != 0 {
        unsafe { SetForegroundWindow(previous) };
    }
}

// ---------- горячая клавиша ----------

struct Shortcut {
    manager: Option<GlobalHotKeyManager>,
    current: Option<HotKey>,
}

impl Shortcut {
    /// `combo` — запись вида "control+alt+KeyN", как её составляет страница настроек.
    fn set(&mut self, on: bool, combo: &str) -> Result<Value, String> {
        let manager = self.manager.as_ref().ok_or("Горячие клавиши недоступны")?;
        let next = match on {
            true => Some(combo.parse::<HotKey>().map_err(|_| "Это сочетание назначить нельзя".to_string())?),
            false => None,
        };
        if next != self.current {
            // Сначала занимаем новое: если оно чужое, старое продолжает работать.
            if let Some(key) = next {
                manager.register(key).map_err(|_| "Это сочетание занято другой программой".to_string())?;
            }
            if let Some(old) = self.current.take() {
                let _ = manager.unregister(old);
            }
            self.current = next;
        }
        Ok(json!({ "ok": true }))
    }
}

// ---------- запуск ----------

/// Показывает окно — в первый раз или после трея — и отдаёт ему клавиатуру.
fn reveal(window: &Window, webview: &WebView, revealed: &mut bool, maximized: bool) {
    let hidden = !window.is_visible();
    rest(webview, false);
    window.set_visible(true);
    window.set_minimized(false);
    if !*revealed {
        *revealed = true;
        if maximized {
            window.set_maximized(true);
        }
    }
    window.set_focus();
    let _ = webview.focus();
    if hidden {
        let _ = webview.evaluate_script("window.zametki && window.zametki.unlockPrompt()");
    }
}

pub fn run() {
    let has = |flag: &str| std::env::args().any(|a| a == flag);
    // --tray — запуск вместе с Windows: окно не показывается. --quit — просьба установщика выйти.
    let (mut in_tray, quit) = (has("--tray"), has("--quit"));
    if already_running() {
        if quit || !in_tray {
            wake_running(quit);
        }
        return;
    }
    if quit {
        return;
    }
    winsys::repair_autostart();
    let dirs = dirs();
    let _ = fs::remove_dir_all(&dirs.temp);
    let store = Arc::new(Mutex::new(open_store(&dirs)));

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    // Библиотека окна подписывается на «сырой» ввод, а Windows тогда не отдаёт клавиши собственного
    // перехватчика, пока окно активно: из-за этого размытие при снимке срабатывало через раз.
    event_loop.set_device_event_filter(DeviceEventFilter::Always);
    let proxy: EventLoopProxy<UserEvent> = event_loop.create_proxy();

    let saved = load_placement(&dirs);
    let mut builder = WindowBuilder::new()
        .with_title("Blank")
        .with_visible(false)
        .with_inner_size(LogicalSize::new(1180.0, 760.0))
        .with_min_inner_size(LogicalSize::new(760.0, 480.0))
        .with_window_classname(CLASS)
        .with_drag_and_drop(false)
        .with_window_icon(Icon::from_resource(1, Some(PhysicalSize::new(32, 32))).ok())
        .with_taskbar_icon(Icon::from_resource(1, Some(PhysicalSize::new(256, 256))).ok());
    if let Some(p) = saved {
        builder = builder.with_inner_size(PhysicalSize::new(p.w, p.h));
    }
    let window = builder
        .build(&event_loop)
        .unwrap_or_else(|e| {
            fatal(&format!("{}: {e}", store::pick(store::system_english(), "Не удалось создать окно", "Could not create the window")))
        });
    if let Some(p) = saved.filter(|p| on_screen(&window, *p)) {
        window.set_outer_position(PhysicalPosition::new(p.x, p.y));
    }
    let start_maximized = saved.is_some_and(|p| p.max);

    // Фон до загрузки страницы, чтобы не было белой вспышки.
    let (dark_saved, mut scale) = {
        let store = store.lock().unwrap();
        let scale = store.setting("uiScale").and_then(Value::as_f64).unwrap_or(100.0) / 100.0;
        (is_dark(&store, &window), scale.clamp(0.6, 2.0))
    };
    if dark_saved {
        apply_theme(&window, true, "#2a2f3a", "#e9ecf3");
    } else {
        apply_theme(&window, false, "#e4e9f1", "#232a38");
    }

    let handler = {
        let (store, proxy, config, temp) = (store.clone(), proxy.clone(), dirs.config.clone(), dirs.temp.clone());
        move || protocol(store.clone(), proxy.clone(), config.clone(), temp.clone())
    };

    let mut context = WebContext::new(Some(dirs.cache.join("webview")));
    let webview = page(&mut context, handler(), "app://localhost/")
        .with_permission_handler(|kind| match kind {
            PermissionKind::Microphone => PermissionResponse::Allow,
            _ => PermissionResponse::Default,
        })
        .build(&window)
        .unwrap_or_else(|e| {
            let english = store.lock().unwrap().english();
            fatal(&format!(
                "{}: {e}\n\n{}\nhttps://developer.microsoft.com/microsoft-edge/webview2/",
                store::pick(english, "Не удалось запустить Microsoft Edge WebView2", "Could not start Microsoft Edge WebView2"),
                store::pick(english, "Установите «WebView2 Runtime» с сайта Microsoft:", "Install “WebView2 Runtime” from the Microsoft website:"),
            ))
        });
    apply_zoom(&window, &webview, scale);

    let mut shortcut = Shortcut { manager: GlobalHotKeyManager::new().ok(), current: None };
    let hotkey_proxy = proxy.clone();
    GlobalHotKeyEvent::set_event_handler(Some(move |e: GlobalHotKeyEvent| {
        if e.state == HotKeyState::Pressed {
            let _ = hotkey_proxy.send_event(UserEvent::HotKey);
        }
    }));

    let english = store.lock().unwrap().english();
    let mut tray = tray_icon(english);
    // Без значка из трея не вернуться, поэтому и прятаться некуда.
    in_tray &= tray.is_some();
    let tray_proxy = proxy.clone();
    TrayIconEvent::set_event_handler(Some(move |e: TrayIconEvent| {
        if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
            let _ = tray_proxy.send_event(UserEvent::Tray("open".into()));
        }
    }));
    let menu_proxy = proxy.clone();
    MenuEvent::set_event_handler(Some(Arc::new(move |e: MenuEvent| {
        let _ = menu_proxy.send_event(UserEvent::Tray(e.id.0.to_string()));
    })));
    for (event, action) in [(SHOW_EVENT, "open"), (QUIT_EVENT, "quit")] {
        let proxy = proxy.clone();
        winsys::listen(event, move || {
            let _ = proxy.send_event(UserEvent::Tray(action.into()));
        });
    }

    let mut quick: Option<Quick> = None;
    let mut shown = false;
    // Показывалось ли окно хоть раз: при запуске в трей его положение не переписывается.
    let mut revealed = false;
    // Страница не ответила на «спрятаться в трей» — прячем окно сами.
    let mut hide_at: Option<Instant> = None;
    let mut minimized = false;
    // Если страница зависла и не отвечает на закрытие, выходим по таймеру.
    let mut deadline: Option<Instant> = None;
    let mut normal = saved.unwrap_or(Placement { x: 100, y: 100, w: 1180, h: 760, max: false });

    event_loop.run(move |event, target, control_flow| {
        let mut exit = false;
        match event {
            Event::WindowEvent { window_id, event, .. } if window_id == window.id() => match event {
                WindowEvent::CloseRequested => {
                    if !shown {
                        exit = true;
                    } else if tray.is_some() && store.lock().unwrap().setting("closeToTray").and_then(Value::as_bool) != Some(false) {
                        hide_at = Some(Instant::now() + Duration::from_secs(4));
                        let _ = webview.evaluate_script("window.zametki ? window.zametki.hide() : 0");
                    } else {
                        deadline = Some(Instant::now() + Duration::from_secs(4));
                        let _ = webview.evaluate_script("window.zametki ? window.zametki.close() : 0");
                    }
                }
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                    if shown && !window.is_maximized() && !window.is_minimized() {
                        let size = window.inner_size();
                        if let Ok(pos) = window.outer_position() {
                            if size.width > 0 && size.height > 0 {
                                normal = Placement { x: pos.x, y: pos.y, w: size.width, h: size.height, max: false };
                            }
                        }
                    }
                    // Свёрнутое приложение запирается; после разворачивания снова спрашивает Windows Hello.
                    if shown && window.is_minimized() != minimized {
                        minimized = !minimized;
                        let _ = webview.evaluate_script(if minimized {
                            "window.zametki && window.zametki.lock()"
                        } else {
                            "window.zametki && window.zametki.unlockPrompt()"
                        });
                        rest(&webview, minimized);
                        // Спрятанный WebView2 не получает фокус вместе с окном — отдаём его сами.
                        if !minimized {
                            let _ = webview.focus();
                        }
                    }
                }
                _ => {}
            },
            Event::WindowEvent { window_id, event: WindowEvent::CloseRequested, .. } => {
                if let Some(q) = quick.as_ref().filter(|q| q.window.id() == window_id) {
                    // Страница доиграет исчезновение и сама попросит спрятать окно.
                    if q.webview.evaluate_script("window.quickClose && window.quickClose()").is_err() {
                        hide_quick(q);
                    }
                }
            }
            Event::UserEvent(UserEvent::Tray(action)) => match action.as_str() {
                "open" | "new" => {
                    reveal(&window, &webview, &mut revealed, start_maximized);
                    if shown && action == "new" {
                        let _ = webview.evaluate_script("window.zametki && window.zametki.newNote()");
                    }
                }
                "quick" => {
                    let _ = proxy.send_event(UserEvent::HotKey);
                }
                "quit" => {
                    if !shown {
                        exit = true;
                    } else {
                        deadline = Some(Instant::now() + Duration::from_secs(4));
                        let _ = webview.evaluate_script("window.zametki ? window.zametki.close() : 0");
                    }
                }
                _ => {}
            },
            Event::UserEvent(UserEvent::HotKey) => {
                let front = unsafe { GetForegroundWindow() } as isize;
                // Новое окно запускает страницу само, когда она загрузится.
                let existing = quick.is_some();
                if !existing {
                    let english = store.lock().unwrap().english();
                    quick = quick_window(target, &mut context, handler(), scale, english).ok();
                }
                if let Some(q) = quick.as_mut() {
                    if !q.window.is_visible() {
                        q.previous = front;
                        rest(&q.webview, false);
                        place_quick(&q.window);
                        q.window.set_visible(true);
                    }
                    q.window.set_focus();
                    let _ = q.webview.focus();
                    if existing {
                        let _ = q.webview.evaluate_script("window.quickOpen && window.quickOpen()");
                    }
                }
            }
            Event::UserEvent(UserEvent::Capture(mode)) => {
                let _ = webview.evaluate_script(&format!("window.zametki && window.zametki.capture('{mode}')"));
            }
            Event::UserEvent(UserEvent::DataDir(chosen, responder)) => {
                let result = match chosen {
                    Some(path) => {
                        let mut store = store.lock().unwrap();
                        let result = switch_data_dir(&mut store, &dirs, &path);
                        winsys::unseal(&mut store, &dirs.config);
                        result
                    }
                    None => Ok(json!({ "changed": false })),
                };
                answer(responder, result);
            }
            Event::UserEvent(UserEvent::Os { op, query, body, responder }) => {
                let p = |key: &str| api::param(&query, key);
                let ok = || Ok(json!({ "ok": true }));
                match op.as_str() {
                    "ready" => {
                        let mut hidden = false;
                        if !shown {
                            shown = true;
                            hidden = in_tray && !revealed;
                            if hidden {
                                rest(&webview, true);
                            } else {
                                reveal(&window, &webview, &mut revealed, start_maximized);
                            }
                        }
                        answer(responder, Ok(json!({ "ok": true, "hidden": hidden })));
                    }
                    "theme" => {
                        apply_theme(&window, p("dark") == "1", &p("bg"), &p("fg"));
                        answer(responder, ok());
                    }
                    "zoom" => {
                        scale = p("factor").parse::<f64>().unwrap_or(1.0).clamp(0.6, 2.0);
                        apply_zoom(&window, &webview, scale);
                        if let Some(q) = &quick {
                            let _ = q.webview.zoom(scale);
                            q.window.set_inner_size(quick_size(scale));
                        }
                        answer(responder, ok());
                    }
                    "hotkey" => answer(responder, shortcut.set(p("enabled") == "1", &p("key"))),
                    // Сменился язык: окно быстрой заметки создастся заново при следующем вызове.
                    "quick" if p("action") == "reset" => {
                        answer(responder, ok());
                        quick = None;
                        let english = store.lock().unwrap().english();
                        tray = None; // старый значок убирается раньше, чем появится новый
                        tray = tray_icon(english);
                    }
                    "quick" => {
                        answer(responder, ok());
                        if let Some(q) = &quick {
                            if p("action") == "drag" {
                                let _ = q.window.drag_window();
                            } else if p("action") == "ready" {
                                // Страница загрузилась: при первом вызове фокус отдаётся уже ей.
                                if q.window.is_visible() {
                                    q.window.set_focus();
                                    let _ = q.webview.focus();
                                }
                            } else {
                                hide_quick(q);
                                if p("saved") == "1" {
                                    let _ = webview.evaluate_script("window.zametki && window.zametki.externalChange()");
                                }
                            }
                        }
                    }
                    "hello" => {
                        let (action, hwnd, flag) = (p("action"), window.hwnd() as isize, dirs.config.join("hello.on"));
                        let prompt = store::pick(store.lock().unwrap().english(), "Вход в Blank", "Sign in to Blank");
                        std::thread::spawn(move || answer(responder, winsys::hello(&action, hwnd, &flag, prompt)));
                    }
                    "capture" => {
                        let proxy = proxy.clone();
                        winsys::watch_captures(p("enabled") == "1", move |mode| {
                            let _ = proxy.send_event(UserEvent::Capture(mode));
                        });
                        answer(responder, ok());
                    }
                    "closing" => {
                        deadline = None;
                        hide_at = None;
                        answer(responder, ok());
                    }
                    "hide" => {
                        answer(responder, ok());
                        hide_at = Some(Instant::now());
                    }
                    "show" => {
                        reveal(&window, &webview, &mut revealed, start_maximized);
                        answer(responder, ok());
                    }
                    "autostart" => {
                        let done = if p("action") == "set" { winsys::set_autostart(p("on") == "1") } else { Ok(()) };
                        answer(responder, done.map(|()| json!({ "on": winsys::autostart_command().is_some() })));
                    }
                    "exit" => {
                        answer(responder, ok());
                        exit = true;
                    }
                    "reveal" => {
                        let dir = store.lock().unwrap().dir.clone();
                        shell_open(&dir);
                        answer(responder, ok());
                    }
                    "open-url" => {
                        let url = p("url");
                        let lower = url.to_ascii_lowercase();
                        let allowed = ["https://", "http://", "mailto:"].iter().any(|s| lower.starts_with(s));
                        if allowed && shell_open(&url) {
                            answer(responder, ok());
                        } else {
                            answer(responder, Err("Не удалось открыть ссылку".into()));
                        }
                    }
                    "open-asset" => {
                        let data = store.lock().unwrap().read_asset(&p("name"));
                        let result = open_asset(data, &dirs.temp, &p("name"), &p("filename"));
                        answer(responder, result);
                    }
                    "save-asset" => {
                        let name = p("name");
                        match store.lock().unwrap().read_asset(&name) {
                            Some(data) => save_dialog(&window, safe_filename(&p("filename"), &name), data, responder),
                            None => answer(responder, Err("Файл не найден".into())),
                        }
                    }
                    "export" => {
                        let fallback = store::pick(store.lock().unwrap().english(), "Заметка", "Note");
                        save_dialog(&window, safe_filename(&p("filename"), fallback), body, responder)
                    }
                    "export-many" => match serde_json::from_slice::<export::Plan>(&body) {
                        Err(e) => answer(responder, Err(format!("Не удалось сохранить: {e}"))),
                        Ok(plan) => {
                            let title = store::pick(store.lock().unwrap().english(), "Куда сохранить заметки", "Where to save the notes");
                            let ext = plan.extension();
                            let name = safe_filename(&format!("{}.{ext}", plan.root), &format!("Blank.{ext}"));
                            let kind = if ext == "docx" { "Word (.docx)" } else { "ZIP" };
                            let dialog = rfd::FileDialog::new().set_parent(&window).set_title(title).set_file_name(&name).add_filter(kind, &[ext]);
                            let store = store.clone();
                            std::thread::spawn(move || {
                                let result = match dialog.save_file() {
                                    Some(path) => export::write(plan, &path, |name| store.lock().unwrap().read_asset(name)),
                                    None => Ok(json!({ "saved": false })),
                                };
                                answer(responder, result);
                            });
                        }
                    },
                    "backup" => {
                        let action = p("action");
                        let (data, english) = {
                            let store = store.lock().unwrap();
                            (store.dir.clone(), store.english())
                        };
                        let fallback = winsys::documents().unwrap_or_else(|| dirs.config.clone()).join("Blank Backup");
                        let dir = backup::folder(&dirs.config, &fallback);
                        let dialog = |ru: &'static str, en: &'static str| {
                            let dialog = rfd::FileDialog::new().set_parent(&window).set_title(store::pick(english, ru, en));
                            if dir.is_dir() { dialog.set_directory(&dir) } else { dialog }
                        };
                        match action.as_str() {
                            "open" => {
                                let _ = fs::create_dir_all(&dir);
                                shell_open(&dir);
                                answer(responder, ok());
                            }
                            "folder" => {
                                let dialog = dialog("Куда складывать копии", "Where to keep backups");
                                let (config, date) = (dirs.config.clone(), p("date"));
                                std::thread::spawn(move || {
                                    let result = match dialog.pick_folder() {
                                        Some(chosen) => backup::move_to(&config, &data, &chosen, &date),
                                        None => Ok(backup::status(&dir)),
                                    };
                                    answer(responder, result);
                                });
                            }
                            "pick" => {
                                let dialog = dialog("Из какой копии восстановить", "Choose a backup to restore").add_filter("ZIP", &["zip"]);
                                std::thread::spawn(move || {
                                    let result = match dialog.pick_file() {
                                        Some(path) => backup::pick(&path),
                                        None => Ok(json!({ "picked": false })),
                                    };
                                    answer(responder, result);
                                });
                            }
                            _ => {
                                let (store, config, temp, date) = (store.clone(), dirs.config.clone(), dirs.temp.clone(), p("date"));
                                std::thread::spawn(move || {
                                    let result = backup::run(&action, &date, &body, &store, &dir);
                                    if action == "restore" && result.is_ok() {
                                        // Открытые копии прежних вложений убираются, а ключ запоминается здесь.
                                        let _ = fs::remove_dir_all(&temp);
                                        if let Some((id, key)) = store.lock().unwrap().vault_secret() {
                                            winsys::save_key(&config, &id, &key);
                                        }
                                    }
                                    answer(responder, result);
                                });
                            }
                        }
                    }
                    "data-dir" => {
                        let dialog = rfd::FileDialog::new()
                            .set_parent(&window)
                            .set_title(store::pick(store.lock().unwrap().english(), "Где хранить заметки", "Where to keep the notes"));
                        let proxy = proxy.clone();
                        std::thread::spawn(move || {
                            let _ = proxy.send_event(UserEvent::DataDir(dialog.pick_folder(), responder));
                        });
                    }
                    _ => answer(responder, Err("Неизвестная команда".into())),
                }
            }
            _ => {}
        }
        if hide_at.is_some_and(|d| Instant::now() >= d) {
            hide_at = None;
            window.set_visible(false);
            // Спрятанная в трей программа заперта так же, как свёрнутая.
            let _ = webview.evaluate_script("window.zametki && window.zametki.lock()");
            rest(&webview, true);
        }
        if deadline.is_some_and(|d| Instant::now() >= d) {
            exit = true;
        }
        *control_flow = if exit {
            if revealed {
                save_placement(&dirs, Placement { max: window.is_maximized(), ..normal });
            }
            window.set_visible(false);
            tray = None;
            let _ = fs::remove_dir_all(&dirs.temp);
            ControlFlow::Exit
        } else {
            [deadline, hide_at].into_iter().flatten().min().map_or(ControlFlow::Wait, ControlFlow::WaitUntil)
        };
    });
}
