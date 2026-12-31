//! Хранилище: по одному JSON-файлу на заметку, вложения отдельными файлами.
//! Запись атомарная (во временный файл и переименование).

use crate::crypto::{self, Key, LockFile};
use crate::vault::{self, VaultFile};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

pub type R<T> = Result<T, String>;

pub const DEFAULT_FOLDER: &str = "notes";
const TRASH_DAYS: u64 = 30;
const DAY_MS: u64 = 86_400_000;
const SEALED: &str = "Сначала введите пароль шифрования";

#[derive(Serialize, Deserialize, Clone, Default, PartialEq)]
#[serde(default)]
pub struct Item {
    pub kind: String,
    pub src: String,
    pub name: String,
}

/// Всё, что шифруется у заблокированной заметки.
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct Content {
    pub html: String,
    pub text: String,
    pub snippet: String,
    pub tags: Vec<String>,
    pub items: Vec<Item>,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct Note {
    pub id: String,
    pub folder: String,
    pub title: String,
    pub content: Content,
    pub assets: Vec<String>,
    pub pinned: bool,
    pub created: u64,
    pub modified: u64,
    pub deleted: Option<u64>,
    pub sealed: Option<String>,
    /// Аватарка у заголовка: "a:файл", "e:эмодзи" или "i:значок".
    #[serde(skip_serializing_if = "String::is_empty")]
    pub avatar: String,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct Folder {
    pub id: String,
    pub name: String,
    pub parent: Option<String>,
    /// Если задано, это смарт-папка: заметки с этими тегами.
    pub tags: Option<Vec<String>>,
    pub match_all: bool,
    /// Свой значок: "e:эмодзи" или "i:значок".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    /// Место среди соседей, если папки расставляли вручную.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub order: Option<u32>,
}

/// Бесконечный холст: свободно расположенные заметки, тексты и файлы.
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct Canvas {
    pub id: String,
    pub name: String,
    pub items: Vec<Value>,
    pub assets: Vec<String>,
    pub view: Value,
    pub created: u64,
    pub modified: u64,
}

#[derive(Deserialize)]
pub struct SaveInput {
    pub id: String,
    pub title: String,
    pub content: Content,
    pub assets: Vec<String>,
    /// Время версии, с которой начинал редактор (0 — не проверять).
    #[serde(default)]
    pub base: u64,
    #[serde(default)]
    pub locked: bool,
}

type Stamp = Option<(SystemTime, u64)>;

struct Entry {
    note: Note,
    stamp: Stamp,
}

/// Имена вложений, на которые ссылается разметка заметки.
fn linked(html: &str) -> impl Iterator<Item = &str> {
    html.split("assets/")
        .skip(1)
        .map(|rest| {
            let end = rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '.')).unwrap_or(rest.len());
            &rest[..end]
        })
        .filter(|a| valid_asset(a))
}

pub struct Store {
    pub dir: PathBuf,
    notes: HashMap<String, Entry>,
    folders: Vec<Folder>,
    settings: Value,
    lock: Option<LockFile>,
    key: Option<Key>,
    /// Шифрование всего хранилища: файл настроек шифра и ключ, если он известен.
    vault: Option<VaultFile>,
    vault_key: Option<Key>,
    /// Количество файлов заметок, которые не удалось прочитать.
    pub broken: usize,
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Язык системы, когда в настройках он не выбран: по-русски там, где Windows сама на русском
/// или близком к нему, иначе по-английски.
#[cfg(windows)]
pub fn system_english() -> bool {
    let primary = unsafe { windows_sys::Win32::Globalization::GetUserDefaultUILanguage() } & 0x3ff;
    // русский, белорусский, казахский
    !matches!(primary, 0x19 | 0x23 | 0x3f)
}

#[cfg(not(windows))]
pub fn system_english() -> bool {
    false
}

/// Надпись на нужном языке.
pub fn pick<'a>(english: bool, ru: &'a str, en: &'a str) -> &'a str {
    if english {
        en
    } else {
        ru
    }
}

pub fn new_id() -> String {
    crypto::random::<10>().iter().map(|b| format!("{b:02x}")).collect()
}

pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 40 && id.bytes().all(|b| b.is_ascii_alphanumeric())
}

pub fn valid_asset(name: &str) -> bool {
    match name.split_once('.') {
        Some((id, ext)) => {
            valid_id(id) && !ext.is_empty() && ext.len() <= 10 && ext.bytes().all(|b| b.is_ascii_alphanumeric())
        }
        None => false,
    }
}

pub fn write_atomic(path: &Path, data: &[u8]) -> R<()> {
    let tmp = path.with_extension(format!(
        "{}.tmp",
        path.extension().and_then(|e| e.to_str()).unwrap_or("")
    ));
    let res = (|| {
        use std::io::Write;
        let mut f = fs::File::create(&tmp)?;
        f.write_all(data)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, path)
    })();
    res.map_err(|e| format!("Не удалось записать {}: {e}", path.display()))
}

/// Куда переносить хранилище: в саму выбранную папку, если она пуста или уже хранилище,
/// иначе в подпапку «Blank», чтобы не разбрасывать файлы.
pub fn pick_target(chosen: &Path) -> PathBuf {
    let is_store = chosen.join("notes").is_dir() && chosen.join("assets").is_dir();
    let empty = fs::read_dir(chosen).is_ok_and(|mut d| d.next().is_none());
    if is_store || empty {
        chosen.to_path_buf()
    } else {
        chosen.join("Blank")
    }
}

fn stamp(path: &Path) -> Stamp {
    let m = fs::metadata(path).ok()?;
    Some((m.modified().ok()?, m.len()))
}

fn read_json<T: for<'a> Deserialize<'a>>(path: &Path) -> Option<T> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

fn read_with<T: for<'a> Deserialize<'a>>(key: Option<&Key>, path: &Path) -> Option<T> {
    serde_json::from_slice(&vault::open(key, fs::read(path).ok()?)?).ok()
}

fn read_vault(dir: &Path) -> Option<VaultFile> {
    let path = dir.join("vault.json");
    // Повреждённый или ещё не скачанный файл шифра означает «закрыто», а не «открыто».
    path.exists().then(|| read_json(&path).unwrap_or_default())
}

pub fn valid_icon(v: &str) -> bool {
    // «i:ключ#rrggbb» — значок своего цвета, «i:#rrggbb» — обычный значок папки этого цвета.
    let colored = v.len() > 7
        && v.is_char_boundary(v.len() - 7)
        && v[v.len() - 7..].starts_with('#')
        && v[v.len() - 6..].bytes().all(|b| b.is_ascii_hexdigit());
    let base = if colored { &v[..v.len() - 7] } else { v };
    match base.split_once(':') {
        Some(("e", e)) => !e.is_empty() && e.len() <= 40,
        Some(("i", i)) => (colored || !i.is_empty()) && i.len() <= 30 && i.bytes().all(|b| b.is_ascii_alphanumeric()),
        Some(("a", a)) => valid_asset(a),
        _ => false,
    }
}

fn norm_char(c: char) -> char {
    match c {
        // Быстрый путь для обычных букв: поиск идёт по всему тексту всех заметок.
        ' ' | 'a'..='z' | 'а'..='я' | '0'..='9' => c,
        'А'..='Я' => char::from_u32(c as u32 + 32).unwrap_or(c),
        'ё' | 'Ё' => 'е',
        _ => c.to_lowercase().next().unwrap_or(c),
    }
}

fn norm(s: &str) -> String {
    s.chars().map(norm_char).collect()
}

impl Store {
    pub fn open(dir: PathBuf) -> R<Store> {
        for sub in ["notes", "assets"] {
            fs::create_dir_all(dir.join(sub)).map_err(|e| format!("Нет доступа к {}: {e}", dir.display()))?;
        }
        let mut s = Store {
            notes: HashMap::new(),
            folders: Vec::new(),
            settings: json!({}),
            lock: None,
            key: None,
            vault: None,
            vault_key: None,
            broken: 0,
            dir,
        };
        s.load_side_files();
        s.scan();
        s.purge_trash()?;
        Ok(s)
    }

