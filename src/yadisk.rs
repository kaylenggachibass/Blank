//! Яндекс Диск: вход, список папок и скачивание файла, чтобы вставить его в заметку.
//! Права только на чтение: на Диск из Blank ничего не уходит. В сеть ходит лишь по действию пользователя.
//!
//! Вход — OAuth с PKCE, секрета приложения в программе нет. Код подтверждения Яндекс отдаёт
//! на локальный адрес, который Blank слушает только во время входа; если порт занят или адрес
//! не зарегистрирован, Яндекс покажет код на странице и его вводят руками.

use crate::{
    api::{self, Reply},
    preview,
    store::write_atomic,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const CLIENT_ID: &str = "f1f94a147e654d70b9eeecdec2524afb";
const PORT: u16 = 47813;
const CODE_PAGE: &str = "https://oauth.yandex.ru/verification_code";
/// Столько же, сколько у файлов с компьютера.
const MAX_FILE: u64 = 200 * 1024 * 1024;
const PAGE: u64 = 100;
const WAIT: Duration = Duration::from_secs(600);

const OFFLINE: &str = "Нет связи с Яндексом. Проверьте интернет";
const RECONNECT: &str = "Вход в Яндекс Диск устарел. Подключите его заново";
const BROKEN: &str = "Яндекс ответил непонятно. Попробуйте позже";

/// Адреса Яндекса. В сборке для тестов (не Windows) их можно подменить имитацией.
fn base(variable: &str, real: &str) -> String {
    if cfg!(not(windows)) {
        if let Ok(fake) = std::env::var(variable) {
            return fake;
        }
    }
    real.into()
}

fn oauth() -> String {
    base("BLANK_YANDEX_AUTH", "https://oauth.yandex.ru")
}

fn cloud() -> String {
    base("BLANK_YANDEX_API", "https://cloud-api.yandex.net")
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// Кодирование значения для адреса.
fn encode(value: &str) -> String {
    value
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

// ---------- сеть ----------

enum Fail {
    Offline,
    Status(u16, Value),
}

/// Через прокси из настроек Windows и напрямую. Сроки даны на соединение и на тишину,
/// а не на весь запрос: большой файл может скачиваться долго.
fn agents() -> Result<Vec<ureq::Agent>, String> {
    // Соединения переиспользуются (миниатюр много), а раз в несколько минут прокси перечитывается.
    static MADE: Mutex<Option<(Instant, Vec<ureq::Agent>)>> = Mutex::new(None);
    let mut made = MADE.lock().unwrap();
    if let Some((_, agents)) = made.as_ref().filter(|(when, _)| when.elapsed() < Duration::from_secs(300)) {
        return Ok(agents.clone());
    }
    let tls = Arc::new(native_tls::TlsConnector::new().map_err(|e| e.to_string())?);
    let build = |proxy: Option<ureq::Proxy>| {
        let builder = ureq::AgentBuilder::new()
            .tls_connector(tls.clone())
            .timeout_connect(Duration::from_secs(10))
            .timeout_read(Duration::from_secs(30))
            .timeout_write(Duration::from_secs(30))
            .max_idle_connections_per_host(6)
            .redirects(6);
        match proxy {
            Some(proxy) => builder.proxy(proxy),
            None => builder,
        }
        .build()
    };
    let agents: Vec<ureq::Agent> = preview::system_proxy().map(|p| build(Some(p))).into_iter().chain([build(None)]).collect();
    *made = Some((Instant::now(), agents.clone()));
    Ok(agents)
}

/// Следующий путь в сеть пробуется, только если по предыдущему до сервера не дозвонились.
fn send(call: impl Fn(&ureq::Agent) -> Result<ureq::Response, ureq::Error>) -> Result<ureq::Response, Fail> {
    for agent in agents().map_err(|_| Fail::Offline)? {
        match call(&agent) {
            Ok(response) => return Ok(response),
            Err(ureq::Error::Status(status, response)) => {
                let body = response.into_string().ok().and_then(|s| serde_json::from_str(&s).ok());
                return Err(Fail::Status(status, body.unwrap_or_default()));
            }
            Err(ureq::Error::Transport(_)) => {}
        }
    }
    Err(Fail::Offline)
}

fn parse(response: ureq::Response) -> Result<Value, String> {
    let text = response.into_string().map_err(|_| BROKEN)?;
    serde_json::from_str(&text).map_err(|_| BROKEN.into())
}

// ---------- ключ доступа ----------

fn token_path(config: &Path) -> PathBuf {
    config.join("yandex.key")
}

/// Ключ лежит защищённый DPAPI: прочитать его может только этот пользователь Windows.
fn seal(data: &[u8], protect: bool) -> Option<Vec<u8>> {
    #[cfg(windows)]
    {
        crate::winsys::dpapi(data, protect)
    }
    #[cfg(not(windows))]
    {
        let _ = protect;
        Some(data.to_vec())
    }
}

fn load(config: &Path) -> Option<Value> {
    let data = fs::read(token_path(config)).ok()?;
    let value: Value = serde_json::from_slice(&seal(&data, false)?).ok()?;
    value["access"].is_string().then_some(value)
}

fn forget(config: &Path) {
    let _ = fs::remove_file(token_path(config));
}

/// Запрос ключа у Яндекса: по коду подтверждения или по ключу обновления.
fn request_token(config: &Path, form: &[(&str, &str)]) -> Result<(), String> {
    let url = format!("{}/token", oauth());
    let answer = match send(|agent| agent.post(&url).send_form(form)) {
        Ok(response) => parse(response)?,
        Err(Fail::Offline) => return Err(OFFLINE.into()),
        Err(Fail::Status(_, body)) => {
            return Err(match body["error"].as_str().unwrap_or("") {
                "invalid_grant" | "bad_verification_code" => "Код не подошёл: он действует 10 минут. Начните подключение заново",
                "unauthorized_client" | "invalid_client" => "Яндекс не принял приложение. Возможно, оно ещё на проверке",
                _ => "Яндекс отклонил вход",
            }
            .into())
        }
    };
    let access = answer["access_token"].as_str().ok_or(BROKEN)?;
    let expires = answer["expires_in"].as_u64().map_or(0, |seconds| now() + seconds);
    let token = json!({ "access": access, "refresh": answer["refresh_token"], "expires": expires });
    let data = seal(token.to_string().as_bytes(), true).ok_or("Не удалось сохранить вход")?;
    let _ = fs::create_dir_all(config);
    write_atomic(&token_path(config), &data).map_err(|_| "Не удалось сохранить вход".into())
}

fn refresh(config: &Path, stale: &str) -> Result<(), String> {
    static BUSY: Mutex<()> = Mutex::new(());
    let _one = BUSY.lock().unwrap();
    let old = load(config).ok_or(RECONNECT)?;
    if old["access"].as_str() != Some(stale) {
        return Ok(());
    }
    let key = old["refresh"].as_str().ok_or(RECONNECT)?;
    request_token(config, &[("grant_type", "refresh_token"), ("refresh_token", key), ("client_id", CLIENT_ID)])
}

/// GET к API Диска с ключом; просроченный ключ один раз пробуем обновить.
fn get(config: &Path, path: &str) -> Result<Value, String> {
    let url = format!("{}{path}", cloud());
    let mut refreshed = false;
    loop {
        let token = load(config).ok_or(RECONNECT)?;
        let access = token["access"].as_str().unwrap_or("");
        let header = format!("OAuth {access}");
        let failure = match send(|agent| agent.get(&url).set("Authorization", &header).call()) {
            Ok(response) => return parse(response),
            Err(failure) => failure,
        };
        return Err(match failure {
            Fail::Offline => OFFLINE,
            Fail::Status(401, _) => {
                if !refreshed {
                    match refresh(config, access) {
                        Ok(()) => {
                            refreshed = true;
                            continue;
                        }
                        // Без связи ключ не виноват: не забываем его.
                        Err(e) if e == OFFLINE => return Err(e),
                        Err(_) => {}
                    }
                }
                forget(config);
                RECONNECT
            }
            Fail::Status(403, _) => "Яндекс не дал доступ к файлам. Отключите Диск и подключите снова",
            Fail::Status(404, _) => "Этой папки или файла на Диске уже нет",
            Fail::Status(..) => "Яндекс Диск ответил ошибкой. Попробуйте позже",
        }
        .into());
    }
}

// ---------- файлы ----------

/// Адреса миниатюр из последних списков. Страница просит миниатюру по пути файла, а не по адресу:
/// ключ доступа не должен уходить туда, куда укажет кто-то, кроме самого Яндекса.
static PREVIEWS: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());

fn trusted(url: &str) -> bool {
    if cfg!(not(windows)) {
        return true;
    }
    let host = url.strip_prefix("https://").and_then(|rest| rest.split(['/', '?', '#']).next()).unwrap_or("");
    [".yandex.ru", ".yandex.net", ".yandex.com"].iter().any(|domain| host.ends_with(domain))
}

/// Миниатюра файла. Не вышло — не беда: страница покажет значок.
pub fn thumbnail(config: &Path, query: &str) -> Reply {
    let missing = || Reply { status: 404, mime: "text/plain", body: Vec::new() };
    let Some(url) = PREVIEWS.lock().unwrap().get(&api::param(query, "path")).cloned() else { return missing() };
    let Some(token) = load(config) else { return missing() };
    let header = format!("OAuth {}", token["access"].as_str().unwrap_or(""));
    let Ok(response) = send(|agent| agent.get(&url).set("Authorization", &header).call()) else { return missing() };
    let mime = match response.content_type() {
        "image/jpeg" => "image/jpeg",
        "image/png" => "image/png",
        "image/webp" => "image/webp",
        "image/gif" => "image/gif",
        _ => return missing(),
    };
    let mut data = Vec::new();
    match response.into_reader().take(4 * 1024 * 1024).read_to_end(&mut data) {
        Ok(_) => Reply { status: 200, mime, body: data },
        Err(_) => missing(),
    }
}

fn list(config: &Path, path: &str, offset: u64) -> Result<Value, String> {
    let fields = "_embedded.total,_embedded.items.name,_embedded.items.path,_embedded.items.type,_embedded.items.size,_embedded.items.mime_type,_embedded.items.preview";
    let answer = get(config, &format!("/v1/disk/resources?path={}&limit={PAGE}&offset={offset}&sort=name&preview_size=M&fields={fields}", encode(path)))?;
    let found = answer["_embedded"]["items"].as_array().ok_or(BROKEN)?;
    let mut previews = PREVIEWS.lock().unwrap();
    if previews.len() > 5000 {
        previews.clear();
    }
    let items: Vec<Value> = found
        .iter()
        .filter_map(|item| {
            let preview = item["preview"].as_str().filter(|url| trusted(url));
            if let (Some(path), Some(url)) = (item["path"].as_str(), preview) {
                previews.insert(path.to_string(), url.to_string());
            }
            Some(json!({
                "name": item["name"].as_str()?,
                "path": item["path"].as_str()?,
                "dir": item["type"] == "dir",
                "size": item["size"].as_u64().unwrap_or(0),
                "mime": item["mime_type"].as_str().unwrap_or(""),
                "preview": preview.is_some(),
            }))
        })
        .collect();
    let next = offset + found.len() as u64;
    let more = !found.is_empty() && answer["_embedded"]["total"].as_u64().is_some_and(|total| next < total);
    Ok(json!({ "items": items, "next": more.then_some(next) }))
}

fn download(config: &Path, path: &str) -> Result<Vec<u8>, String> {
    const CUT: &str = "Файл скачался не полностью. Попробуйте ещё раз";
    let answer = get(config, &format!("/v1/disk/resources/download?path={}", encode(path)))?;
    let href = answer["href"].as_str().filter(|h| h.starts_with("https://") || cfg!(not(windows))).ok_or(BROKEN)?;
    let response = send(|agent| agent.get(href).call()).map_err(|_| OFFLINE)?;
    let expected: Option<u64> = response.header("Content-Length").and_then(|v| v.parse().ok());
    let mut data = Vec::new();
    response.into_reader().take(MAX_FILE + 1).read_to_end(&mut data).map_err(|_| CUT)?;
    if data.len() as u64 > MAX_FILE {
        return Err("Файл больше 200 МБ".into());
    }
    if expected.is_some_and(|n| n > data.len() as u64) {
        return Err(CUT.into());
    }
    Ok(data)
}

// ---------- вход ----------

struct Attempt {
    id: u64,
    verifier: String,
    failure: Option<String>,
}

/// Начатый и ещё не законченный вход (не больше одного).
static ATTEMPT: Mutex<Option<Attempt>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(1);

fn random() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).map_err(|e| e.to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// Порт занимаем только на время входа. Прошлое ожидание отпускает его не мгновенно.
fn listen() -> Vec<TcpListener> {
    for _ in 0..8 {
        if let Ok(first) = TcpListener::bind(("127.0.0.1", PORT)) {
            let mut all = vec![first];
            // «localhost» у браузера может означать и адрес IPv6.
            all.extend(TcpListener::bind(("::1", PORT)).ok());
            if all.iter().all(|l| l.set_nonblocking(true).is_ok()) {
                return all;
            }
        }
        thread::sleep(Duration::from_millis(80));
    }
    Vec::new()
}

fn waiting(id: u64) -> bool {
    ATTEMPT.lock().unwrap().as_ref().is_some_and(|a| a.id == id && a.failure.is_none())
}

fn connect(config: &Path, english: bool) -> Result<Value, String> {
    let (verifier, state) = (random()?, random()?);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    *ATTEMPT.lock().unwrap() = Some(Attempt { id, verifier: verifier.clone(), failure: None });
    let listeners = listen();
    let manual = listeners.is_empty();
    let redirect = if manual { CODE_PAGE.to_string() } else { format!("http://localhost:{PORT}/") };
    let url = format!(
        "{}/authorize?response_type=code&client_id={CLIENT_ID}&redirect_uri={}&state={state}&code_challenge={challenge}&code_challenge_method=S256&force_confirm=yes",
        oauth(),
        encode(&redirect)
    );
    if !manual {
        let config = config.to_path_buf();
        thread::spawn(move || {
            let until = Instant::now() + WAIT;
            while Instant::now() < until && waiting(id) {
                for listener in &listeners {
                    if let Ok((stream, _)) = listener.accept() {
                        if arrived(stream, id, &state, &verifier, &config, english) {
                            return;
                        }
                    }
                }
                thread::sleep(Duration::from_millis(100));
            }
        });
    }
    Ok(json!({ "url": url, "manual": manual }))
}

/// Браузер вернулся на локальный адрес. true — это был ответ на наш вход.
fn arrived(mut stream: TcpStream, id: u64, state: &str, verifier: &str, config: &Path, english: bool) -> bool {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let mut first = String::new();
    {
        let mut reader = BufReader::new((&stream).take(16_384));
        if reader.read_line(&mut first).is_err() {
            return false;
        }
        // Дочитываем заголовки: иначе браузер может увидеть обрыв вместо ответа.
        let mut header = String::new();
        while reader.read_line(&mut header).is_ok_and(|n| n > 2) {
            header.clear();
        }
    }
    let query = first.split_whitespace().nth(1).and_then(|target| target.strip_prefix("/?")).unwrap_or("");
    if query.is_empty() || api::param(query, "state") != state {
        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        return false;
    }
    let code = api::param(query, "code");
    let result = if code.is_empty() { Err("Доступ к Диску не разрешён".to_string()) } else { exchange(config, &code, verifier) };
    farewell(&mut stream, english, result.is_ok());
    let mut attempt = ATTEMPT.lock().unwrap();
    if attempt.as_ref().is_some_and(|a| a.id == id) {
        match result {
            Ok(()) => *attempt = None,
            Err(e) => {
                if let Some(a) = attempt.as_mut() {
                    a.failure = Some(e);
                }
            }
        }
    }
    true
}

/// Страничка, которую Blank сам показывает в браузере после входа.
fn farewell(stream: &mut TcpStream, english: bool, ok: bool) {
    let text = match (ok, english) {
        (true, false) => "Яндекс Диск подключён. Эту вкладку можно закрыть и вернуться в Blank.",
        (true, true) => "Yandex Disk is connected. You can close this tab and go back to Blank.",
        (false, false) => "Подключить не получилось. Вернитесь в Blank: там написано, что случилось.",
        (false, true) => "Could not connect. Go back to Blank to see what happened.",
    };
    let body = format!(
        "<!doctype html><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>Blank</title>\
<style>:root{{color-scheme:light dark}}body{{display:grid;place-items:center;min-height:90vh;margin:0;padding:24px;font:17px/1.5 'Segoe UI',sans-serif;text-align:center}}</style>\
<p>{text}</p>"
    );
    let _ = write!(
        stream,
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
}

fn exchange(config: &Path, code: &str, verifier: &str) -> Result<(), String> {
    request_token(config, &[("grant_type", "authorization_code"), ("code", code), ("client_id", CLIENT_ID), ("code_verifier", verifier)])
}

/// Код, который пользователь переписал со страницы Яндекса.
fn manual_code(config: &Path, code: &str) -> Result<Value, String> {
    let code: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    if code.is_empty() {
        return Err("Введите код из браузера".into());
    }
    let verifier = ATTEMPT.lock().unwrap().as_ref().map(|a| a.verifier.clone()).ok_or("Начните подключение заново")?;
    exchange(config, &code, &verifier)?;
    *ATTEMPT.lock().unwrap() = None;
    Ok(json!({ "connected": true }))
}

fn status(config: &Path) -> Value {
    let attempt = ATTEMPT.lock().unwrap();
    json!({ "connected": load(config).is_some(), "error": attempt.as_ref().and_then(|a| a.failure.clone()) })
}

/// Вызывается из отдельного потока: сеть может отвечать долго, хранилище заметок не нужно.
pub fn reply(config: &Path, body: &[u8]) -> Reply {
    let request: Value = serde_json::from_slice(body).unwrap_or_default();
    let text = |key: &str| request[key].as_str().unwrap_or("");
    let result = match text("action") {
        "file" => match download(config, text("path")) {
            Ok(data) => return Reply { status: 200, mime: "application/octet-stream", body: data },
            Err(e) => Err(e),
        },
        "status" => Ok(status(config)),
        "connect" => connect(config, request["lang"] == "en"),
        "code" => manual_code(config, text("code")),
        "cancel" => {
            *ATTEMPT.lock().unwrap() = None;
            Ok(status(config))
        }
        "disconnect" => {
            *ATTEMPT.lock().unwrap() = None;
            PREVIEWS.lock().unwrap().clear();
            forget(config);
            Ok(status(config))
        }
        "list" => list(config, text("path"), request["offset"].as_u64().unwrap_or(0)),
        _ => Err("Неизвестная команда".into()),
    };
    api::json_reply(result)
}
