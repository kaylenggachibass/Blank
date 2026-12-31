//! Службы Windows, которым не нужно окно: ключ шифрования (DPAPI), Windows Hello, клавиши снимка экрана.

use crate::{
    crypto::Key,
    store::{self, Store},
};
use serde_json::{json, Value};
use std::{
    ffi::OsString,
    os::windows::ffi::OsStringExt,
    fs,
    path::{Path, PathBuf},
    ptr::{null, null_mut},
    sync::{
        atomic::{AtomicU32, Ordering},
        mpsc, Mutex,
    },
    thread,
    time::Duration,
};
use windows::{
    core::{factory, HSTRING},
    Security::Credentials::UI::{UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability},
    Win32::{Foundation::HWND, System::WinRT::IUserConsentVerifierInterop},
};
use windows_future::IAsyncOperation;
use windows_sys::Win32::{
    Foundation::{CloseHandle, LocalFree, HANDLE, LPARAM, LRESULT, WAIT_OBJECT_0, WPARAM},
    Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB},
    System::{
        Com::CoTaskMemFree,
        LibraryLoader::GetModuleHandleW,
        Registry::{RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ},
        Threading::{CreateEventW, GetCurrentThreadId, OpenEventW, SetEvent, WaitForSingleObject, EVENT_MODIFY_STATE, INFINITE},
    },
    UI::{
        Shell::{FOLDERID_Documents, SHGetKnownFolderPath},
        Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LWIN, VK_RWIN, VK_SHIFT, VK_SNAPSHOT},
        WindowsAndMessaging::{
            CallNextHookEx, GetMessageW, PeekMessageW, PostThreadMessageW, SetWindowsHookExW, UnhookWindowsHookEx,
            KBDLLHOOKSTRUCT, MSG, PM_NOREMOVE, WH_KEYBOARD_LL, WM_KEYDOWN, WM_QUIT, WM_SYSKEYDOWN, WM_USER,
        },
    },
};

// ---------- ключ зашифрованного хранилища ----------

/// Ключ лежит рядом с настройками, защищённый DPAPI: прочитать его может только этот пользователь Windows.
fn key_path(config: &Path, id: &str) -> PathBuf {
    // Номер хранилища приходит из файла, который мог прийти из облака: в имя идут только безопасные символы.
    let safe: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(64).collect();
    config.join(format!("vault-{safe}.key"))
}