    /// Хранилище зашифровано, а ключа нет: ничего не читаем и, главное, не пишем.
    pub fn is_sealed(&self) -> bool {
        self.vault.is_some() && self.vault_key.is_none()
    }

    fn read(&self, path: &Path) -> Option<Vec<u8>> {
        vault::open(self.vault_key.as_ref(), fs::read(path).ok()?)
    }

    fn read_json<T: for<'a> Deserialize<'a>>(&self, path: &Path) -> Option<T> {
        read_with(self.vault_key.as_ref(), path)
    }

    fn write(&self, path: &Path, data: &[u8]) -> R<()> {
        if self.vault.is_none() {
            return write_atomic(path, data);
        }
        let key = self.vault_key.as_ref().ok_or(SEALED)?;
        write_atomic(path, &vault::seal(key, data)?)
    }

    fn load_side_files(&mut self) {
        let vault = read_vault(&self.dir);
        // Шифрование включили, выключили или сменили на другом компьютере.
        if vault.as_ref().is_none_or(|v| self.vault_key.is_some_and(|k| !v.fits(&k))) {
            self.vault_key = None;
        }
        self.vault = vault;
        let folders_path = self.dir.join("folders.json");
        match self.read_json::<Vec<Folder>>(&folders_path) {
            Some(f) => self.folders = f,
            None => {
                // Повреждённый файл не затираем молча.
                if folders_path.exists() && !self.is_sealed() {
                    let _ = fs::copy(&folders_path, self.dir.join("folders.damaged.json"));
                }
            }
        }
        if !self.folders.iter().any(|f| f.id == DEFAULT_FOLDER) {
            self.folders.insert(
                0,
                Folder {
                    id: DEFAULT_FOLDER.into(),
                    name: "Заметки".into(),
                    ..Default::default()
                },
            );
        }
        self.settings = self.read_json(&self.dir.join("settings.json")).unwrap_or_else(|| json!({}));
        self.lock = read_json(&self.dir.join("lock.json"));
    }

    /// Перечитывает изменившиеся на диске файлы (синхронизация через облачную папку).
    fn scan(&mut self) -> bool {
        let mut changed = false;
        let mut seen = HashSet::new();
        self.broken = 0;
        if self.is_sealed() {
            let had = !self.notes.is_empty();
            self.notes.clear();
            return had;
        }
        let key = self.vault_key;
        let Ok(rd) = fs::read_dir(self.dir.join("notes")) else {
            return false;
        };
        let files: Vec<(String, PathBuf)> = rd
            .flatten()
            .filter_map(|e| {
                let path = e.path();
                if path.extension().and_then(|x| x.to_str()) != Some("json") {
                    return None;
                }
                let id = path.file_stem().and_then(|x| x.to_str())?.to_string();
                valid_id(&id).then_some((id, path))
            })
            .collect();

        // Тысячи мелких файлов (да ещё под антивирусом) читаются заметно быстрее в несколько потоков.
        let notes = &self.notes;
        let load = |(id, path): &(String, PathBuf)| {
            let st = stamp(path);
            let same = notes.get(id).is_some_and(|old| old.stamp == st);
            let note = if same { None } else { Some(read_with::<Note>(key.as_ref(), path)) };
            (id.clone(), st, note)
        };
        let threads = std::thread::available_parallelism().map_or(1, |n| n.get()).min(8);
        let loaded: Vec<_> = if files.len() < 200 || threads < 2 {
            files.iter().map(load).collect()
        } else {
            std::thread::scope(|scope| {
                let load = &load;
                let workers: Vec<_> = files
                    .chunks(files.len().div_ceil(threads))
                    .map(|part| scope.spawn(move || part.iter().map(load).collect::<Vec<_>>()))
                    .collect();
                workers.into_iter().flat_map(|w| w.join().expect("чтение заметок")).collect()
            })
        };

        for (id, st, note) in loaded {
            match note {
                None => {}
                Some(Some(mut note)) => {
                    note.id = id.clone();
                    self.notes.insert(id.clone(), Entry { note, stamp: st });
                    changed = true;
                }
                Some(None) => self.broken += 1,
            }
            seen.insert(id);
        }
        let before = self.notes.len();
        self.notes.retain(|id, _| seen.contains(id));
        changed || before != self.notes.len()
    }

    pub fn refresh(&mut self) -> bool {
        let old_folders = serde_json::to_string(&self.folders).unwrap_or_default();
        self.load_side_files();
        let notes = self.scan();
        notes || old_folders != serde_json::to_string(&self.folders).unwrap_or_default()
    }

    fn note_path(&self, id: &str) -> PathBuf {
        self.dir.join("notes").join(format!("{id}.json"))
    }

    fn persist(&mut self, note: Note) -> R<()> {
        let path = self.note_path(&note.id);
        // Файл изменили снаружи после того, как мы его прочитали: сохраняем чужую версию копией.
        if let Some(old) = self.notes.get(&note.id) {
            let current = stamp(&path);
            if current.is_some() && current != old.stamp {
                match self.read_json::<Note>(&path) {
                    // Облачный клиент мог тронуть только время файла.
                    Some(theirs) if serde_json::to_vec(&theirs).ok() == serde_json::to_vec(&old.note).ok() => {}
                    Some(theirs) => self.keep_conflict_copy(theirs)?,
                    None => {
                        // Нечитаемый файл не затираем бесследно.
                        if let Ok(bytes) = fs::read(&path) {
                            let backup = self.dir.join("backup");
                            fs::create_dir_all(&backup).map_err(|e| e.to_string())?;
                            write_atomic(&backup.join(format!("{}-{}.json", note.id, now_ms())), &bytes)?;
                        }
                    }
                }
            }
        }
        self.write(&path, &serde_json::to_vec(&note).map_err(|e| e.to_string())?)?;
        let st = stamp(&path);
        self.notes.insert(note.id.clone(), Entry { note, stamp: st });
        Ok(())
    }

    fn keep_conflict_copy(&mut self, mut theirs: Note) -> R<()> {
        theirs.id = new_id();
        theirs.title = format!("{} ({})", theirs.title, pick(self.english(), "копия конфликта", "conflicted copy"));
        let path = self.note_path(&theirs.id);
        self.write(&path, &serde_json::to_vec(&theirs).map_err(|e| e.to_string())?)?;
        let st = stamp(&path);
        self.notes.insert(theirs.id.clone(), Entry { note: theirs, stamp: st });
        Ok(())
    }

    fn get(&self, id: &str) -> R<&Note> {
        self.notes.get(id).map(|e| &e.note).ok_or_else(|| "Заметка не найдена".into())
    }

    fn meta(n: &Note) -> Value {
        let locked = n.sealed.is_some();
        let c = &n.content;
        json!({
            "id": n.id, "folder": n.folder, "title": n.title,
            "snippet": c.snippet, "tags": c.tags, "items": c.items,
            "pinned": n.pinned, "created": n.created, "modified": n.modified,
            "deleted": n.deleted, "locked": locked, "avatar": n.avatar,
        })
    }

    pub fn snapshot(&self) -> Value {
        let notes: Vec<Value> = self.notes.values().map(|e| Self::meta(&e.note)).collect();
        json!({
            "folders": self.folders,
            "notes": notes,
            "settings": self.settings,
            "lock": { "hasPassword": self.lock.is_some(), "unlocked": self.key.is_some() },
            "vault": { "enabled": self.vault.is_some(), "sealed": self.is_sealed() },
            "dataDir": self.dir.display().to_string(),
            "broken": self.broken,
            "version": env!("CARGO_PKG_VERSION"),
        })
    }

    fn open_content(&self, n: &Note) -> R<Content> {
        match &n.sealed {
            None => Ok(n.content.clone()),
            Some(s) => {
                let key = self.key.ok_or("locked")?;
                serde_json::from_slice(&crypto::open_str(&key, s)?).map_err(|e| e.to_string())
            }
        }
    }

    fn seal_content(&self, c: &Content) -> R<String> {
        let key = self.key.ok_or("locked")?;
        crypto::seal_str(&key, &serde_json::to_vec(c).map_err(|e| e.to_string())?)
    }

