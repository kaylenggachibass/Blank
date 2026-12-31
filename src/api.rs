//! Маршруты между интерфейсом и хранилищем. Общие для окна Windows и тестового сервера.

use crate::store::{Content, Folder, SaveInput, Store, R};
use serde_json::{json, Value};

pub struct Reply {
    pub status: u16,
    pub mime: &'static str,
    pub body: Vec<u8>,
}

pub const CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; \
img-src 'self' data: blob: https:; media-src 'self' blob: data:; connect-src 'self' data:; \
object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

const INDEX: &[u8] = include_bytes!("../ui/index.html");
const APP_JS: &[u8] = include_bytes!("../ui/dist/app.js");
const APP_CSS: &[u8] = include_bytes!("../ui/styles.css");
const QUICK_HTML: &[u8] = include_bytes!("../ui/quick.html");
const QUICK_JS: &[u8] = include_bytes!("../ui/dist/quick.js");
const EMOJI: &[u8] = include_bytes!("../ui/dist/emoji.json");
const LICENSES: &[u8] = include_bytes!("../ui/dist/licenses.json");
const ICON: &[u8] = include_bytes!("../assets/icon-192.png");

pub fn json_reply(v: R<Value>) -> Reply {
    let (status, v) = match v {
        Ok(v) => (200, v),
        Err(e) => (400, json!({ "error": e })),
    };
    Reply {
        status,
        mime: "application/json; charset=utf-8",
        body: v.to_string().into_bytes(),
    }
}

/// Страница узнаёт язык из своего атрибута lang ещё до запуска скриптов.
fn html(page: &[u8], english: bool) -> Reply {
    let text = String::from_utf8_lossy(page);
    let text = if english { text.replacen("lang=\"ru\"", "lang=\"en\"", 1) } else { text.into_owned() };
    file("text/html; charset=utf-8", text.into_bytes())
}

fn file(mime: &'static str, body: Vec<u8>) -> Reply {
    Reply { status: 200, mime, body }
}

fn not_found() -> Reply {
    Reply {
        status: 404,
        mime: "text/plain",
        body: b"not found".to_vec(),
    }
}