pub(crate) fn dpapi(data: &[u8], protect: bool) -> Option<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
    let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
    let ok = unsafe {
        if protect {
            CryptProtectData(&input, null(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        } else {
            CryptUnprotectData(&input, null_mut(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        }
    };
    if ok == 0 || out.pbData.is_null() {
        return None;
    }
    let result = unsafe { std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec() };
    unsafe { LocalFree(out.pbData as _) };
    Some(result)
}

/// Папка «Документы» там, где её сейчас держит Windows (её могли перенести, например в OneDrive).
pub fn documents() -> Option<PathBuf> {
    let mut out: *mut u16 = null_mut();
    let done = unsafe { SHGetKnownFolderPath(&FOLDERID_Documents, 0, null_mut(), &mut out) };
    let path = (done >= 0 && !out.is_null()).then(|| unsafe {
        let len = (0..).take_while(|&i| *out.add(i) != 0).count();
        PathBuf::from(OsString::from_wide(std::slice::from_raw_parts(out, len)))
    });
    unsafe { CoTaskMemFree(out.cast()) };
    path
}

pub fn save_key(config: &Path, id: &str, key: &Key) {
    if let Some(data) = dpapi(key, true) {
        let _ = fs::create_dir_all(config);
        let _ = store::write_atomic(&key_path(config, id), &data);
    }
}

pub fn forget_key(config: &Path, id: &str) {
    let _ = fs::remove_file(key_path(config, id));
}

/// Зашифрованное хранилище открывается ключом, запомненным на этом компьютере.
pub fn unseal(store: &mut Store, config: &Path) {
    if !store.is_sealed() {
        return;
    }
    let key: Option<Key> = store
        .vault_id()
        .and_then(|id| fs::read(key_path(config, &id)).ok())
        .and_then(|data| dpapi(&data, false))
        .and_then(|data| data.try_into().ok());
    if let Some(key) = key {
        store.vault_unlock_key(key);
    }
}

// ---------- Windows Hello ----------

fn hello_available() -> bool {
    matches!(
        UserConsentVerifier::CheckAvailabilityAsync().and_then(|op| op.join()),
        Ok(UserConsentVerifierAvailability::Available | UserConsentVerifierAvailability::DeviceBusy)
    )
}

/// Показывает системное окно Windows Hello поверх окна приложения и ждёт ответа.
fn hello_verify(hwnd: isize, prompt: &str) -> bool {
    let ask = || -> windows::core::Result<UserConsentVerificationResult> {
        let interop = factory::<UserConsentVerifier, IUserConsentVerifierInterop>()?;
        let operation: IAsyncOperation<UserConsentVerificationResult> = unsafe {
            interop.RequestVerificationForWindowAsync(HWND(hwnd as *mut _), &HSTRING::from(prompt))?
        };
        operation.join()
    };
    matches!(ask(), Ok(UserConsentVerificationResult::Verified))
}

/// Команды страницы. Вызывается в отдельном потоке: ответ Windows может занять минуты.
pub fn hello(action: &str, hwnd: isize, flag: &Path, prompt: &str) -> Result<Value, String> {
    let io = |e: std::io::Error| format!("Не удалось сохранить настройку: {e}");
    match action {
        "status" => {
            let available = hello_available();
            Ok(json!({ "enabled": available && flag.exists(), "available": available }))
        }
        "verify" => Ok(json!({ "ok": hello_verify(hwnd, prompt) })),
        // Включить и выключить может только тот, кто прошёл проверку.
        "enable" | "disable" => {
            let ok = hello_verify(hwnd, prompt);
            if ok && action == "enable" {
                if let Some(dir) = flag.parent() {
                    fs::create_dir_all(dir).map_err(io)?;
                }
                fs::write(flag, b"1").map_err(io)?;
            } else if ok && flag.exists() {
                fs::remove_file(flag).map_err(io)?;
            }
            Ok(json!({ "ok": ok }))
        }
        _ => Err("Неизвестная команда".into()),
    }
}

// ---------- снимок экрана ----------

type OnShot = Box<dyn Fn(&'static str) + Send>;
static ON_SHOT: Mutex<Option<OnShot>> = Mutex::new(None);
static HOOK_THREAD: AtomicU32 = AtomicU32::new(0);

unsafe extern "system" fn keyboard(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        let key = unsafe { (*(lparam as *const KBDLLHOOKSTRUCT)).vkCode } as u16;
        let down = wparam as u32 == WM_KEYDOWN || wparam as u32 == WM_SYSKEYDOWN;
        let held = |k: u16| unsafe { GetAsyncKeyState(k as i32) } < 0;
        // Для PrtScn Windows не всегда присылает нажатие: реагируем и на отпускание.
        let mode = if key == VK_SNAPSHOT {
            Some("key")
        } else if down && key == b'S' as u16 && held(VK_SHIFT) && (held(VK_LWIN) || held(VK_RWIN)) {
            Some("snip")
        } else {
            None
        };
        if let Some(mode) = mode {
            if let Ok(handler) = ON_SHOT.lock() {
                if let Some(handler) = handler.as_ref() {
                    handler(mode);
                }
            }
            // Даём окну успеть перерисоваться до того, как Windows сделает снимок.
            thread::sleep(Duration::from_millis(120));
        }
    }
    unsafe { CallNextHookEx(null_mut(), code, wparam, lparam) }
}

/// Следит за PrtScn и Win+Shift+S. Перехватчик существует, только пока настройка включена;
/// клавиши он не меняет и никуда не записывает.
pub fn watch_captures(enabled: bool, on_shot: impl Fn(&'static str) + Send + 'static) {
    let running = HOOK_THREAD.load(Ordering::SeqCst);
    if enabled == (running != 0) {
        return;
    }
    if !enabled {
        unsafe { PostThreadMessageW(running, WM_QUIT, 0, 0) };
        HOOK_THREAD.store(0, Ordering::SeqCst);
        return;
    }
    if let Ok(mut handler) = ON_SHOT.lock() {
        *handler = Some(Box::new(on_shot));
    }
    let (ready, started) = mpsc::channel();
    thread::spawn(move || unsafe {
        let mut message: MSG = std::mem::zeroed();
        // Очередь сообщений должна существовать до того, как поток попросят завершиться.
        PeekMessageW(&mut message, null_mut(), WM_USER, WM_USER, PM_NOREMOVE);
        let hook = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard), GetModuleHandleW(null()), 0);
        let _ = ready.send(if hook.is_null() { 0 } else { GetCurrentThreadId() });
        if hook.is_null() {
            return;
        }
        while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {}
        UnhookWindowsHookEx(hook);
    });
    HOOK_THREAD.store(started.recv().unwrap_or(0), Ordering::SeqCst);
}

/// Прокси из «Параметров Windows», если он включён: вида «хост:порт».
pub fn system_proxy() -> Option<String> {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RRF_RT_REG_SZ};
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let key = wide("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings");
    let mut enabled = 0u32;
    let mut size = 4u32;
    let found = unsafe {
        RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), wide("ProxyEnable").as_ptr(), RRF_RT_REG_DWORD, std::ptr::null_mut(), (&mut enabled as *mut u32).cast(), &mut size)
    };
    if found != 0 || enabled == 0 {
        return None;
    }
    let mut buffer = [0u16; 512];
    let mut size = std::mem::size_of_val(&buffer) as u32;
    let found = unsafe {
        RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), wide("ProxyServer").as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), buffer.as_mut_ptr().cast(), &mut size)
    };
    if found != 0 {
        return None;
    }
    let length = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
    let value = String::from_utf16_lossy(&buffer[..length]);
    // Либо один адрес на все протоколы, либо список «http=…;https=…».
    let address = if value.contains('=') {
        value.split(';').find_map(|p| p.strip_prefix("https=").or_else(|| p.strip_prefix("http=")))?
    } else {
        &value
    };
    let address = address.trim().trim_start_matches("http://").trim_end_matches('/');
    (!address.is_empty()).then(|| address.to_string())
}

