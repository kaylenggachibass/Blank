//! Выгрузка пачки заметок и заметок с вложениями: тексты и пути готовит страница,
//! здесь они складываются в один ZIP-архив. Документ Word — тоже такой архив.

use crate::store::R;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use std::fs;
use std::io::{BufWriter, Cursor, Seek, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

#[derive(Deserialize)]
pub struct Plan {
    /// Предлагаемое имя файла без расширения.
    pub root: String,
    /// "docx", если всё это — части одного документа Word; иначе выходит ZIP.
    #[serde(default)]
    pub ext: String,
    #[serde(default)]
    pub files: Vec<Note>,
    #[serde(default)]
    pub assets: Vec<Asset>,
    /// Документы Word внутри архива: каждый сам складывается из частей.
    #[serde(default)]
    pub docs: Vec<Doc>,
}

impl Plan {
    pub fn extension(&self) -> &'static str {
        if self.ext == "docx" {
            "docx"
        } else {
            "zip"
        }
    }
}

#[derive(Deserialize)]
pub struct Doc {
    pub path: String,
    pub files: Vec<Note>,
    #[serde(default)]
    pub assets: Vec<Asset>,
}

#[derive(Deserialize)]
pub struct Note {
    pub path: String,
    #[serde(default)]
    pub text: String,
    /// Содержимое, которое не является текстом (картинка, переведённая страницей в PNG).
    #[serde(default)]
    pub base64: Option<String>,
}

#[derive(Deserialize)]
pub struct Asset {
    pub asset: String,
    pub path: String,
}

fn failed(e: impl std::fmt::Display) -> String {
    format!("Не удалось сохранить: {e}")
}

/// Только относительный путь из обычных имён: при распаковке за пределы папки выйти нельзя.
fn inside(path: &str) -> R<&str> {
    let bad = path.split('/').any(|part| {
        part.is_empty()
            || part == "."
            || part == ".."
            || part.contains(['\\', ':', '*', '?', '"', '<', '>', '|'])
            || part.chars().any(char::is_control)
    });
    if bad {
        return Err("Не удалось сохранить: недопустимое имя файла".into());
    }
    Ok(path)
}

/// Уже сжатые форматы кладутся как есть: сжимать их повторно долго и бесполезно.
pub fn options(name: &str, size: usize) -> SimpleFileOptions {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let packed = ["png", "jpg", "jpeg", "gif", "webp", "mp3", "m4a", "ogg", "opus", "webm", "mp4", "mov", "zip", "7z", "rar", "docx", "xlsx", "pptx"];
    let method = if packed.contains(&ext.as_str()) { CompressionMethod::Stored } else { CompressionMethod::Deflated };
    SimpleFileOptions::default().compression_method(method).large_file(size >= u32::MAX as usize)
}

fn put<W: Write + Seek>(zip: &mut ZipWriter<W>, path: &str, data: &[u8]) -> R<()> {
    zip.start_file(inside(path)?, options(path, data.len())).map_err(failed)?;
    zip.write_all(data).map_err(failed)
}

/// Кладёт в архив тексты и вложения; возвращает, скольких вложений не нашлось.
fn fill<W: Write + Seek>(
    zip: &mut ZipWriter<W>,
    files: &[Note],
    assets: &[Asset],
    asset: &mut impl FnMut(&str) -> Option<Vec<u8>>,
) -> R<usize> {
    for note in files {
        match &note.base64 {
            Some(data) => put(zip, &note.path, &B64.decode(data).map_err(failed)?)?,
            None => put(zip, &note.path, note.text.as_bytes())?,
        }
    }
    let mut missing = 0;
    for a in assets {
        match asset(&a.asset) {
            Some(data) => put(zip, &a.path, &data)?,
            None => missing += 1,
        }
    }
    Ok(missing)
}

/// Записывает архив рядом с целью и переименовывает: при сбое старый файл остаётся цел.
pub fn write(plan: Plan, target: &Path, mut asset: impl FnMut(&str) -> Option<Vec<u8>>) -> R<Value> {
    let temp = target.with_extension("part");
    let result = (|| {
        let mut zip = ZipWriter::new(BufWriter::new(fs::File::create(&temp).map_err(failed)?));
        let mut missing = fill(&mut zip, &plan.files, &plan.assets, &mut asset)?;
        for doc in &plan.docs {
            let mut inner = ZipWriter::new(Cursor::new(Vec::new()));
            missing += fill(&mut inner, &doc.files, &doc.assets, &mut asset)?;
            put(&mut zip, &doc.path, inner.finish().map_err(failed)?.get_ref())?;
        }
        zip.finish().map_err(failed)?.flush().map_err(failed)?;
        Ok(missing)
    })();
    let missing = match result.and_then(|missing| fs::rename(&temp, target).map(|_| missing).map_err(failed)) {
        Ok(missing) => missing,
        Err(e) => {
            let _ = fs::remove_file(&temp);
            return Err(e);
        }
    };
    Ok(json!({ "saved": true, "missing": missing, "path": target.display().to_string() }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    fn plan(path: &str) -> Plan {
        Plan {
            root: "Выгрузка".into(),
            ext: String::new(),
            files: vec![Note { path: path.into(), text: "текст".into(), base64: None }],
            assets: vec![Asset { asset: "a.png".into(), path: "Папка/attachments/a.png".into() }],
            docs: Vec::new(),
        }
    }

    #[test]
    fn writes_zip_and_rejects_escaping_names() {
        let dir = std::env::temp_dir().join(format!("blank-export-{}", crate::store::new_id()));
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("out.zip");
        let data = |_: &str| Some(vec![1, 2, 3]);
        write(plan("Папка/Заметка.md"), &target, data).unwrap();
        let mut zip = zip::ZipArchive::new(fs::File::open(&target).unwrap()).unwrap();
        assert_eq!(zip.len(), 2);
        let mut text = String::new();
        zip.by_name("Папка/Заметка.md").unwrap().read_to_string(&mut text).unwrap();
        assert_eq!(text, "текст");
        for bad in ["../x.md", "a/../../x.md", "/x.md", "C:/x.md", "a\\..\\x.md"] {
            assert!(write(plan(bad), &dir.join("bad.zip"), data).is_err(), "{bad}");
        }
        assert!(!dir.join("bad.zip").exists() && !dir.join("bad.part").exists());
        // Документ Word внутри архива — сам архив; двоичная часть приходит в base64.
        let mut nested = plan("Заметка.txt");
        nested.docs.push(Doc {
            path: "Папка/Заметка.docx".into(),
            files: vec![Note { path: "word/media/a.png".into(), text: String::new(), base64: Some("AQID".into()) }],
            assets: Vec::new(),
        });
        write(nested, &target, data).unwrap();
        let mut zip = zip::ZipArchive::new(fs::File::open(&target).unwrap()).unwrap();
        let mut doc = Vec::new();
        zip.by_name("Папка/Заметка.docx").unwrap().read_to_end(&mut doc).unwrap();
        let mut inner = zip::ZipArchive::new(std::io::Cursor::new(doc)).unwrap();
        let mut media = Vec::new();
        inner.by_name("word/media/a.png").unwrap().read_to_end(&mut media).unwrap();
        assert_eq!(media, [1, 2, 3]);
        let _ = fs::remove_dir_all(dir);
    }
}
