//! Шифрование заблокированных заметок.
//! Случайный мастер-ключ шифрует заметки и вложения (XChaCha20-Poly1305),
//! а сам он хранится зашифрованным ключом из пароля (Argon2id).
//! Поэтому смена пароля не требует перешифровывать заметки.

use argon2::Argon2;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chacha20poly1305::{
    aead::{Aead, KeyInit},
    XChaCha20Poly1305, XNonce,
};
use serde::{Deserialize, Serialize};

pub type Key = [u8; 32];

#[derive(Serialize, Deserialize, Clone)]
pub struct LockFile {
    pub salt: String,
    pub wrapped: String,
}

pub fn random<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    getrandom::getrandom(&mut b).expect("системный генератор случайных чисел недоступен");
    b
}

/// nonce (24 байта) || шифротекст
pub fn seal(key: &Key, data: &[u8]) -> Result<Vec<u8>, String> {
    let nonce = random::<24>();
    let ct = XChaCha20Poly1305::new(key.into())
        .encrypt(XNonce::from_slice(&nonce), data)
        .map_err(|_| "ошибка шифрования".to_string())?;
    let mut out = nonce.to_vec();
    out.extend(ct);
    Ok(out)
}

pub fn open(key: &Key, blob: &[u8]) -> Result<Vec<u8>, String> {
    if blob.len() < 24 {
        return Err("повреждённые данные".into());
    }
    XChaCha20Poly1305::new(key.into())
        .decrypt(XNonce::from_slice(&blob[..24]), &blob[24..])
        .map_err(|_| "не удалось расшифровать".to_string())
}

pub fn seal_str(key: &Key, data: &[u8]) -> Result<String, String> {
    Ok(B64.encode(seal(key, data)?))
}

pub fn open_str(key: &Key, s: &str) -> Result<Vec<u8>, String> {
    open(key, &B64.decode(s).map_err(|_| "повреждённые данные".to_string())?)
}

fn derive(password: &str, salt: &[u8]) -> Result<Key, String> {
    let mut key = [0u8; 32];
    Argon2::default()
        .hash_password_into(password.as_bytes(), salt, &mut key)
        .map_err(|e| e.to_string())?;
    Ok(key)
}

pub fn wrap_master(password: &str, master: &Key) -> Result<LockFile, String> {
    let salt = random::<16>();
    let kek = derive(password, &salt)?;
    Ok(LockFile {
        salt: B64.encode(salt),
        wrapped: seal_str(&kek, master)?,
    })
}

pub fn unwrap_master(password: &str, lock: &LockFile) -> Result<Key, String> {
    let salt = B64.decode(&lock.salt).map_err(|_| "повреждённый lock.json".to_string())?;
    let kek = derive(password, &salt)?;
    let master = open_str(&kek, &lock.wrapped).map_err(|_| "Неверный пароль".to_string())?;
    master.try_into().map_err(|_| "повреждённый lock.json".to_string())
}
