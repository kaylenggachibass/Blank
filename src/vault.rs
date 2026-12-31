//! Необязательное шифрование всего хранилища на диске.
//! Случайный ключ шифрует файлы; он сам лежит в `vault.json`, зашифрованный паролем восстановления.
//! Зашифрованный файл начинается с метки, поэтому смесь открытых и зашифрованных файлов читается.

use crate::crypto::{self, Key, LockFile};
use serde::{Deserialize, Serialize};

const MAGIC: &[u8] = b"BLNKENC1";

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct VaultFile {
    pub id: String,
    pub salt: String,
    pub wrapped: String,
    /// Проверочная строка: подходит ли ключ, сохранённый на этом компьютере.
    pub check: String,
}

impl VaultFile {
    pub fn create(password: &str, key: &Key) -> Result<VaultFile, String> {
        let lock = crypto::wrap_master(password, key)?;
        Ok(VaultFile {
            id: crypto::random::<10>().iter().map(|b| format!("{b:02x}")).collect(),
            salt: lock.salt,
            wrapped: lock.wrapped,
            check: crypto::seal_str(key, b"blank")?,
        })
    }

    pub fn unwrap(&self, password: &str) -> Result<Key, String> {
        crypto::unwrap_master(password, &LockFile { salt: self.salt.clone(), wrapped: self.wrapped.clone() })
    }

    pub fn fits(&self, key: &Key) -> bool {
        crypto::open_str(key, &self.check).is_ok_and(|v| v == b"blank")
    }
}

pub fn is_sealed(data: &[u8]) -> bool {
    data.starts_with(MAGIC)
}

pub fn seal(key: &Key, data: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = MAGIC.to_vec();
    out.extend(crypto::seal(key, data)?);
    Ok(out)
}

/// Открытые данные отдаёт как есть, зашифрованные — только с подходящим ключом.
pub fn open(key: Option<&Key>, data: Vec<u8>) -> Option<Vec<u8>> {
    if !is_sealed(&data) {
        return Some(data);
    }
    crypto::open(key?, &data[MAGIC.len()..]).ok()
}
