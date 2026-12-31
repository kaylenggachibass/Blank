//! Резервная копия: всё хранилище складывается в один ZIP-архив, и из него же восстанавливается.
//! Файлы копируются как есть, поэтому зашифрованное остаётся зашифрованным:
//! пароль спрашивается только при восстановлении.

use crate::api::str_of;
use crate::export;
use crate::store::{self, now_ms, Store, R};
use crate::vault::VaultFile;
use serde_json::{json, Value};
use std::fs;
use std::io::{self, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use zip::{ZipArchive, ZipWriter};

/// Из чего состоит хранилище. Заметки идут раньше вложений: у скопированной заметки вложения уже на месте.
const FOLDERS: [&str; 4] = ["notes", "canvases", "assets", "backup"];
const FILES: [&str; 5] = ["folders.json", "folders.damaged.json", "settings.json", "vault.json", "lock.json"];
const MARKER: &str = "blank-backup.json";
const DAILY: &str = "Blank-backup-";
const SAFETY: &str = "Blank-before-restore-";

/// Копия и восстановление не идут одновременно.
static BUSY: Mutex<()> = Mutex::new(());
/// Архив, выбранный для восстановления: сама страница путей не задаёт.
static PICKED: Mutex<Option<PathBuf>> = Mutex::new(None);

fn hold<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn failed(e: impl std::fmt::Display) -> String {
    format!("Не удалось сделать резервную копию: {e}")
}

fn unrestored(e: impl std::fmt::Display) -> String {
    format!("Не удалось восстановить из копии: {e}")
}

/// Папка для копий: выбранная в настройках или обычная.
pub fn folder(config: &Path, fallback: &Path) -> PathBuf {
    fs::read_to_string(config.join("backup.txt"))
        .ok()
        .map(|s| PathBuf::from(s.trim()))
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| fallback.to_path_buf())
}

fn set_folder(config: &Path, data: &Path, chosen: &Path) -> R<()> {
    // Копия внутри копируемых папок росла бы с каждым днём.
    if FOLDERS.iter().any(|name| chosen.starts_with(data.join(name))) {
        return Err("Выберите папку вне папки с заметками".into());
    }
    fs::create_dir_all(config).map_err(failed)?;
    store::write_atomic(&config.join("backup.txt"), chosen.to_string_lossy().as_bytes())
}

/// Что-то только что закрыли паролем, а в прежних архивах оно лежит открытым: копия делается заново,
/// а архивы «перед восстановлением» удаляются.
fn refresh(data: &Path, dir: &Path, date: &str) -> R<Value> {
    let old: Vec<PathBuf> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            name.starts_with(SAFETY) && name.ends_with(".zip")
        })
        .map(|e| e.path())
        .collect();
    if old.is_empty() && copies(dir).is_empty() {
        return Ok(status(dir));
    }
    let mut result = make(data, dir, date, true)?;
    for path in old {
        let _ = fs::remove_file(path);
    }
    result["refreshed"] = true.into();
    Ok(result)
}

/// Новая папка для копий: копия появляется в ней сразу.
pub fn move_to(config: &Path, data: &Path, chosen: &Path, date: &str) -> R<Value> {
    set_folder(config, data, chosen)?;
    make(data, chosen, date, false)
}

/// Имя из одной части: ни выйти из папки, ни назначить диск им нельзя.
fn safe(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        && !name.chars().any(char::is_control)
}

/// Только то, из чего состоит хранилище: распаковка не выйдет за его пределы.
fn belongs(name: &str) -> bool {
    FILES.contains(&name)
        || name.split_once('/').is_some_and(|(folder, file)| FOLDERS.contains(&folder) && safe(file))
}