pub fn mime_of(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("") {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "weba" => "audio/webm",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "json" => "application/json",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

pub fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Some(v) = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn param(query: &str, key: &str) -> String {
    query
        .split('&')
        .filter_map(|p| p.split_once('='))
        .find(|(k, _)| *k == key)
        .map(|(_, v)| percent_decode(v))
        .unwrap_or_default()
}

pub fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn ids(v: &Value) -> Vec<String> {
    v.get("ids")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default()
}

fn tags(v: &Value) -> Option<Vec<String>> {
    v.get("tags")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
}

fn call(store: &mut Store, path: &str, v: Value) -> R<Value> {
    let ok = |_| json!({ "ok": true });
    match path {
        "bootstrap" => Ok(store.snapshot()),
        "refresh" => {
            if store.refresh() {
                Ok(store.snapshot())
            } else {
                Ok(json!({ "unchanged": true }))
            }
        }
        "note/get" => store.note(str_of(&v, "id")),
        "note/create" => {
            let content = match v.get("content") {
                Some(c) => Some((
                    str_of(&v, "title").to_string(),
                    serde_json::from_value::<Content>(c.clone()).map_err(|e| e.to_string())?,
                    v.get("assets")
                        .and_then(|a| serde_json::from_value(a.clone()).ok())
                        .unwrap_or_default(),
                )),
                None => None,
            };
            store.create(str_of(&v, "folder"), content)
        }
        "note/save" => store.save(serde_json::from_value::<SaveInput>(v).map_err(|e| e.to_string())?),
        "note/meta" => store
            .set_meta(&ids(&v), v.get("pinned").and_then(Value::as_bool), v.get("folder").and_then(Value::as_str))
            .map(ok),
        "note/trash" => store.trash(&ids(&v)).map(ok),
        "note/restore" => store.restore(&ids(&v)).map(ok),
        "note/delete" => store.delete_forever(&ids(&v)).map(ok),
        "note/duplicate" => store.duplicate(str_of(&v, "id")),
        "note/avatar" => store.set_avatar(str_of(&v, "id"), str_of(&v, "avatar")),
        "canvas/list" => Ok(Value::Array(store.canvas_list())),
        "canvas/get" => store.canvas(str_of(&v, "id")).map(|c| json!(c)),
        "canvas/create" => store.canvas_create(str_of(&v, "name")).map(|c| json!(c)),
        "canvas/save" => store
            .canvas_save(
                str_of(&v, "id"),
                v.get("name").and_then(Value::as_str),
                v.get("items").and_then(Value::as_array).cloned(),
                v.get("view").cloned(),
            )
            .map(ok),
        "canvas/delete" => store.canvas_delete(str_of(&v, "id")).map(ok),
        "vault/enable" => store.vault_enable(str_of(&v, "password")).map(ok),
        "vault/disable" => store.vault_disable(str_of(&v, "password")).map(ok),
        "vault/unlock" => store.vault_unlock(str_of(&v, "password")).map(ok),
        "settings/get" => Ok(json!({ "settings": store.snapshot()["settings"], "sealed": store.is_sealed() })),
        "folder/create" => store.folder_create(serde_json::from_value::<Folder>(v).map_err(|e| e.to_string())?),
        "folder/update" => store
            .folder_update(
                str_of(&v, "id"),
                v.get("name").and_then(Value::as_str),
                v.get("parent").map(|p| p.as_str().map(str::to_string)),
                tags(&v),
                v.get("match_all").and_then(Value::as_bool),
                v.get("icon").map(|p| p.as_str().map(str::to_string)),
            )
            .map(ok),
        "folder/arrange" => store
            .folder_arrange(str_of(&v, "id"), v.get("parent").and_then(Value::as_str).map(str::to_string), &ids(&v))
            .map(ok),
        "folder/delete" => store.folder_delete(str_of(&v, "id")).map(ok),
        "search" => Ok(Value::Array(store.search(str_of(&v, "query")))),
        "settings" => store.set_settings(v).map(ok),
        "lock/set" => store.set_password(str_of(&v, "password")).map(ok),
        "lock/unlock" => store.unlock(str_of(&v, "password")).map(ok),
        "lock/relock" => {
            store.relock();
            Ok(json!({ "ok": true }))
        }
        "lock/change" => store.change_password(str_of(&v, "old"), str_of(&v, "new")).map(ok),
        "lock/note" => store.lock_note(str_of(&v, "id")),
        "lock/remove" => store.remove_lock(str_of(&v, "id")),
        _ => Err(format!("неизвестный запрос: {path}")),
    }
}

/// Отдаёт файл интерфейса или вложение, либо выполняет запрос `/api/...`.
pub fn handle(store: &mut Store, method: &str, path: &str, query: &str, body: &[u8]) -> Reply {
    if method == "GET" {
        match path {
            "/" | "/index.html" => return html(INDEX, store.english()),
            "/app.js" => return file("text/javascript; charset=utf-8", APP_JS.to_vec()),
            "/styles.css" => return file("text/css; charset=utf-8", APP_CSS.to_vec()),
            "/quick.html" => return html(QUICK_HTML, store.english()),
            "/quick.js" => return file("text/javascript; charset=utf-8", QUICK_JS.to_vec()),
            "/emoji.json" => return file("application/json", EMOJI.to_vec()),
            "/licenses.json" => return file("application/json", LICENSES.to_vec()),
            "/icon.png" => return file("image/png", ICON.to_vec()),
            _ => {}
        }
        if let Some(name) = path.strip_prefix("/assets/") {
            return match store.read_asset(name) {
                Some(d) => file(mime_of(name), d),
                None => not_found(),
            };
        }
        return not_found();
    }
    let Some(route) = path.strip_prefix("/api/") else {
        return not_found();
    };
    if route == "asset" {
        let (ext, canvas) = (param(query, "ext"), param(query, "canvas"));
        let added = if canvas.is_empty() {
            store.add_asset(&ext, &param(query, "note"), body)
        } else {
            store.add_canvas_asset(&ext, &canvas, body)
        };
        return json_reply(added.map(|name| json!({ "name": name })));
    }
    let v = if body.is_empty() {
        Ok(json!({}))
    } else {
        serde_json::from_slice::<Value>(body).map_err(|e| e.to_string())
    };
    json_reply(v.and_then(|v| call(store, route, v)))
}
