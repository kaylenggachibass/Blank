//! Курсы валют для пересчёта прямо в тексте («100$ в рублях =»).
//! В сеть уходит только запрос списка курсов, и только когда пользователь набрал такой пример:
//! из заметок ничего не передаётся. Курсы хранятся на компьютере и обновляются не чаще раза в 12 часов.

use crate::{
    api::{self, Reply},
    preview,
    store::write_atomic,
};
use serde_json::{json, Map, Value};
use std::{
    fs,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

const FRESH_MS: u64 = 12 * 60 * 60 * 1000;
/// Открытый доступ ExchangeRate-API: без ключа, условие — ссылка на источник (она есть в «О программе»).
const EXCHANGE_RATE_API: &str = "https://open.er-api.com/v6/latest/USD";
/// Запасной источник: официальные курсы Банка России.
const BANK_OF_RUSSIA: &str = "https://www.cbr.ru/scripts/XML_daily.asp";
const BROKEN: &str = "Источник курсов ответил непонятно";

type Get<'a> = &'a dyn Fn(&str) -> Result<Vec<u8>, String>;

/// Вызывается из отдельного потока: сеть может отвечать секундами.
pub fn reply(cache: &Path) -> Reply {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
    api::json_reply(rates(cache, now, &|url| preview::download(url, 300_000)))
}

fn rates(cache: &Path, now: u64, get: Get) -> Result<Value, String> {
    let saved: Option<Value> = fs::read(cache).ok().and_then(|b| serde_json::from_slice(&b).ok());
    let age = saved.as_ref().and_then(|v| v["fetched"].as_u64()).and_then(|t| now.checked_sub(t));
    if let (Some(saved), Some(true)) = (&saved, age.map(|a| a < FRESH_MS)) {
        return Ok(saved.clone());
    }
    let loaded = get(EXCHANGE_RATE_API)
        .and_then(|b| exchange_rate_api(&b))
        .or_else(|_| get(BANK_OF_RUSSIA).and_then(|b| bank_of_russia(&b)));
    match loaded {
        Ok(mut v) => {
            v["fetched"] = json!(now);
            if let Some(dir) = cache.parent() {
                let _ = fs::create_dir_all(dir);
            }
            // Не записались — не беда: в этот раз курсы есть.
            let _ = write_atomic(cache, v.to_string().as_bytes());
            Ok(v)
        }
        // Нет сети: считаем по прошлым курсам, их дата видна у результата.
        Err(e) => saved.ok_or(e),
    }
}

/// Курсы — сколько единиц валюты за одну единицу базовой.
fn exchange_rate_api(body: &[u8]) -> Result<Value, String> {
    let v: Value = serde_json::from_slice(body).map_err(|e| e.to_string())?;
    let rates = v["rates"]
        .as_object()
        .filter(|r| v["result"] == "success" && r.contains_key("USD") && r.contains_key("RUB"))
        .filter(|r| r.values().all(|x| x.as_f64().is_some_and(|f| f > 0.0)))
        .ok_or(BROKEN)?;
    let updated = v["time_last_update_unix"].as_u64().ok_or(BROKEN)? * 1000;
    Ok(json!({ "source": "ExchangeRate-API", "base": "USD", "updated": updated, "rates": rates }))
}

/// XML в кодировке windows-1251, но всё нужное в нём записано латиницей и цифрами.
fn bank_of_russia(body: &[u8]) -> Result<Value, String> {
    let text = String::from_utf8_lossy(body);
    let updated = text
        .split("Date=\"")
        .nth(1)
        .and_then(|s| s.split('"').next())
        .and_then(day_ms)
        .ok_or(BROKEN)?;
    let mut rates = Map::new();
    rates.insert("RUB".into(), json!(1.0));
    for block in text.split("<Valute ").skip(1) {
        let block = block.split("</Valute>").next().unwrap_or("");
        let tag = |name: &str| block.split(&format!("<{name}>")).nth(1).and_then(|s| s.split('<').next());
        let number = |name: &str| tag(name).and_then(|s| s.trim().replace(',', ".").parse::<f64>().ok()).filter(|x| *x > 0.0);
        let (Some(code), Some(nominal), Some(value)) = (tag("CharCode"), number("Nominal"), number("Value")) else {
            continue;
        };
        if code.len() == 3 && code.bytes().all(|b| b.is_ascii_uppercase()) {
            rates.insert(code.into(), json!(nominal / value));
        }
    }
    if !rates.contains_key("USD") {
        return Err(BROKEN.into());
    }
    Ok(json!({ "source": "Банк России", "base": "RUB", "updated": updated, "rates": rates }))
}

/// «28.12.2026» — в миллисекунды; полдень, чтобы часовой пояс не сдвинул дату.
fn day_ms(date: &str) -> Option<u64> {
    let mut parts = date.split('.').map(|p| p.parse::<i64>().ok());
    let (d, m, y) = (parts.next()??, parts.next()??, parts.next()??);
    if !(1..=31).contains(&d) || !(1..=12).contains(&m) || !(1970..=9999).contains(&y) {
        return None;
    }
    let y = if m <= 2 { y - 1 } else { y };
    let year_of_era = y % 400;
    let day_of_year = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    let days = (y / 400) * 146_097 + day_of_era - 719_468;
    u64::try_from(days).ok().map(|days| days * 86_400_000 + 43_200_000)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    const ER: &str = r#"{"result":"success","time_last_update_unix":1798416152,"base_code":"USD","rates":{"USD":1,"RUB":80.5,"EUR":0.9}}"#;
    const CBR: &str = r#"<?xml version="1.0" encoding="windows-1251"?><ValCurs Date="28.12.2026" name="x"><Valute ID="R01235"><NumCode>840</NumCode><CharCode>USD</CharCode><Nominal>1</Nominal><Name>?</Name><Value>80,0000</Value><VunitRate>80</VunitRate></Valute><Valute ID="R01820"><NumCode>392</NumCode><CharCode>JPY</CharCode><Nominal>100</Nominal><Name>?</Name><Value>50,0000</Value><VunitRate>0,5</VunitRate></Valute></ValCurs>"#;

    fn cache() -> std::path::PathBuf {
        std::env::temp_dir().join(format!("blank-rates-{}", crate::store::new_id())).join("rates.json")
    }

    #[test]
    fn rates_are_cached_refreshed_and_survive_being_offline() {
        let path = cache();
        let asked = RefCell::new(0);
        let ok = |_: &str| {
            *asked.borrow_mut() += 1;
            Ok(ER.as_bytes().to_vec())
        };
        let offline = |_: &str| Err("нет сети".to_string());
        assert!(rates(&path, 1_000, &offline).is_err());
        assert_eq!(rates(&path, 1_000, &ok).unwrap()["rates"]["RUB"], 80.5);
        rates(&path, 1_000 + FRESH_MS - 1, &ok).unwrap();
        assert_eq!(*asked.borrow(), 1, "свежие курсы не запрашиваются заново");
        rates(&path, 1_000 + FRESH_MS, &ok).unwrap();
        assert_eq!(*asked.borrow(), 2);
        assert_eq!(rates(&path, 1_000 + 10 * FRESH_MS, &offline).unwrap()["rates"]["RUB"], 80.5);
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn bank_of_russia_is_the_fallback() {
        let path = cache();
        let get = |url: &str| if url == BANK_OF_RUSSIA { Ok(CBR.as_bytes().to_vec()) } else { Ok(b"<html>".to_vec()) };
        let v = rates(&path, 5, &get).unwrap();
        assert_eq!(v["source"], "Банк России");
        assert_eq!(v["rates"]["USD"], 1.0 / 80.0);
        assert_eq!(v["rates"]["JPY"], 2.0);
        // 28.12.2026, полдень по Гринвичу.
        assert_eq!(v["updated"], 1_798_459_200_000u64);
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
}