/// Файлы хранилища: имя в архиве и место на диске. Временные и посторонние не берутся.
fn stored(data: &Path) -> R<Vec<(String, PathBuf)>> {
    let mut out = Vec::new();
    for folder in FOLDERS {
        let entries = match fs::read_dir(data.join(folder)) {
            Ok(entries) => entries,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(failed(e)),
        };
        for entry in entries {
            let entry = entry.map_err(failed)?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if safe(&name) && !name.ends_with(".tmp") && !name.ends_with(".part") && entry.path().is_file() {
                out.push((format!("{folder}/{name}"), entry.path()));
            }
        }
    }
    for name in FILES {
        let path = data.join(name);
        if path.is_file() {
            out.push((name.into(), path));
        }
    }
    Ok(out)
}

/// Сколько в наборе заметок и холстов.
fn count(files: &[(String, PathBuf)]) -> u64 {
    files
        .iter()
        .filter(|(name, _)| (name.starts_with("notes/") || name.starts_with("canvases/")) && name.ends_with(".json"))
        .count() as u64
}

fn open(path: &Path) -> Option<ZipArchive<io::BufReader<fs::File>>> {
    ZipArchive::new(io::BufReader::new(fs::File::open(path).ok()?)).ok()
}

fn entry(zip: &mut ZipArchive<io::BufReader<fs::File>>, name: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    // Описание и файл шифра малы: большего под этими именами быть не должно.
    zip.by_name(name).ok()?.take(1 << 20).read_to_end(&mut out).ok()?;
    Some(out)
}

fn marker(path: &Path) -> Option<Value> {
    let v: Value = serde_json::from_slice(&entry(&mut open(path)?, MARKER)?).ok()?;
    (v["app"] == "Blank" && v["format"] == 1).then_some(v)
}