    pub fn note(&self, id: &str) -> R<Value> {
        let n = self.get(id)?;
        if n.sealed.is_some() && self.key.is_none() {
            return Ok(json!({ "meta": Self::meta(n), "needsPassword": true }));
        }
        let c = self.open_content(n)?;
        let mut meta = Self::meta(n);
        meta["size"] = self.size_of(&c.html).into();
        Ok(json!({ "meta": meta, "html": c.html }))
    }

    /// Сколько заметка занимает на диске вместе с тем, что в неё вложено сейчас.
    fn size_of(&self, html: &str) -> u64 {
        let files: HashSet<&str> = linked(html).collect();
        let assets: u64 = files.iter().filter_map(|a| fs::metadata(self.dir.join("assets").join(a)).ok()).map(|m| m.len()).sum();
        assets + html.len() as u64
    }

    pub fn create(&mut self, folder: &str, content: Option<(String, Content, Vec<String>)>) -> R<Value> {
        let folder = if self.folders.iter().any(|f| f.id == folder && f.tags.is_none()) {
            folder
        } else {
            DEFAULT_FOLDER
        };
        let t = now_ms();
        let mut n = Note {
            id: new_id(),
            folder: folder.into(),
            created: t,
            modified: t,
            ..Default::default()
        };
        if let Some((title, content, assets)) = content {
            n.title = title;
            n.content = content;
            n.assets = assets.into_iter().filter(|a| valid_asset(a)).collect();
        }
        for a in linked(&n.content.html) {
            if !n.assets.iter().any(|x| x == a) {
                n.assets.push(a.into());
            }
        }
        let meta = Self::meta(&n);
        let id = n.id.clone();
        self.persist(n)?;
        self.sync_assets(&id)?;
        Ok(meta)
    }

    pub fn save(&mut self, input: SaveInput) -> R<Value> {
        let known = self.notes.get(&input.id).map(|e| e.note.clone());
        let existed = known.is_some();
        let mut n = match known {
            Some(n) => n,
            // Заметку удалили на другом компьютере, пока её редактировали: набранное не теряем.
            None if valid_id(&input.id) && input.base > 0 => {
                let mut n = Note {
                    id: input.id.clone(),
                    folder: DEFAULT_FOLDER.into(),
                    created: now_ms(),
                    ..Default::default()
                };
                if input.locked {
                    n.sealed = Some(self.seal_content(&Content::default())?);
                }
                n
            }
            None => return Err("Заметка не найдена".into()),
        };
        // Список вложений только растёт: отмена удаления и блокировка должны видеть все файлы заметки.
        let mut assets = n.assets.clone();
        for a in input.assets.iter().map(String::as_str).chain(linked(&input.content.html)) {
            if valid_asset(a) && !assets.iter().any(|x| x == a) {
                assets.push(a.into());
            }
        }
        let old = self.open_content(&n)?;
        let changed = !existed || old.html != input.content.html || n.title != input.title;
        if !changed && n.assets == assets {
            return Ok(Self::meta(&n));
        }
        // Пока редактор был открыт, пришла другая версия: оставляем обе.
        if existed && input.base > 0 && n.modified != input.base && old.html != input.content.html {
            self.keep_conflict_copy(n.clone())?;
        }
        n.title = input.title;
        n.assets = assets;
        if changed {
            n.modified = now_ms();
        }
        let locked = n.sealed.is_some();
        let size = self.size_of(&input.content.html);
        if locked {
            n.sealed = Some(self.seal_content(&input.content)?);
            n.content = Content::default();
        } else {
            n.content = input.content;
        }
        let mut meta = Self::meta(&n);
        meta["size"] = size.into();
        let id = n.id.clone();
        self.persist(n)?;
        self.sync_assets(&id)?;
        Ok(meta)
    }

    pub fn set_meta(&mut self, ids: &[String], pinned: Option<bool>, folder: Option<&str>) -> R<()> {
        if let Some(f) = folder {
            if !self.folders.iter().any(|x| x.id == f && x.tags.is_none()) {
                return Err("Нет такой папки".into());
            }
        }
        for id in ids {
            let mut n = self.get(id)?.clone();
            if let Some(p) = pinned {
                n.pinned = p;
            }
            if let Some(f) = folder {
                n.folder = f.into();
                n.deleted = None;
            }
            self.persist(n)?;
        }
        Ok(())
    }

    pub fn trash(&mut self, ids: &[String]) -> R<()> {
        for id in ids {
            let mut n = self.get(id)?.clone();
            n.deleted = Some(now_ms());
            n.pinned = false;
            self.persist(n)?;
        }
        Ok(())
    }

    pub fn restore(&mut self, ids: &[String]) -> R<()> {
        for id in ids {
            let mut n = self.get(id)?.clone();
            n.deleted = None;
            if !self.folders.iter().any(|f| f.id == n.folder) {
                n.folder = DEFAULT_FOLDER.into();
            }
            self.persist(n)?;
        }
        Ok(())
    }

    pub fn delete_forever(&mut self, ids: &[String]) -> R<()> {
        let mut assets = HashSet::new();
        for id in ids {
            if !valid_id(id) {
                continue;
            }
            if let Some(e) = self.notes.remove(id) {
                assets.extend(e.note.assets);
                fs::remove_file(self.note_path(id)).map_err(|e| e.to_string())?;
            }
        }
        let canvases = self.canvases();
        for a in assets {
            if !self.notes.values().any(|e| e.note.assets.contains(&a)) && !canvases.iter().any(|c| c.assets.contains(&a)) {
                let _ = fs::remove_file(self.asset_path(&a));
                let _ = fs::remove_file(self.enc_path(&a));
            }
        }
        Ok(())
    }

    fn purge_trash(&mut self) -> R<()> {
        let limit = now_ms().saturating_sub(TRASH_DAYS * DAY_MS);
        let old: Vec<String> = self
            .notes
            .values()
            .filter(|e| e.note.deleted.is_some_and(|d| d < limit))
            .map(|e| e.note.id.clone())
            .collect();
        self.delete_forever(&old)
    }

    pub fn duplicate(&mut self, id: &str) -> R<Value> {
        let english = self.english();
        let mut n = self.get(id)?.clone();
        n.id = new_id();
        n.title = format!("{} ({})", n.title, pick(english, "копия", "copy"));
        n.pinned = false;
        n.created = now_ms();
        n.modified = n.created;
        let meta = Self::meta(&n);
        self.persist(n)?;
        Ok(meta)
    }

    // ---------- перенос хранилища ----------

