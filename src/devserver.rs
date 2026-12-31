//! Только для разработки и тестов (не Windows): то же ядро по HTTP на 127.0.0.1.

use crate::{api, backup, export, preview, rates, store::Store, yadisk};
use serde_json::json;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex},
};

fn serve(store: &Mutex<Store>, stream: TcpStream) -> std::io::Result<()> {
    let mut r = BufReader::new(stream.try_clone()?);
    let mut line = String::new();
    r.read_line(&mut line)?;
    let mut parts = line.split_whitespace();
    let (method, target) = (
        parts.next().unwrap_or("").to_string(),
        parts.next().unwrap_or("/").to_string(),
    );
    let mut len = 0usize;
    loop {
        let mut h = String::new();
        r.read_line(&mut h)?;
        if h.trim().is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            if k.eq_ignore_ascii_case("content-length") {
                len = v.trim().parse().unwrap_or(0);
            }
        }
    }
    let mut body = vec![0; len];
    r.read_exact(&mut body)?;
    let (path, query) = target.split_once('?').unwrap_or((&target, ""));
    let reply = if path == "/api/os/export-many" {
        let done = serde_json::from_slice::<export::Plan>(&body).map_err(|e| e.to_string()).and_then(|plan| {
            let store = store.lock().unwrap();
            let out = store.dir.join("export-test");
            std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
            let target = out.join(format!("{}.{}", plan.root, plan.extension()));
            export::write(plan, &target, |name| store.read_asset(name))
        });
        api::json_reply(done)
    } else if path == "/api/os/autostart" {
        // Реестра здесь нет: переключатель запоминается до конца проверки.
        static ON: AtomicBool = AtomicBool::new(false);
        if api::param(query, "action") == "set" {
            ON.store(api::param(query, "on") == "1", Ordering::Relaxed);
        }
        api::json_reply(Ok(json!({ "on": ON.load(Ordering::Relaxed) })))
    } else if path == "/api/os/backup" {
        // Системных окон здесь нет: папку и архив называет проверка.
        let data = store.lock().unwrap().dir.clone();
        let dir = backup::folder(&data, &data.with_extension("backups"));
        let given = api::percent_decode(&api::param(query, "path"));
        api::json_reply(match api::param(query, "action").as_str() {
            "folder" => backup::move_to(&data, &data, given.as_ref(), &api::param(query, "date")),
            "pick" if given.is_empty() => Ok(json!({ "picked": false })),
            "pick" => backup::pick(given.as_ref()),
            "open" => Ok(json!({ "ok": true, "stub": true })),
            action => backup::run(action, &api::param(query, "date"), &body, store, &dir),
        })
    } else if let Some(op) = path.strip_prefix("/api/os/") {
        eprintln!("os: {op} {query} ({} байт)", body.len());
        api::json_reply(Ok(json!({ "ok": true, "stub": true })))
    } else if path == "/api/preview" {
        preview::reply(&body)
    } else if path == "/api/disk/preview" {
        let config = store.lock().unwrap().dir.clone();
        yadisk::thumbnail(&config, query)
    } else if path == "/api/disk" {
        let config = store.lock().unwrap().dir.clone();
        yadisk::reply(&config, &body)
    } else if path == "/api/rates" {
        let cache = store.lock().unwrap().dir.join("rates.json");
        rates::reply(&cache)
    } else {
        api::handle(&mut store.lock().unwrap(), &method, path, query, &body)
    };
    let mut w = stream;
    write!(
        w,
        "HTTP/1.1 {} X\r\nContent-Type: {}\r\nContent-Length: {}\r\nContent-Security-Policy: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        reply.status,
        reply.mime,
        reply.body.len(),
        api::CSP
    )?;
    w.write_all(&reply.body)
}

pub fn run() {
    let dir = std::env::args().nth(1).unwrap_or_else(|| "devdata".into());
    let port = std::env::args().nth(2).unwrap_or_else(|| "8765".into());
    let store = Arc::new(Mutex::new(Store::open(dir.into()).expect("не удалось открыть хранилище")));
    let listener = TcpListener::bind(format!("127.0.0.1:{port}")).expect("порт занят");
    eprintln!("http://127.0.0.1:{port}/");
    // Браузер открывает запасные соединения без запроса, поэтому по потоку на соединение.
    for stream in listener.incoming().flatten() {
        let store = store.clone();
        std::thread::spawn(move || {
            let _ = serve(&store, stream);
        });
    }
}