/// Архив пишется рядом, читается целиком и только потом получает своё имя.
fn pack(files: &[(String, PathBuf)], target: &Path) -> R<()> {
    let temp = target.with_extension("part");
    let result = (|| {
        let mut zip = ZipWriter::new(BufWriter::new(fs::File::create(&temp).map_err(failed)?));
        let about = json!({
            "app": "Blank",
            "format": 1,
            "version": env!("CARGO_PKG_VERSION"),
            "created": now_ms(),
            "notes": count(files),
        });
        zip.start_file(MARKER, export::options(MARKER, 0)).map_err(failed)?;
        zip.write_all(about.to_string().as_bytes()).map_err(failed)?;
        for (name, path) in files {
            let mut file = match fs::File::open(path) {
                // Пока копировали остальное, программа могла убрать ненужный файл.
                Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                other => other.map_err(failed)?,
            };
            let size = file.metadata().map_err(failed)?.len();
            zip.start_file(name.as_str(), export::options(name, size as usize)).map_err(failed)?;
            io::copy(&mut file, &mut zip).map_err(failed)?;
        }
        let out = zip.finish().map_err(failed)?.into_inner().map_err(failed)?;
        out.sync_all().map_err(failed)?;
        drop(out);
        // Контрольные суммы сверяются при чтении.
        let mut zip = open(&temp).ok_or_else(|| failed("архив не открывается"))?;
        for i in 0..zip.len() {
            io::copy(&mut zip.by_index(i).map_err(failed)?, &mut io::sink()).map_err(failed)?;
        }
        drop(zip);
        fs::rename(&temp, target).map_err(failed)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

/// Ежедневные копии в папке, от старой к новой. Чужие файлы сюда не попадают.
fn copies(dir: &Path) -> Vec<PathBuf> {
    let date = |name: &str| {
        name.strip_prefix(DAILY)
            .and_then(|rest| rest.strip_suffix(".zip"))
            .is_some_and(|date| date.len() == 10 && stamp_ok(date))
    };
    let mut found: Vec<PathBuf> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| date(&e.file_name().to_string_lossy()))
        .map(|e| e.path())
        .collect();
    found.sort();
    found
}

/// Дату и время присылает страница (у неё местные), и они попадают в имя файла.
fn stamp_ok(stamp: &str) -> bool {
    (10..=20).contains(&stamp.len()) && stamp.bytes().all(|b| b.is_ascii_digit() || b == b'-')
}

pub fn status(dir: &Path) -> Value {
    let last = copies(dir).pop().map(|path| {
        let about = marker(&path).unwrap_or_default();
        json!({
            "size": fs::metadata(&path).map(|m| m.len()).unwrap_or(0),
            "created": about["created"],
            "notes": about["notes"],
        })
    });
    json!({ "dir": dir.display().to_string(), "last": last })
}

/// `force` — кнопка «Сделать сейчас»: без неё копия делается только первой за день.
pub fn make(data: &Path, dir: &Path, date: &str, force: bool) -> R<Value> {
    if date.len() != 10 || !stamp_ok(date) {
        return Err(failed("неверная дата"));
    }
    let _busy = hold(&BUSY);
    let target = dir.join(format!("{DAILY}{date}.zip"));
    if !force && target.is_file() {
        return Ok(status(dir));
    }
    let files = stored(data)?;
    // Пустое хранилище (новый компьютер, ещё не скачанная облачная папка) не вытесняет копию с заметками.
    if count(&files) == 0 {
        return match force {
            true => Err("Заметок пока нет: копировать нечего".into()),
            false => Ok(status(dir)),
        };
    }
    fs::create_dir_all(dir).map_err(failed)?;
    pack(&files, &target)?;
    // Новая копия проверена — прежние больше не нужны.
    for old in copies(dir).into_iter().filter(|old| *old != target) {
        let _ = fs::remove_file(old);
    }
    Ok(status(dir))
}

/// Описание архива и его файл шифра; чужой или повреждённый архив не принимается.
fn inspect(path: &Path) -> R<(Value, Option<VaultFile>)> {
    let bad = || "Это не резервная копия Blank или архив повреждён".to_string();
    let about = marker(path).ok_or_else(bad)?;
    let mut zip = open(path).ok_or_else(bad)?;
    let known = |n: &str| n == MARKER || belongs(n) || n.strip_suffix('/').is_some_and(|d| FOLDERS.contains(&d));
    if !zip.file_names().all(|n| n.is_ok_and(|n| known(&n))) {
        return Err(bad());
    }
    // Повреждённый файл шифра означает «под паролем», а не «открыто».
    let vault = zip
        .index_for_name("vault.json")
        .is_some()
        .then(|| entry(&mut zip, "vault.json").and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default());
    Ok((about, vault))
}

/// Проверяет выбранный архив и запоминает его для восстановления.
pub fn pick(path: &Path) -> R<Value> {
    let (about, vault) = inspect(path)?;
    *hold(&PICKED) = Some(path.to_path_buf());
    Ok(json!({ "picked": true, "created": about["created"], "notes": about["notes"], "encrypted": vault.is_some() }))
}

fn unpack(path: &Path, to: &Path) -> R<()> {
    let mut zip = open(path).ok_or_else(|| unrestored("архив не открывается"))?;
    for name in ["notes", "assets"] {
        fs::create_dir_all(to.join(name)).map_err(unrestored)?;
    }
    for i in 0..zip.len() {
        let mut item = zip.by_index(i).map_err(unrestored)?;
        let name = item.name().map_err(unrestored)?.into_owned();
        if !belongs(&name) {
            continue;
        }
        let target = to.join(&name);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(unrestored)?;
        }
        let mut file = fs::File::create(&target).map_err(unrestored)?;
        io::copy(&mut item, &mut file).map_err(unrestored)?;
        file.sync_all().map_err(unrestored)?;
    }
    Ok(())
}

/// Меняет папки и файлы местами; если хоть что-то не переносится, всё возвращается как было.
fn swap(data: &Path, new: &Path, old: &Path) -> R<()> {
    fs::create_dir_all(old).map_err(unrestored)?;
    let mut done: Vec<(PathBuf, PathBuf)> = Vec::new();
    for item in FOLDERS.iter().chain(&FILES) {
        for (from, to) in [(data.join(item), old.join(item)), (new.join(item), data.join(item))] {
            if !from.exists() {
                continue;
            }
            if let Err(e) = fs::rename(&from, &to) {
                for (from, to) in done.iter().rev() {
                    let _ = fs::rename(to, from);
                }
                return Err(unrestored(e));
            }
            done.push((from, to));
        }
    }
    Ok(())
}

fn replace(path: &Path, data: &Path) -> R<()> {
    let id = store::new_id();
    let (new, old) = (data.join(format!(".restore-new-{id}")), data.join(format!(".restore-old-{id}")));
    let result = unpack(path, &new).and_then(|()| swap(data, &new, &old));
    let _ = fs::remove_dir_all(&new);
    if result.is_ok() {
        let _ = fs::remove_dir_all(&old);
    } else {
        let _ = fs::remove_dir(&old); // только пустую: то, что не вернулось на место, не теряем
    }
    result
}

/// Заменяет хранилище содержимым выбранного архива. Нынешнее состояние сначала уходит в отдельный архив.
fn restore(store: &mut Store, safety: &Path, password: &str, stamp: &str) -> R<Value> {
    let path = hold(&PICKED).clone().ok_or("Сначала выберите копию")?;
    let _busy = hold(&BUSY);
    let (_, vault) = inspect(&path)?;
    let key = match &vault {
        Some(v) if v.wrapped.is_empty() => return Err("Файл vault.json повреждён или ещё не скачан из облака".into()),
        Some(v) => Some(v.unwrap(password)?),
        None => None,
    };
    let data = store.dir.clone();
    let files = stored(&data)?;
    let mut saved = None;
    if count(&files) > 0 {
        if !stamp_ok(stamp) {
            return Err(unrestored("неверная дата"));
        }
        fs::create_dir_all(safety).map_err(unrestored)?;
        let mut target = safety.join(format!("{SAFETY}{stamp}.zip"));
        for n in 2.. {
            if !target.exists() {
                break;
            }
            target = safety.join(format!("{SAFETY}{stamp}-{n}.zip"));
        }
        pack(&files, &target)?;
        saved = Some(target.display().to_string());
    }
    replace(&path, &data)?;
    *store = Store::open(data)?;
    if let Some(key) = key {
        store.vault_unlock_key(key);
    }
    *hold(&PICKED) = None;
    Ok(json!({ "ok": true, "saved": saved }))
}

/// Действия, которым не нужны системные окна.
pub fn run(action: &str, date: &str, body: &[u8], store: &Mutex<Store>, dir: &Path) -> R<Value> {
    match action {
        "status" => Ok(status(dir)),
        "daily" | "now" | "refresh" => {
            // Пока идёт копия, хранилище не занято: заметками можно пользоваться.
            let data = hold(store).dir.clone();
            match action {
                "refresh" => refresh(&data, dir, date),
                _ => make(&data, dir, date, action == "now"),
            }
        }
        "restore" => {
            let v: Value = serde_json::from_slice(body).unwrap_or_default();
            restore(&mut hold(store), dir, str_of(&v, "password"), date)
        }
        _ => Err("Неизвестная команда".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> PathBuf {
        std::env::temp_dir().join(format!("blank-backup-{}", store::new_id()))
    }

    fn put(dir: &Path, name: &str, text: &str) {
        let path = dir.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    #[test]
    fn keeps_one_checked_copy_and_never_replaces_it_with_nothing() {
        let (data, dir) = (temp(), temp());
        fs::create_dir_all(data.join("notes")).unwrap();
        make(&data, &dir, "2026-12-30", false).unwrap();
        assert!(copies(&dir).is_empty(), "пустое хранилище не копируется");
        put(&data, "notes/a.json", "{}");
        put(&data, "notes/a.json.tmp", "обрывок");
        put(&data, "чужое.txt", "не наше");
        make(&data, &dir, "2026-12-30", false).unwrap();
        put(&dir, "Blank-backup-мои заметки.zip", "файл пользователя");
        let first = dir.join("Blank-backup-2026-12-30.zip");
        let zip = open(&first).unwrap();
        let mut names: Vec<_> = zip.file_names().map(|n| n.unwrap().into_owned()).collect();
        names.sort();
        assert_eq!(names, [MARKER, "notes/a.json"]);
        // Тот же день: копия не переделывается.
        put(&data, "notes/b.json", "{}");
        assert_eq!(make(&data, &dir, "2026-12-30", false).unwrap()["last"]["notes"], 1);
        assert_eq!(make(&data, &dir, "2026-12-31", false).unwrap()["last"]["notes"], 2);
        assert!(!first.exists() && dir.join("Blank-backup-мои заметки.zip").exists());
        fs::remove_dir_all(data.join("notes")).unwrap();
        make(&data, &dir, "2027-01-01", false).unwrap();
        assert_eq!(status(&dir)["last"]["notes"], 2);
        assert!(make(&data, &dir, "2027-01-01", true).is_err());
        assert!(make(&data, &dir, "../../x", true).is_err());
        let _ = (fs::remove_dir_all(data), fs::remove_dir_all(dir));
    }

    #[test]
    fn restores_encrypted_store_only_with_its_password() {
        let (old, new, dir) = (temp(), temp(), temp());
        let mut a = Store::open(old.clone()).unwrap();
        let id = a.create("notes", None).unwrap()["id"].as_str().unwrap().to_string();
        a.vault_enable("secret-пароль").unwrap();
        make(&old, &dir, "2026-12-30", false).unwrap();
        let copy = copies(&dir).pop().unwrap();

        // Другой компьютер со своей заметкой.
        let b = Mutex::new(Store::open(new.clone()).unwrap());
        let kept = b.lock().unwrap().create("notes", None).unwrap()["id"].as_str().unwrap().to_string();
        assert_eq!(pick(&copy).unwrap()["encrypted"], true);
        let body = |p: &str| json!({ "password": p }).to_string().into_bytes();
        assert_eq!(run("restore", "2026-12-31-120000", &body("не тот"), &b, &dir).unwrap_err(), "Неверный пароль");
        assert!(new.join("notes").join(format!("{kept}.json")).exists() && !new.join("vault.json").exists());
        let done = run("restore", "2026-12-31-120000", &body("secret-пароль"), &b, &dir).unwrap();
        {
            let store = b.lock().unwrap();
            assert!(!store.is_sealed() && store.note(&id).is_ok() && store.note(&kept).is_err());
        }
        // Прежнее состояние лежит рядом, и лишних папок в хранилище не осталось.
        let saved = PathBuf::from(done["saved"].as_str().unwrap());
        assert!(open(&saved).unwrap().index_for_name(&format!("notes/{kept}.json")).is_some());
        assert!(fs::read_dir(&new).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().starts_with(".restore")));
        // После пароля открытые архивы не остаются.
        assert_eq!(run("refresh", "2026-12-31", b"", &b, &dir).unwrap()["refreshed"], true);
        assert!(!saved.exists() && copies(&dir).len() == 1);
        let _ = (fs::remove_dir_all(old), fs::remove_dir_all(new), fs::remove_dir_all(dir));
    }

    #[test]
    fn refuses_foreign_archives() {
        let dir = temp();
        fs::create_dir_all(&dir).unwrap();
        for (i, names) in [vec!["readme.txt"], vec![MARKER, "../x.json"], vec![MARKER, "notes/../../x"]].into_iter().enumerate() {
            let path = dir.join(format!("{i}.zip"));
            let mut zip = ZipWriter::new(fs::File::create(&path).unwrap());
            for name in names {
                zip.start_file(name, export::options(name, 0)).unwrap();
                zip.write_all(br#"{"app":"Blank","format":1}"#).unwrap();
            }
            zip.finish().unwrap();
            assert!(pick(&path).is_err(), "{i}");
        }
        let _ = fs::remove_dir_all(dir);
    }
}