    /// Копирует данные в другую папку, ничего не удаляя в исходной и не теряя того,
    /// что уже лежит в новой. Возвращает false, если это та же самая папка.
    pub fn migrate_to(&self, target: &Path) -> R<bool> {
        let io = |e: std::io::Error| format!("Не удалось перенести заметки: {e}");
        if self.is_sealed() {
            return Err(SEALED.into());
        }
        fs::create_dir_all(target).map_err(io)?;
        let from = fs::canonicalize(&self.dir).map_err(io)?;
        let to = fs::canonicalize(target).map_err(io)?;
        if from == to {
            return Ok(false);
        }
        if to.starts_with(&from) {
            return Err("Нельзя выбрать папку внутри текущего хранилища".into());
        }
        let their_vault = read_vault(target);
        let key = self.vault_key.as_ref();
        if let Some(theirs) = &their_vault {
            // Чужое зашифрованное хранилище открываем как есть: пароль спросит программа,
            // а здешние заметки остаются в прежней папке.
            if !key.is_some_and(|k| theirs.fits(k)) {
                return Ok(true);
            }
        }
        let their_lock: Option<LockFile> = read_json(&target.join("lock.json"));
        if let (Some(ours), Some(theirs)) = (&self.lock, &their_lock) {
            let sealed = self.notes.values().any(|e| e.note.sealed.is_some());
            if sealed && (ours.salt != theirs.salt || ours.wrapped != theirs.wrapped) {
                return Err("В выбранной папке заметки с другим паролем. Снимите блокировку с заметок и повторите.".into());
            }
        }
        for sub in ["notes", "assets", "backup", "canvases"] {
            fs::create_dir_all(target.join(sub)).map_err(io)?;
        }
        if their_vault.is_none() && self.vault.is_some() {
            fs::copy(self.dir.join("vault.json"), target.join("vault.json")).map_err(io)?;
        }
        for e in fs::read_dir(self.dir.join("assets")).map_err(io)?.flatten() {
            let dest = target.join("assets").join(e.file_name());
            if !dest.exists() {
                fs::copy(e.path(), dest).map_err(io)?;
            }
        }
        // Заметки и холсты: побеждает более новая версия, вторая остаётся в backup.
        let notes = self.notes.keys().map(|id| format!("notes/{id}.json"));
        let canvases = self.canvas_files().into_iter().map(|id| format!("canvases/{id}.json"));
        for name in notes.chain(canvases) {
            let (source, dest) = (self.dir.join(&name), target.join(&name));
            let ours = fs::read(&source).map_err(io)?;
            let Ok(theirs) = fs::read(&dest) else {
                write_atomic(&dest, &ours)?;
                continue;
            };
            let plain = |raw: &[u8]| vault::open(key, raw.to_vec()).unwrap_or_default();
            let (a, b) = (plain(&ours), plain(&theirs));
            if a == b {
                continue;
            }
            let time = |v: &[u8]| serde_json::from_slice::<Value>(v).ok().and_then(|v| v["modified"].as_u64()).unwrap_or(0);
            let (keep, spare) = if time(&a) >= time(&b) { (&ours, &theirs) } else { (&theirs, &ours) };
            let stem = source.file_stem().and_then(|s| s.to_str()).unwrap_or("note");
            write_atomic(&target.join("backup").join(format!("{stem}-{}.json", now_ms())), spare)?;
            write_atomic(&dest, keep)?;
        }
        let mut folders: Vec<Folder> = read_with(key, &target.join("folders.json")).unwrap_or_default();
        for f in &self.folders {
            if !folders.iter().any(|x| x.id == f.id) {
                folders.push(f.clone());
            }
        }
        let folders = serde_json::to_vec_pretty(&folders).map_err(|e| e.to_string())?;
        match key.filter(|_| self.vault.is_some()) {
            Some(k) => write_atomic(&target.join("folders.json"), &vault::seal(k, &folders)?)?,
            None => write_atomic(&target.join("folders.json"), &folders)?,
        }
        for name in ["settings.json", "lock.json"] {
            let (source, dest) = (self.dir.join(name), target.join(name));
            if source.exists() && !dest.exists() {
                fs::copy(source, dest).map_err(io)?;
            }
        }
        Ok(true)
    }

    // ---------- папки ----------

    fn save_folders(&self) -> R<()> {
        self.write(
            &self.dir.join("folders.json"),
            &serde_json::to_vec_pretty(&self.folders).map_err(|e| e.to_string())?,
        )
    }

    /// Папка `id` и все вложенные в неё.
    fn subtree(&self, id: &str) -> HashSet<String> {
        let mut set = HashSet::from([id.to_string()]);
        loop {
            let before = set.len();
            for f in &self.folders {
                if f.parent.as_ref().is_some_and(|p| set.contains(p)) {
                    set.insert(f.id.clone());
                }
            }
            if set.len() == before {
                return set;
            }
        }
    }

    pub fn folder_create(&mut self, mut f: Folder) -> R<Value> {
        f.id = new_id();
        f.name = f.name.trim().to_string();
        if f.name.is_empty() {
            return Err("Введите название папки".into());
        }
        if f.tags.is_some() || !f.parent.as_ref().is_some_and(|p| self.folders.iter().any(|x| &x.id == p && x.tags.is_none())) {
            f.parent = None;
        }
        let v = serde_json::to_value(&f).map_err(|e| e.to_string())?;
        self.folders.push(f);
        self.save_folders()?;
        Ok(v)
    }

    /// `parent`: None — не менять, Some(None) — в корень.
    pub fn folder_update(
        &mut self,
        id: &str,
        name: Option<&str>,
        parent: Option<Option<String>>,
        tags: Option<Vec<String>>,
        match_all: Option<bool>,
        icon: Option<Option<String>>,
    ) -> R<()> {
        if let Some(Some(i)) = &icon {
            if !valid_icon(i) || i.starts_with("a:") {
                return Err("Такой значок не подходит".into());
            }
        }
        if let Some(Some(p)) = &parent {
            if id == DEFAULT_FOLDER || self.subtree(id).contains(p) {
                return Err("Нельзя переместить папку внутрь неё самой".into());
            }
            if !self.folders.iter().any(|x| &x.id == p && x.tags.is_none()) {
                return Err("Нет такой папки".into());
            }
        }
        let f = self.folders.iter_mut().find(|f| f.id == id).ok_or("Нет такой папки")?;
        if let Some(n) = name.map(str::trim).filter(|n| !n.is_empty()) {
            f.name = n.into();
        }
        if let Some(p) = parent {
            // На новом месте прежний номер ничего не значит.
            if f.parent != p {
                f.order = None;
            }
            f.parent = p;
        }
        if let (Some(t), true) = (tags, f.tags.is_some()) {
            f.tags = Some(t);
        }
        if let Some(m) = match_all {
            f.match_all = m;
        }
        if let Some(i) = icon {
            f.icon = i;
        }
        self.save_folders()
    }

    /// Расставляет соседние папки в порядке `ids`; папка `id` при этом может переехать к другому родителю.
    pub fn folder_arrange(&mut self, id: &str, parent: Option<String>, ids: &[String]) -> R<()> {
        let moved = self.folders.iter().find(|f| f.id == id).ok_or("Нет такой папки")?;
        let smart = moved.tags.is_some();
        if moved.parent != parent {
            if smart {
                return Err("Нет такой папки".into());
            }
            self.folder_update(id, None, Some(parent.clone()), None, None, None)?;
        }
        for (place, other) in ids.iter().enumerate() {
            let sibling = self.folders.iter_mut().find(|f| &f.id == other && f.parent == parent && f.tags.is_some() == smart);
            if let Some(f) = sibling {
                f.order = Some(place as u32);
            }
        }
        self.save_folders()
    }

    pub fn folder_delete(&mut self, id: &str) -> R<()> {
        if id == DEFAULT_FOLDER {
            return Err("Эту папку удалить нельзя".into());
        }
        let gone = self.subtree(id);
        let ids: Vec<String> = self
            .notes
            .values()
            .filter(|e| gone.contains(&e.note.folder) && e.note.deleted.is_none())
            .map(|e| e.note.id.clone())
            .collect();
        for nid in ids {
            let mut n = self.get(&nid)?.clone();
            n.deleted = Some(now_ms());
            n.folder = DEFAULT_FOLDER.into();
            n.pinned = false;
            self.persist(n)?;
        }
        self.folders.retain(|f| !gone.contains(&f.id));
        self.save_folders()
    }

    // ---------- поиск ----------

    /// Все слова запроса должны встречаться в названии, тексте или именах вложений.
    pub fn search(&self, query: &str) -> Vec<Value> {
        let q = norm(query);
        let words: Vec<&str> = q.split_whitespace().collect();
        if words.is_empty() {
            return Vec::new();
        }
        let mut out = Vec::new();
        for e in self.notes.values() {
            let n = &e.note;
            let c = &n.content;
            let title = norm(&n.title);
            let ntext = norm(&c.text);
            let names: Vec<String> = c.items.iter().map(|i| norm(&i.name)).collect();
            if !words.iter().all(|w| title.contains(w) || ntext.contains(w) || names.iter().any(|x| x.contains(w))) {
                continue;
            }
            // norm_char отображает символ в символ, поэтому позиции совпадают.
            let text: Vec<char> = c.text.chars().collect();
            let snippet = match ntext.find(words[0]) {
                Some(byte) => {
                    let at = ntext[..byte].chars().count();
                    let from = at.saturating_sub(24);
                    let to = (at + 80).min(text.len());
                    let cut: String = text[from..to].iter().collect();
                    format!("{}{}", if from > 0 { "…" } else { "" }, cut.replace('\n', " "))
                }
                None => c.snippet.clone(),
            };
            out.push(json!({ "id": n.id, "snippet": snippet }));
        }
        out
    }