// ----- запуск вместе с Windows -----

fn wide(s: impl AsRef<std::ffi::OsStr>) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    s.as_ref().encode_wide().chain([0]).collect()
}

const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const RUN_VALUE: &str = "Blank";

/// Команда, которой Windows запускает программу при входе, если автозапуск включён.
pub fn autostart_command() -> Option<String> {
    let mut data = [0u16; 1024];
    let mut size = std::mem::size_of_val(&data) as u32;
    let status = unsafe {
        RegGetValueW(HKEY_CURRENT_USER, wide(RUN_KEY).as_ptr(), wide(RUN_VALUE).as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), data.as_mut_ptr().cast(), &mut size)
    };
    if status != 0 {
        return None;
    }
    let len = data.iter().position(|&c| c == 0).unwrap_or(data.len());
    Some(String::from_utf16_lossy(&data[..len]))
}

/// При автозапуске окно не показывается: программа садится в трей.
pub fn set_autostart(on: bool) -> Result<(), String> {
    let (key, value) = (wide(RUN_KEY), wide(RUN_VALUE));
    let status = if on {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let command = wide(format!("\"{}\" --tray", exe.display()));
        unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), value.as_ptr(), REG_SZ, command.as_ptr().cast(), (command.len() * 2) as u32) }
    } else if autostart_command().is_some() {
        unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), value.as_ptr()) }
    } else {
        0
    };
    if status != 0 {
        return Err("Не удалось изменить автозапуск".into());
    }
    Ok(())
}

/// Программу перенесли: автозапуск должен показывать на новое место.
pub fn repair_autostart() {
    if let Some(command) = autostart_command() {
        let path = command.trim_start_matches('"').split('"').next().unwrap_or_default();
        if !std::path::Path::new(path).exists() {
            let _ = set_autostart(true);
        }
    }
}

// ----- сигналы от второго запуска -----

/// Ждёт в отдельном потоке именованное событие и вызывает run каждый раз, когда его подают.
pub fn listen(name: &str, run: impl Fn() + Send + 'static) {
    let event = unsafe { CreateEventW(std::ptr::null(), 0, 0, wide(name).as_ptr()) };
    if event.is_null() {
        return;
    }
    let event = event as isize;
    std::thread::spawn(move || {
        while unsafe { WaitForSingleObject(event as HANDLE, INFINITE) } == WAIT_OBJECT_0 {
            run();
        }
    });
}

/// Подаёт событие уже запущенной программе. false — слушать некому.
pub fn signal(name: &str) -> bool {
    unsafe {
        let event = OpenEventW(EVENT_MODIFY_STATE, 0, wide(name).as_ptr());
        if event.is_null() {
            return false;
        }
        let sent = SetEvent(event) != 0;
        CloseHandle(event);
        sent
    }
}