    // ---------- настройки ----------

    pub fn set_settings(&mut self, v: Value) -> R<()> {
        self.write(&self.dir.join("settings.json"), &serde_json::to_vec_pretty(&v).map_err(|e| e.to_string())?)?;
        self.settings = v;
        Ok(())
    }

    /// Язык интерфейса: выбранный в настройках, иначе как у системы.
    pub fn english(&self) -> bool {
        match self.setting("lang").and_then(Value::as_str) {
            Some("en") => true,
            Some("ru") => false,
            _ => system_english(),
        }
    }

    pub fn setting(&self, key: &str) -> Option<&Value> {
        self.settings.get(key)
    }

    // ---------- вложения ----------

    fn asset_path(&self, name: &str) -> PathBuf {
        self.dir.join("assets").join(name)
    }

    fn enc_path(&self, name: &str) -> PathBuf {
        self.dir.join("assets").join(format!("{name}.enc"))
    }

    pub fn add_asset(&mut self, ext: &str, note_id: &str, data: &[u8]) -> R<String> {
        let ext: String = ext.chars().filter(char::is_ascii_alphanumeric).take(10).collect::<String>().to_lowercase();
        let name = format!("{}.{}", new_id(), if ext.is_empty() { "bin" } else { &ext });
        if self.get(note_id)?.sealed.is_some() {
            let key = self.key.ok_or("locked")?;
            self.write(&self.enc_path(&name), &crypto::seal(&key, data)?)?;
        } else {
            self.write(&self.asset_path(&name), data)?;
        }
        Ok(name)
    }

    pub fn read_asset(&self, name: &str) -> Option<Vec<u8>> {
        if !valid_asset(name) {
            return None;
        }
        if let Some(d) = self.read(&self.asset_path(name)) {
            return Some(d);
        }
        let key = self.key?;
        crypto::open(&key, &self.read(&self.enc_path(name))?).ok()
    }

    // Открытая копия файла лежит на диске, только пока её кто-то показывает открыто:
    // незащищённая заметка, холст или список заметок (аватарка видна и под паролем).
    // Иначе у защищённой заметки остаётся одна зашифрованная копия.

    fn is_protected(&self, a: &str) -> bool {
        self.notes.values().any(|e| e.note.sealed.is_some() && e.note.assets.iter().any(|x| x == a))
    }

    fn in_open_use(&self, a: &str, canvases: &[Canvas]) -> bool {
        self.notes.values().any(|e| {
            e.note.avatar.strip_prefix("a:") == Some(a) || (e.note.sealed.is_none() && e.note.content.html.contains(a))
        }) || canvases.iter().any(|c| c.items.iter().any(|i| i.to_string().contains(a)))
    }

    /// Возвращает открытую копию, если файл снова понадобился: отмена, перенос из защищённой заметки.
    fn restore_plain(&self, a: &str) -> R<()> {
        let (plain, enc) = (self.asset_path(a), self.enc_path(a));
        // Без пароля расшифровать нечем: копия появится при следующем сохранении.
        let Some(key) = self.key else { return Ok(()) };
        if plain.exists() || !enc.exists() {
            return Ok(());
        }
        let data = self.read(&enc).ok_or("Не удалось прочитать вложение")?;
        self.write(&plain, &crypto::open(&key, &data)?)
    }

    /// Приводит копии вложений заметки в соответствие с тем, кто сейчас их показывает.
    fn sync_assets(&mut self, id: &str) -> R<()> {
        let (assets, sealed) = {
            let n = self.get(id)?;
            (n.assets.clone(), n.sealed.is_some())
        };
        if assets.is_empty() {
            return Ok(());
        }
        let canvases = self.canvases();
        for a in &assets {
            let (plain, enc) = (self.asset_path(a), self.enc_path(a));
            if sealed && !enc.exists() {
                if let (Some(key), Some(data)) = (self.key, self.read(&plain)) {
                    self.write(&enc, &crypto::seal(&key, &data)?)?;
                }
            }
            let protected = self.is_protected(a);
            if !protected || self.in_open_use(a, &canvases) {
                self.restore_plain(a)?;
                if !protected && plain.exists() && enc.exists() {
                    fs::remove_file(&enc).map_err(|e| e.to_string())?;
                }
            } else if plain.exists() && enc.exists() {
                fs::remove_file(&plain).map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }

    /// Убирает открытые копии, оставшиеся от прошлых версий. Удаляется только то,
    /// что в точности совпадает с расшифрованной копией.
    fn tidy_protected(&self) -> R<()> {
        let Some(key) = self.key else { return Ok(()) };
        let canvases = self.canvases();
        let mut done = HashSet::new();
        for e in self.notes.values() {
            if let Some(a) = e.note.avatar.strip_prefix("a:").filter(|a| valid_asset(a)) {
                self.restore_plain(a)?;
            }
            if e.note.sealed.is_none() {
                continue;
            }
            for a in &e.note.assets {
                let (plain, enc) = (self.asset_path(a), self.enc_path(a));
                if !done.insert(a) || !plain.exists() || !enc.exists() || self.in_open_use(a, &canvases) {
                    continue;
                }
                let same = self.read(&enc).and_then(|d| crypto::open(&key, &d).ok()).is_some_and(|d| self.read(&plain) == Some(d));
                if same {
                    fs::remove_file(&plain).map_err(|e| e.to_string())?;
                }
            }
        }
        Ok(())
    }

    // ---------- аватарки ----------

    pub fn set_avatar(&mut self, id: &str, avatar: &str) -> R<Value> {
        if !avatar.is_empty() && !valid_icon(avatar) {
            return Err("Такая аватарка не подходит".into());
        }
        let mut n = self.get(id)?.clone();
        n.avatar = avatar.into();
        if let Some(a) = avatar.strip_prefix("a:") {
            if !n.assets.iter().any(|x| x == a) {
                n.assets.push(a.into());
            }
        }
        let meta = Self::meta(&n);
        self.persist(n)?;
        self.sync_assets(id)?;
        Ok(meta)
    }

    // ---------- холсты ----------

    fn canvas_path(&self, id: &str) -> PathBuf {
        self.dir.join("canvases").join(format!("{id}.json"))
    }

    fn canvas_files(&self) -> Vec<String> {
        let Ok(rd) = fs::read_dir(self.dir.join("canvases")) else {
            return Vec::new();
        };
        rd.flatten()
            .filter_map(|e| {
                let path = e.path();
                if path.extension().and_then(|x| x.to_str()) != Some("json") {
                    return None;
                }
                let id = path.file_stem()?.to_str()?;
                valid_id(id).then(|| id.to_string())
            })
            .collect()
    }

    fn canvases(&self) -> Vec<Canvas> {
        self.canvas_files().iter().filter_map(|id| self.canvas(id).ok()).collect()
    }

    pub fn canvas(&self, id: &str) -> R<Canvas> {
        if !valid_id(id) {
            return Err("Холст не найден".into());
        }
        let mut c: Canvas = self.read_json(&self.canvas_path(id)).ok_or("Холст не найден")?;
        c.id = id.into();
        Ok(c)
    }

    fn write_canvas(&self, c: &Canvas) -> R<()> {
        fs::create_dir_all(self.dir.join("canvases")).map_err(|e| e.to_string())?;
        self.write(&self.canvas_path(&c.id), &serde_json::to_vec(c).map_err(|e| e.to_string())?)
    }

    pub fn canvas_list(&self) -> Vec<Value> {
        let mut all: Vec<Canvas> = self.canvas_files().iter().filter_map(|id| self.canvas(id).ok()).collect();
        all.sort_by_key(|c| c.created);
        all.iter()
            .map(|c| json!({ "id": c.id, "name": c.name, "count": c.items.len(), "modified": c.modified }))
            .collect()
    }

    pub fn canvas_create(&mut self, name: &str) -> R<Canvas> {
        let t = now_ms();
        let c = Canvas { id: new_id(), name: name.trim().chars().take(120).collect(), created: t, modified: t, ..Default::default() };
        self.write_canvas(&c)?;
        Ok(c)
    }

    pub fn canvas_save(&mut self, id: &str, name: Option<&str>, items: Option<Vec<Value>>, view: Option<Value>) -> R<()> {
        let mut c = self.canvas(id)?;
        if let Some(n) = name.map(str::trim).filter(|n| !n.is_empty() && *n != c.name) {
            c.name = n.chars().take(120).collect();
            c.modified = now_ms();
        }
        if let Some(items) = items.filter(|i| *i != c.items) {
            c.items = items;
            c.modified = now_ms();
        }
        if let Some(v) = view {
            c.view = v;
        }
        self.write_canvas(&c)?;
        for a in &c.assets {
            if c.items.iter().any(|i| i.to_string().contains(a.as_str())) {
                self.restore_plain(a)?;
            }
        }
        Ok(())
    }

    pub fn add_canvas_asset(&mut self, ext: &str, canvas: &str, data: &[u8]) -> R<String> {
        let mut c = self.canvas(canvas)?;
        let ext: String = ext.chars().filter(char::is_ascii_alphanumeric).take(10).collect::<String>().to_lowercase();
        let name = format!("{}.{}", new_id(), if ext.is_empty() { "bin" } else { &ext });
        self.write(&self.asset_path(&name), data)?;
        c.assets.push(name.clone());
        self.write_canvas(&c)?;
        Ok(name)
    }

    pub fn canvas_delete(&mut self, id: &str) -> R<()> {
        let c = self.canvas(id)?;
        fs::remove_file(self.canvas_path(id)).map_err(|e| e.to_string())?;
        let others: Vec<Canvas> = self.canvas_files().iter().filter_map(|id| self.canvas(id).ok()).collect();
        for a in &c.assets {
            let used = self.notes.values().any(|e| e.note.assets.contains(a)) || others.iter().any(|o| o.assets.contains(a));
            if valid_asset(a) && !used {
                let _ = fs::remove_file(self.asset_path(a));
            }
        }
        Ok(())
    }

    // ---------- шифрование хранилища ----------

    /// Идентификатор шифра и ключ: оболочка запоминает их на этом компьютере.
    pub fn vault_secret(&self) -> Option<(String, Key)> {
        Some((self.vault.as_ref()?.id.clone(), self.vault_key?))
    }

    pub fn vault_id(&self) -> Option<String> {
        Some(self.vault.as_ref()?.id.clone())
    }

    fn reopen(&mut self) -> R<()> {
        self.load_side_files();
        self.scan();
        self.purge_trash()
    }

    /// Ключ, запомненный на этом компьютере.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn vault_unlock_key(&mut self, key: Key) -> bool {
        if !self.vault.as_ref().is_some_and(|v| v.fits(&key)) {
            return false;
        }
        self.vault_key = Some(key);
        self.reopen().is_ok()
    }

    pub fn vault_unlock(&mut self, password: &str) -> R<()> {
        let v = self.vault.as_ref().ok_or("Шифрование не включено")?;
        if v.wrapped.is_empty() {
            return Err("Файл vault.json повреждён или ещё не скачан из облака".into());
        }
        self.vault_key = Some(v.unwrap(password)?);
        self.reopen()
    }

    pub fn vault_enable(&mut self, password: &str) -> R<()> {
        if self.vault.is_some() {
            return Err("Шифрование уже включено".into());
        }
        if password.chars().count() < 6 {
            return Err("Пароль должен быть не короче 6 символов".into());
        }
        let key = crypto::random::<32>();
        let v = VaultFile::create(password, &key)?;
        // Сначала ключ на диск: прерванное шифрование тогда ничего не потеряет.
        write_atomic(&self.dir.join("vault.json"), &serde_json::to_vec(&v).map_err(|e| e.to_string())?)?;
        self.vault = Some(v);
        self.vault_key = Some(key);
        self.rewrite_all(&key, true)
    }

    pub fn vault_disable(&mut self, password: &str) -> R<()> {
        let key = self.vault.as_ref().ok_or("Шифрование не включено")?.unwrap(password)?;
        self.rewrite_all(&key, false)?;
        fs::remove_file(self.dir.join("vault.json")).map_err(|e| e.to_string())?;
        self.vault = None;
        self.vault_key = None;
        Ok(())
    }

    /// Переписывает все файлы хранилища зашифрованными или открытыми.
    fn rewrite_all(&mut self, key: &Key, encrypt: bool) -> R<()> {
        let mut files: Vec<PathBuf> = ["folders.json", "folders.damaged.json", "settings.json"]
            .iter()
            .map(|n| self.dir.join(n))
            .filter(|p| p.is_file())
            .collect();
        for sub in ["notes", "assets", "canvases", "backup"] {
            if let Ok(rd) = fs::read_dir(self.dir.join(sub)) {
                files.extend(rd.flatten().map(|e| e.path()).filter(|p| p.is_file()));
            }
        }
        for path in files {
            if path.extension().is_some_and(|e| e == "tmp") {
                let _ = fs::remove_file(&path);
                continue;
            }
            let raw = fs::read(&path).map_err(|e| format!("Не удалось прочитать {}: {e}", path.display()))?;
            if vault::is_sealed(&raw) == encrypt {
                continue;
            }
            let data = if encrypt {
                vault::seal(key, &raw)?
            } else {
                match vault::open(Some(key), raw) {
                    Some(d) => d,
                    None => return Err(format!("Не удалось расшифровать {}", path.display())),
                }
            };
            write_atomic(&path, &data)?;
        }
        let paths: Vec<(String, PathBuf)> = self.notes.keys().map(|id| (id.clone(), self.note_path(id))).collect();
        for (id, path) in paths {
            if let Some(e) = self.notes.get_mut(&id) {
                e.stamp = stamp(&path);
            }
        }
        Ok(())
    }

    // ---------- блокировка ----------

    fn write_lock(&mut self, lock: LockFile) -> R<()> {
        write_atomic(&self.dir.join("lock.json"), &serde_json::to_vec(&lock).map_err(|e| e.to_string())?)?;
        self.lock = Some(lock);
        Ok(())
    }

    pub fn set_password(&mut self, password: &str) -> R<()> {
        if self.lock.is_some() {
            return Err("Пароль уже задан".into());
        }
        if self.dir.join("lock.json").exists() || self.notes.values().any(|e| e.note.sealed.is_some()) {
            return Err("Файл пароля lock.json повреждён или ещё не скачан из облака. Новый пароль сделал бы заблокированные заметки нечитаемыми.".into());
        }
        if password.chars().count() < 4 {
            return Err("Пароль должен быть не короче 4 символов".into());
        }
        let master = crypto::random::<32>();
        self.write_lock(crypto::wrap_master(password, &master)?)?;
        self.key = Some(master);
        Ok(())
    }

    pub fn unlock(&mut self, password: &str) -> R<()> {
        let lock = self.lock.as_ref().ok_or("Пароль ещё не задан")?;
        self.key = Some(crypto::unwrap_master(password, lock)?);
        // Уборка не должна мешать входу: не вышло сейчас — выйдет в следующий раз.
        let _ = self.tidy_protected();
        Ok(())
    }

    pub fn relock(&mut self) {
        if let Some(k) = self.key.as_mut() {
            k.fill(0);
        }
        self.key = None;
    }

    pub fn change_password(&mut self, old: &str, new: &str) -> R<()> {
        if new.chars().count() < 4 {
            return Err("Пароль должен быть не короче 4 символов".into());
        }
        let master = crypto::unwrap_master(old, self.lock.as_ref().ok_or("Пароль ещё не задан")?)?;
        self.write_lock(crypto::wrap_master(new, &master)?)
    }

    pub fn lock_note(&mut self, id: &str) -> R<Value> {
        let mut n = self.get(id)?.clone();
        if n.sealed.is_none() {
            n.sealed = Some(self.seal_content(&n.content)?);
            n.content = Content::default();
            self.persist(n)?;
            self.sync_assets(id)?;
        }
        Ok(Self::meta(self.get(id)?))
    }

    pub fn remove_lock(&mut self, id: &str) -> R<Value> {
        let mut n = self.get(id)?.clone();
        if n.sealed.is_some() {
            n.content = self.open_content(&n)?;
            n.sealed = None;
            self.persist(n)?;
            self.sync_assets(id)?;
        }
        Ok(Self::meta(self.get(id)?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn temp() -> Store {
        Store::open(std::env::temp_dir().join(format!("blank-test-{}", new_id()))).unwrap()
    }

    fn input(id: &str, html: &str, assets: Vec<String>) -> SaveInput {
        SaveInput {
            id: id.into(),
            title: "Секрет".into(),
            content: Content {
                html: html.into(),
                text: "Секрет\nпароль от сейфа".into(),
                ..Default::default()
            },
            assets,
            base: 0,
            locked: false,
        }
    }

    fn files_contain(dir: &Path, needle: &[u8]) -> bool {
        fs::read_dir(dir).unwrap().flatten().any(|e| {
            let p = e.path();
            if p.is_dir() {
                files_contain(&p, needle)
            } else {
                fs::read(p).unwrap().windows(needle.len()).any(|w| w == needle)
            }
        })
    }

    #[test]
    fn locked_note_leaves_no_plaintext_and_survives_password_change() {
        let mut s = temp();
        let id = s.create(DEFAULT_FOLDER, None).unwrap()["id"].as_str().unwrap().to_string();
        let asset = s.add_asset("txt", &id, b"ATTACHMENT-BYTES").unwrap();
        s.save(input(&id, "<p>VERYSECRET</p>", vec![asset.clone()])).unwrap();
        s.set_password("первый").unwrap();
        s.lock_note(&id).unwrap();
        for needle in ["VERYSECRET", "ATTACHMENT-BYTES", "пароль от сейфа"] {
            assert!(!files_contain(&s.dir, needle.as_bytes()), "{needle}");
        }
        s.change_password("первый", "второй").unwrap();
        let dir = s.dir.clone();
        let mut s = Store::open(dir).unwrap();
        assert!(s.note(&id).unwrap()["needsPassword"].as_bool().unwrap());
        assert!(s.read_asset(&asset).is_none());
        assert!(s.save(input(&id, "x", vec![])).is_err());
        assert!(s.unlock("первый").is_err());
        s.unlock("второй").unwrap();
        assert_eq!(s.note(&id).unwrap()["html"], "<p>VERYSECRET</p>");
        assert_eq!(s.read_asset(&asset).unwrap(), b"ATTACHMENT-BYTES");
        s.remove_lock(&id).unwrap();
        s.relock();
        assert_eq!(s.read_asset(&asset).unwrap(), b"ATTACHMENT-BYTES");
        fs::remove_dir_all(&s.dir).unwrap();
    }

    #[test]
    fn vault_encrypts_everything_and_can_be_reopened_and_disabled() {
        let mut s = temp();
        let folder = s.folder_create(Folder { name: "ТАЙНАЯПАПКА".into(), ..Default::default() }).unwrap();
        let id = s.create(folder["id"].as_str().unwrap(), None).unwrap()["id"].as_str().unwrap().to_string();
        let asset = s.add_asset("txt", &id, b"ATTACHMENT-BYTES").unwrap();
        s.save(input(&id, "<p>VERYSECRET</p>", vec![asset.clone()])).unwrap();
        let canvas = s.canvas_create("План").unwrap().id;
        s.canvas_save(&canvas, None, Some(vec![json!({ "text": "НАХОЛСТЕ" })]), None).unwrap();
        s.vault_enable("надёжный пароль").unwrap();
        let check = |dir: &Path| ["VERYSECRET", "ATTACHMENT-BYTES", "ТАЙНАЯПАПКА", "НАХОЛСТЕ", "Секрет"].iter().any(|n| files_contain(dir, n.as_bytes()));
        assert!(!check(&s.dir));
        s.save(input(&id, "<p>VERYSECRET 2</p>", vec![])).unwrap();
        assert!(!check(&s.dir));

        let mut other = Store::open(s.dir.clone()).unwrap();
        assert!(other.is_sealed());
        assert!(other.notes.is_empty());
        assert!(other.set_settings(json!({})).is_err());
        assert!(other.create(DEFAULT_FOLDER, None).is_err());
        assert!(other.vault_unlock("не тот").is_err());
        assert!(!other.vault_unlock_key([7; 32]));
        assert!(other.vault_unlock_key(s.vault_secret().unwrap().1));
        assert_eq!(other.note(&id).unwrap()["html"], "<p>VERYSECRET 2</p>");
        assert_eq!(other.read_asset(&asset).unwrap(), b"ATTACHMENT-BYTES");
        assert_eq!(other.canvas(&canvas).unwrap().name, "План");
        assert_eq!(other.folders.len(), 2);

        assert!(other.vault_disable("не тот").is_err());
        other.vault_disable("надёжный пароль").unwrap();
        assert!(check(&s.dir));
        assert!(!s.dir.join("vault.json").exists());
        assert_eq!(Store::open(s.dir.clone()).unwrap().notes.len(), 1);
        fs::remove_dir_all(&s.dir).unwrap();
    }

    #[test]
    fn canvas_files_live_as_long_as_the_canvas() {
        let mut s = temp();
        let c = s.canvas_create("  Идеи ").unwrap().id;
        let a = s.add_canvas_asset("png", &c, b"img").unwrap();
        assert_eq!(s.canvas_list()[0]["name"], "Идеи");
        assert!(s.read_asset(&a).is_some());
        s.canvas_delete(&c).unwrap();
        assert!(s.read_asset(&a).is_none());
        assert!(s.canvas_list().is_empty());
        fs::remove_dir_all(&s.dir).unwrap();
    }

    #[test]
    fn search_ignores_case_and_yo() {
        let mut s = temp();
        let id = s.create(DEFAULT_FOLDER, None).unwrap()["id"].as_str().unwrap().to_string();
        let mut i = input(&id, "<p>x</p>", vec![]);
        i.content.text = "Купить ЁЛКУ и гирлянду".into();
        s.save(i).unwrap();
        assert_eq!(s.search("елку Гирлянд").len(), 1);
        assert_eq!(s.search("мандарины").len(), 0);
        fs::remove_dir_all(&s.dir).unwrap();
    }

    #[test]
    fn deleting_folder_moves_notes_to_trash_and_shared_assets_survive() {
        let mut s = temp();
        let f = s.folder_create(Folder { name: "Работа".into(), ..Default::default() }).unwrap();
        let fid = f["id"].as_str().unwrap().to_string();
        let id = s.create(&fid, None).unwrap()["id"].as_str().unwrap().to_string();
        let a = s.add_asset("png", &id, b"img").unwrap();
        s.save(input(&id, "<p>a</p>", vec![a.clone()])).unwrap();
        let copy = s.duplicate(&id).unwrap()["id"].as_str().unwrap().to_string();
        s.folder_delete(&fid).unwrap();
        assert!(s.get(&id).unwrap().deleted.is_some());
        s.delete_forever(&[id]).unwrap();
        assert!(s.read_asset(&a).is_some());
        s.delete_forever(&[copy]).unwrap();
        assert!(s.read_asset(&a).is_none());
        fs::remove_dir_all(&s.dir).unwrap();
    }

    #[test]
    fn moving_the_store_keeps_both_sides() {
        let mut a = temp();
        let id = a.create(DEFAULT_FOLDER, None).unwrap()["id"].as_str().unwrap().to_string();
        a.save(input(&id, "<p>первая версия</p>", vec![])).unwrap();
        let chosen = std::env::temp_dir().join(format!("blank-move-{}", new_id()));
        fs::create_dir_all(chosen.join("чужое")).unwrap();
        let target = pick_target(&chosen);
        assert_eq!(target, chosen.join("Blank"));
        assert!(a.migrate_to(&target).unwrap());
        let mut b = Store::open(target.clone()).unwrap();
        assert_eq!(b.note(&id).unwrap()["html"], "<p>первая версия</p>");
        std::thread::sleep(Duration::from_millis(5));
        b.save(input(&id, "<p>новее</p>", vec![])).unwrap();
        // Перенос старой копии не должен затирать более новую.
        a.migrate_to(&target).unwrap();
        let b = Store::open(target.clone()).unwrap();
        assert_eq!(b.note(&id).unwrap()["html"], "<p>новее</p>");
        assert_eq!(fs::read_dir(target.join("backup")).unwrap().count(), 1);
        assert!(!a.migrate_to(&a.dir.clone()).unwrap());
        fs::remove_dir_all(&a.dir).unwrap();
        fs::remove_dir_all(&chosen).unwrap();
    }

    #[test]
    fn stale_editor_and_external_delete_lose_nothing() {
        let mut s = temp();
        let id = s.create(DEFAULT_FOLDER, None).unwrap()["id"].as_str().unwrap().to_string();
        let base = s.save(input(&id, "<p>с другого компьютера</p>", vec![])).unwrap()["modified"].as_u64().unwrap();
        let mut stale = input(&id, "<p>моё</p>", vec![]);
        stale.base = base - 1;
        s.save(stale).unwrap();
        assert_eq!(s.notes.len(), 2);
        assert!(s.notes.values().any(|e| e.note.content.html.contains("другого")));
        fs::remove_file(s.note_path(&id)).unwrap();
        s.refresh();
        let mut late = input(&id, "<p>дописал</p>", vec![]);
        late.base = base;
        s.save(late).unwrap();
        assert_eq!(s.note(&id).unwrap()["html"], "<p>дописал</p>");
        fs::remove_dir_all(&s.dir).unwrap();
    }

    #[test]
    fn missing_lock_file_is_never_replaced_and_removed_assets_get_sealed() {
        let mut s = temp();
        let id = s.create(DEFAULT_FOLDER, None).unwrap()["id"].as_str().unwrap().to_string();
        let a = s.add_asset("txt", &id, b"OLD-DRAWING").unwrap();
        s.save(input(&id, "<p>1</p>", vec![a])).unwrap();
        s.save(input(&id, "<p>2</p>", vec![])).unwrap();
        s.set_password("пароль").unwrap();
        s.lock_note(&id).unwrap();
        assert!(!files_contain(&s.dir, b"OLD-DRAWING"));
        fs::remove_file(s.dir.join("lock.json")).unwrap();
        s.refresh();
        assert!(s.set_password("другой").is_err());
        fs::remove_dir_all(&s.dir).unwrap();
    }

    #[test]
    fn a_picture_moved_into_a_locked_note_leaves_no_open_copy() {
        let mut s = temp();
        let new = |s: &mut Store| s.create(DEFAULT_FOLDER, None).unwrap()["id"].as_str().unwrap().to_string();
        let (open, locked) = (new(&mut s), new(&mut s));
        let a = s.add_asset("png", &open, b"SECRET-PICTURE").unwrap();
        let picture = format!("<img src=\"assets/{a}\">");
        let found = |s: &Store| files_contain(&s.dir, b"SECRET-PICTURE");
        s.save(input(&open, &picture, vec![a.clone()])).unwrap();
        s.set_password("пароль").unwrap();
        s.lock_note(&locked).unwrap();
        // Сначала сохранилась защищённая, потом обычная — и наоборот.
        s.save(input(&locked, &picture, vec![])).unwrap();
        assert!(found(&s), "открытая заметка ещё показывает картинку");
        s.save(input(&open, "<p>пусто</p>", vec![])).unwrap();
        assert!(!found(&s));
        assert_eq!(s.read_asset(&a).unwrap(), b"SECRET-PICTURE");
        // Отмена переноса возвращает копию, повторный перенос убирает.
        s.save(input(&open, &picture, vec![a.clone()])).unwrap();
        assert!(found(&s));
        s.save(input(&open, "<p>пусто</p>", vec![])).unwrap();
        assert!(!found(&s));
        // Без пароля обычная заметка с таким прошлым всё равно сохраняется.
        s.relock();
        s.save(input(&open, "<p>дальше</p>", vec![])).unwrap();
        assert!(!found(&s));
        // Копия, оставшаяся от прошлой версии, исчезает после ввода пароля.
        fs::write(s.asset_path(&a), b"SECRET-PICTURE").unwrap();
        s.unlock("пароль").unwrap();
        assert!(!found(&s));
        // Обратно из защищённой в обычную: копия снова нужна.
        s.save(input(&open, &picture, vec![])).unwrap();
        assert!(found(&s));
        fs::remove_dir_all(&s.dir).unwrap();
    }

    #[test]
    fn avatars_and_canvases_keep_their_files_readable() {
        let mut s = temp();
        let id = s.create(DEFAULT_FOLDER, None).unwrap()["id"].as_str().unwrap().to_string();
        s.set_password("пароль").unwrap();
        s.lock_note(&id).unwrap();
        let face = s.add_asset("png", &id, b"FACE").unwrap();
        s.set_avatar(&id, &format!("a:{face}")).unwrap();
        s.relock();
        assert_eq!(s.read_asset(&face).unwrap(), b"FACE", "аватарка видна в списке без пароля");
        s.unlock("пароль").unwrap();
        s.set_avatar(&id, "").unwrap();
        assert!(!files_contain(&s.dir, b"FACE"));
        let canvas = s.canvas_create("Доска").unwrap().id;
        let pic = s.add_canvas_asset("png", &canvas, b"BOARD").unwrap();
        s.canvas_save(&canvas, None, Some(vec![json!({ "src": format!("assets/{pic}") })]), None).unwrap();
        s.save(input(&id, &format!("<img src=\"assets/{pic}\">"), vec![])).unwrap();
        assert!(files_contain(&s.dir, b"BOARD"), "холст не защищён паролем");
        s.delete_forever(std::slice::from_ref(&id)).unwrap();
        assert!(s.read_asset(&pic).is_some());
        fs::remove_dir_all(&s.dir).unwrap();
    }

    #[test]
    fn folders_keep_their_manual_order() {
        let mut s = temp();
        let mut make = |name: &str, parent: Option<&str>| {
            let f = Folder { name: name.into(), parent: parent.map(str::to_string), ..Default::default() };
            s.folder_create(f).unwrap()["id"].as_str().unwrap().to_string()
        };
        let a = make("А", None);
        let b = make("Б", None);
        let c = make("В", Some(&a));
        // Подпапка выходит наверх и встаёт первой.
        s.folder_arrange(&c, None, &[c.clone(), b.clone(), a.clone()]).unwrap();
        // Внутрь собственной подпапки переехать нельзя.
        s.folder_arrange(&b, Some(a.clone()), &[b.clone()]).unwrap();
        assert!(s.folder_arrange(&a, Some(b.clone()), &[a.clone()]).is_err());
        let dir = s.dir.clone();
        let s = Store::open(dir).unwrap();
        let get = |id: &str| s.folders.iter().find(|f| f.id == id).unwrap();
        assert_eq!((get(&c).parent.clone(), get(&c).order), (None, Some(0)));
        assert_eq!((get(&b).parent.clone(), get(&b).order), (Some(a.clone()), Some(0)));
        assert_eq!(get(&a).order, Some(2));
        fs::remove_dir_all(&s.dir).unwrap();
    }

    #[test]
    fn external_change_is_kept_as_conflict_copy() {
        let mut s = temp();
        let id = s.create(DEFAULT_FOLDER, None).unwrap()["id"].as_str().unwrap().to_string();
        let path = s.note_path(&id);
        let mut theirs: Note = read_json(&path).unwrap();
        theirs.title = "С другого компьютера".into();
        fs::write(&path, serde_json::to_vec(&theirs).unwrap()).unwrap();
        s.save(input(&id, "<p>моё</p>", vec![])).unwrap();
        assert_eq!(s.notes.len(), 2);
        assert!(s.notes.values().any(|e| e.note.title.contains("копия конфликта")));
        fs::remove_dir_all(&s.dir).unwrap();
    }
}
