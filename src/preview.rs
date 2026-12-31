//! Предпросмотр ссылки: название, описание и картинка страницы.
//! Сюда же сходит за курсами валют `rates`: сеть нужна лишь когда пользователь сам о чём-то просит.
//!
//! Крупные сервисы отдают программам страницу без данных о ролике или записи, поэтому для них
//! спрашиваем официальный адрес для встраивания (oEmbed), а страницу разбираем как дополнение.

use crate::api::{self, Reply};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{io::Read, sync::Arc, time::Duration};

const MAX_PAGE: u64 = 3_000_000;
const MAX_IMAGE: u64 = 4_000_000;

/// Обычная строка браузера с пометкой приложения: по незнакомой многие сайты отдают пустышку.
const BROWSER: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Blank-LinkPreview/1.2";
/// Запасная: некоторые сайты, наоборот, отказывают «браузеру» без браузерного поведения.
const PLAIN: &str = "Mozilla/5.0 (compatible; Blank-LinkPreview/1.2)";

/// Вызывается из отдельного потока: хранилище не нужно и не блокируется.
pub fn reply(body: &[u8]) -> Reply {
    let request = serde_json::from_slice::<Value>(body).unwrap_or_default();
    let url = request["url"].as_str().unwrap_or_default();
    let languages = if request["lang"] == "en" { "en-US,en;q=0.9" } else { "ru,en;q=0.8" };
    api::json_reply(fetch(url, languages))
}

struct Page {
    url: String,
    mime: String,
    data: Vec<u8>,
}

/// Откуда берутся страницы: из сети или из подмены в тестах.
type Get<'a> = &'a dyn Fn(&str, u64) -> Result<Page, String>;

fn agent(proxy: Option<ureq::Proxy>) -> Result<ureq::Agent, String> {
    let tls = native_tls::TlsConnector::new().map_err(|e| e.to_string())?;
    let builder = ureq::AgentBuilder::new()
        .tls_connector(Arc::new(tls))
        .timeout(Duration::from_secs(8))
        .redirects(6);
    Ok(match proxy {
        Some(proxy) => builder.proxy(proxy),
        None => builder,
    }
    .build())
}

/// Прокси из настроек Windows: так же ходит браузер, когда VPN работает «системным прокси».
pub(crate) fn system_proxy() -> Option<ureq::Proxy> {
    #[cfg(windows)]
    {
        crate::winsys::system_proxy().and_then(|address| ureq::Proxy::new(address).ok())
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// Два пути в сеть: напрямую и через прокси из настроек Windows.
struct Net {
    direct: ureq::Agent,
    proxied: Option<ureq::Agent>,
}

impl Net {
    fn new() -> Result<Net, String> {
        Ok(Net { direct: agent(None)?, proxied: system_proxy().map(|p| agent(Some(p))).transpose()? })
    }

    fn get(&self, url: &str, limit: u64, languages: &str) -> Result<Page, String> {
        if !is_web(url) {
            return Err("Только веб-ссылки".into());
        }
        let routes = match &self.proxied {
            Some(proxied) if !is_local(url) => vec![proxied, &self.direct],
            _ => vec![&self.direct],
        };
        let mut failure = String::new();
        for route in routes {
            for user_agent in [BROWSER, PLAIN] {
                let res = route
                    .get(url)
                    .set("User-Agent", user_agent)
                    .set("Accept", "text/html,application/xhtml+xml,application/json,image/*;q=0.9,*/*;q=0.5")
                    .set("Accept-Language", languages)
                    .call();
                match res {
                    Ok(res) => return read(res, limit),
                    Err(e) => {
                        let unreachable = matches!(e, ureq::Error::Transport(_));
                        failure = format!("Страница не открылась: {e}");
                        // Не дозвонились — другая строка браузера не поможет, пробуем другой путь.
                        if unreachable {
                            break;
                        }
                    }
                }
            }
        }
        Err(failure)
    }
}

fn fetch(url: &str, languages: &str) -> Result<Value, String> {
    let net = Net::new()?;
    preview(url, &|url, limit| net.get(url, limit, languages))
}

/// Скачивает небольшой документ тем же путём, что и страницы для предпросмотра.
pub fn download(url: &str, limit: u64) -> Result<Vec<u8>, String> {
    Net::new()?.get(url, limit, "ru,en;q=0.8").map(|page| page.data)
}

fn read(res: ureq::Response, limit: u64) -> Result<Page, String> {
    let url = res.get_url().to_string();
    let mime = res.header("content-type").unwrap_or("").to_lowercase();
    let mut data = Vec::new();
    res.into_reader()
        .take(limit)
        .read_to_end(&mut data)
        .map_err(|e| e.to_string())?;
    Ok(Page { url, mime, data })
}

fn is_web(url: &str) -> bool {
    let lower = url.get(..8).unwrap_or(url).to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

fn image_ext(d: &[u8]) -> Option<&'static str> {
    if d.starts_with(b"\x89PNG") {
        Some("png")
    } else if d.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("jpg")
    } else if d.starts_with(b"GIF8") {
        Some("gif")
    } else if d.len() > 12 && &d[..4] == b"RIFF" && &d[8..12] == b"WEBP" {
        Some("webp")
    } else {
        None
    }
}

fn picture(data: &[u8]) -> Option<Value> {
    if data.len() as u64 > MAX_IMAGE {
        return None;
    }
    image_ext(data).map(|ext| json!({ "ext": ext, "data": STANDARD.encode(data) }))
}

/// Имя сайта без «www.» и путь с параметрами.
fn split(url: &str) -> (String, &str) {
    let rest = url.split_once("://").map_or(url, |x| x.1);
    let rest = rest.split('#').next().unwrap_or(rest);
    let at = rest.find(['/', '?']).unwrap_or(rest.len());
    let (authority, tail) = rest.split_at(at);
    let host = authority.rsplit('@').next().unwrap_or(authority).to_ascii_lowercase();
    (host.strip_prefix("www.").unwrap_or(&host).to_string(), tail)
}

fn host(url: &str) -> String {
    split(url).0
}

fn is_local(url: &str) -> bool {
    let host = host(url);
    let name = host.split(':').next().unwrap_or(&host);
    name == "localhost" || name.starts_with("127.") || name.starts_with("192.168.") || name.starts_with("10.")
}

/// Номер ролика из любого вида ссылки YouTube.
fn youtube_id(url: &str) -> Option<String> {
    let (host, tail) = split(url);
    let (path, query) = tail.split_once('?').unwrap_or((tail, ""));
    let found = match host.strip_prefix("m.").unwrap_or(&host) {
        "youtu.be" => path.trim_start_matches('/').split('/').next(),
        "youtube.com" | "music.youtube.com" | "youtube-nocookie.com" => {
            if path == "/watch" {
                query.split('&').find_map(|pair| pair.strip_prefix("v="))
            } else {
                ["/shorts/", "/live/", "/embed/", "/v/"]
                    .iter()
                    .find_map(|p| path.strip_prefix(p))
                    .and_then(|rest| rest.split('/').next())
            }
        }
        _ => None,
    }?;
    let valid = found.len() == 11 && found.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    valid.then(|| found.to_string())
}

fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// Адрес oEmbed для сервисов, страницам которых полагаться нельзя.
fn oembed_address(url: &str) -> Option<String> {
    let (host, tail) = split(url);
    let host = host.strip_prefix("m.").unwrap_or(&host);
    let mut target = url.to_string();
    let endpoint = if let Some(id) = youtube_id(url) {
        target = format!("https://www.youtube.com/watch?v={id}");
        "https://www.youtube.com/oembed?format=json&"
    } else {
        match host {
            "youtube.com" | "music.youtube.com" if tail.starts_with("/playlist") => "https://www.youtube.com/oembed?format=json&",
            "vimeo.com" => "https://vimeo.com/api/oembed.json?",
            "tiktok.com" => "https://www.tiktok.com/oembed?",
            "soundcloud.com" => "https://soundcloud.com/oembed?format=json&",
            "open.spotify.com" => "https://open.spotify.com/oembed?",
            "rutube.ru" if tail.starts_with("/video/") || tail.starts_with("/shorts/") => "https://rutube.ru/api/oembed/?format=json&",
            "reddit.com" if tail.contains("/comments/") => "https://www.reddit.com/oembed?",
            "twitter.com" | "x.com" if tail.contains("/status/") => {
                target = format!("https://twitter.com{tail}");
                "https://publish.twitter.com/oembed?omit_script=1&"
            }
            "dailymotion.com" | "dai.ly" => "https://www.dailymotion.com/services/oembed?format=json&",
            "flickr.com" | "flic.kr" => "https://www.flickr.com/services/oembed/?format=json&",
            _ => return None,
        }
    };
    Some(format!("{endpoint}url={}", encode(&target)))
}

// ---------- сборка предпросмотра ----------

#[derive(Default)]
struct Embed {
    title: String,
    description: String,
    author: String,
    provider: String,
    image: Option<String>,
}

fn oembed(address: &str, get: Get) -> Option<Embed> {
    let page = get(address, MAX_PAGE).ok()?;
    let v: Value = serde_json::from_slice(&page.data).ok()?;
    let text = |key: &str, max| clean(v[key].as_str().unwrap_or(""), max);
    let mut embed = Embed {
        title: text("title", 200),
        description: text("description", 300),
        author: text("author_name", 60),
        provider: text("provider_name", 40),
        image: v["thumbnail_url"].as_str().map(str::to_string),
    };
    // У записей X нет названия: заголовком становится автор, а текст лежит внутри разметки.
    if embed.title.is_empty() && !embed.author.is_empty() {
        embed.title = embed.author.clone();
        if let Some(quote) = v["html"].as_str().and_then(paragraph) {
            embed.description = quote;
        }
    }
    (!embed.title.is_empty()).then_some(embed)
}

/// Текст первого абзаца без тегов.
fn paragraph(html: &str) -> Option<String> {
    let from = html.find("<p")?;
    let from = from + html[from..].find('>')? + 1;
    let to = from + html[from..].find("</p>")?;
    let mut text = String::new();
    let mut inside = false;
    for c in html[from..to].replace("<br>", " ").chars() {
        match c {
            '<' => inside = true,
            '>' => inside = false,
            _ if !inside => text.push(c),
            _ => {}
        }
    }
    Some(clean(&text, 300))
}

/// Заглушки вместо страницы: проверка на робота, отказ в доступе и тому подобное.
fn is_stub(meta: &Meta) -> bool {
    let title = meta.title.to_lowercase();
    if title == "- youtube" {
        return true;
    }
    // Настоящая страница с разметкой для соцсетей заглушкой не бывает.
    !meta.social
        && ["just a moment", "attention required", "access denied", "403 forbidden", "robot check", "are you a robot", "are you human", "captcha", "security check", "вы не робот", "вы робот", "доступ запрещ", "доступ ограничен", "проверка браузера", "ddos-guard"]
            .iter()
            .any(|stub| title.starts_with(stub))
}

fn load_picture(sources: &[String], base: &str, get: Get) -> Option<Value> {
    sources
        .iter()
        .filter_map(|src| join(base, src))
        .find_map(|src| get(&src, MAX_IMAGE + 1).ok().and_then(|p| picture(&p.data)))
}

fn preview(url: &str, get: Get) -> Result<Value, String> {
    if !is_web(url) {
        return Err("Только веб-ссылки".into());
    }
    let video = youtube_id(url);
    let mut embed = oembed_address(url).and_then(|address| oembed(&address, get));
    let target = video.as_ref().map_or_else(|| url.to_string(), |id| format!("https://www.youtube.com/watch?v={id}"));
    let page = match get(&target, MAX_PAGE) {
        Ok(page) => Some(page),
        Err(e) if embed.is_none() => return Err(e),
        Err(_) => None,
    };
    let base = page.as_ref().map_or_else(|| target.clone(), |p| p.url.clone());

    if let Some(page) = page.as_ref().filter(|p| p.mime.starts_with("image/")) {
        let image = picture(&page.data).ok_or("Картинка не подходит для предпросмотра")?;
        let name = base.split(['?', '#']).next().unwrap_or("").rsplit('/').next().unwrap_or("");
        return Ok(json!({ "title": name, "description": "", "site": host(&base), "image": image }));
    }

    let mut meta = page.map(|p| parse(&decode(&p.data, &p.mime))).unwrap_or_default();
    if is_stub(&meta) {
        meta = Meta::default();
    }
    // Сайты без готовой разметки часто сами указывают свой адрес oEmbed.
    if embed.is_none() && (!meta.social || meta.image.is_none()) {
        embed = meta.oembed.as_deref().and_then(|a| join(&base, a)).and_then(|a| oembed(&a, get));
    }

    let mut images: Vec<String> = Vec::new();
    let (title, description, site) = match embed {
        Some(embed) => {
            // Описание со страницы берём, только если это действительно страница той же записи.
            let genuine = !meta.title.is_empty() && meta.title == embed.title;
            let youtube = video.is_some();
            if let Some(id) = &video {
                // Крупный кадр есть не у всех роликов, средний — всегда и без чёрных полос.
                images.extend(["maxresdefault", "mqdefault"].map(|size| format!("https://i.ytimg.com/vi/{id}/{size}.jpg")));
            }
            images.extend(embed.image.clone());
            images.extend(meta.image.clone());
            let description = if genuine && !meta.description.is_empty() {
                meta.description.clone()
            } else if !embed.description.is_empty() {
                embed.description.clone()
            } else if youtube {
                String::new()
            } else {
                meta.description.clone()
            };
            let provider = [embed.provider.clone(), meta.site.clone(), host(&base)]
                .into_iter()
                .find(|s| !s.is_empty())
                .unwrap_or_default();
            let site = if embed.author.is_empty() || embed.author == embed.title {
                provider
            } else {
                format!("{provider} · {}", embed.author)
            };
            (embed.title, description, site)
        }
        None => {
            images.extend(meta.image.clone());
            let site = if meta.site.is_empty() { host(&base) } else { meta.site.clone() };
            (meta.title, meta.description, site)
        }
    };

    let image = load_picture(&images, &base, get);
    if title.is_empty() && image.is_none() {
        return Err("На странице нет данных для предпросмотра".into());
    }
    Ok(json!({ "title": title, "description": description, "site": site, "image": image }))
}

// ---------- разбор страницы ----------

/// Кириллица в старой кодировке всё ещё встречается.
fn decode(data: &[u8], mime: &str) -> String {
    let head = String::from_utf8_lossy(&data[..data.len().min(4096)]).to_ascii_lowercase();
    let cp1251 = mime.contains("windows-1251")
        || head.contains("charset=windows-1251")
        || head.contains("charset=\"windows-1251");
    if !cp1251 {
        return String::from_utf8_lossy(data).into_owned();
    }
    const HIGH: &str = "ЂЃ‚ѓ„…†‡€‰Љ‹ЊЌЋЏђ‘’“”•–— ™љ›њќћџ ЎўЈ¤Ґ¦§Ё©Є«¬ ®Ї°±Ііґµ¶·ё№є»јЅѕї";
    let high: Vec<char> = HIGH.chars().collect();
    data.iter()
        .map(|&b| match b {
            0..=0x7f => b as char,
            0x80..=0xbf => high[(b - 0x80) as usize],
            _ => char::from_u32(0x410 + u32::from(b - 0xc0)).unwrap_or(' '),
        })
        .collect()
}

#[derive(Default)]
struct Meta {
    title: String,
    description: String,
    site: String,
    image: Option<String>,
    /// Есть разметка для соцсетей (Open Graph или Twitter).
    social: bool,
    oembed: Option<String>,
}

/// Данные из блоков JSON-LD: название, описание, картинка.
fn linked_data(html: &str, lower: &str) -> [Option<String>; 3] {
    let mut out = [None, None, None];
    for (at, _) in lower.match_indices("application/ld+json") {
        let Some(from) = lower[at..].find('>').map(|i| at + i + 1) else { continue };
        let Some(to) = lower[from..].find("</script").map(|i| from + i) else { continue };
        let Ok(value) = serde_json::from_str::<Value>(html[from..to].trim()) else { continue };
        let mut queue = vec![&value];
        while let Some(v) = queue.pop() {
            match v {
                Value::Array(list) => queue.extend(list.iter().rev()),
                Value::Object(map) => {
                    if let Some(graph) = map.get("@graph") {
                        queue.push(graph);
                    }
                    // Крошки, организации и авторы тоже имеют «name», поэтому смотрим на тип.
                    let kind = map.get("@type").map(Value::to_string).unwrap_or_default();
                    if !["Article", "Posting", "VideoObject", "Product", "Recipe", "Movie", "Book", "Event", "WebPage"]
                        .iter()
                        .any(|k| kind.contains(k))
                    {
                        continue;
                    }
                    let text = |keys: [&str; 2]| keys.iter().find_map(|k| map.get(*k).and_then(Value::as_str)).map(str::to_string);
                    let picture = ["thumbnailUrl", "image"].iter().find_map(|k| {
                        let mut v = map.get(*k)?;
                        if let Value::Array(list) = v {
                            v = list.first()?;
                        }
                        v.as_str().or_else(|| v["url"].as_str()).map(str::to_string)
                    });
                    for (slot, found) in out.iter_mut().zip([text(["headline", "name"]), text(["description", "description"]), picture]) {
                        if slot.is_none() {
                            *slot = found.filter(|s| !s.trim().is_empty());
                        }
                    }
                }
                _ => {}
            }
        }
    }
    out
}

/// Атрибуты тега, начинающегося в начале `tag` (без имени тега).
fn attributes(tag: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut chars = tag.chars().peekable();
    loop {
        while chars.peek().is_some_and(|c| c.is_whitespace() || *c == '/') {
            chars.next();
        }
        if matches!(chars.peek(), None | Some('>')) {
            return out;
        }
        let mut name = String::new();
        while let Some(&c) = chars.peek() {
            if c.is_whitespace() || c == '>' || (c == '=' && !name.is_empty()) {
                break;
            }
            name.push(c.to_ascii_lowercase());
            chars.next();
        }
        while chars.peek().is_some_and(|c| c.is_whitespace()) {
            chars.next();
        }
        let mut value = String::new();
        if chars.peek() == Some(&'=') {
            chars.next();
            while chars.peek().is_some_and(|c| c.is_whitespace()) {
                chars.next();
            }
            match chars.peek() {
                Some(&q @ ('"' | '\'')) => {
                    chars.next();
                    for c in chars.by_ref() {
                        if c == q {
                            break;
                        }
                        value.push(c);
                    }
                }
                _ => {
                    while let Some(&c) = chars.peek() {
                        if c.is_whitespace() || c == '>' {
                            break;
                        }
                        value.push(c);
                        chars.next();
                    }
                }
            }
        }
        out.push((name, value));
    }
}

fn entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let decoded = rest.find(';').filter(|&end| end <= 10).and_then(|end| {
            let name = &rest[1..end];
            let c = match name {
                "amp" => '&',
                "lt" => '<',
                "gt" => '>',
                "quot" => '"',
                "apos" => '\'',
                "nbsp" => ' ',
                "mdash" => '—',
                "ndash" => '–',
                "hellip" => '…',
                "laquo" => '«',
                "raquo" => '»',
                "copy" => '©',
                "middot" => '·',
                "lsquo" => '‘',
                "rsquo" => '’',
                "ldquo" => '“',
                "rdquo" => '”',
                _ => {
                    let num = name.strip_prefix('#')?;
                    let code = match num.strip_prefix(['x', 'X']) {
                        Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                        None => num.parse().ok()?,
                    };
                    char::from_u32(code)?
                }
            };
            Some((c, end))
        });
        match decoded {
            Some((c, end)) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn clean(s: &str, max: usize) -> String {
    let text = entities(s).split_whitespace().collect::<Vec<_>>().join(" ");
    match text.char_indices().nth(max) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text,
    }
}

fn parse(html: &str) -> Meta {
    // Нижний регистр только для ASCII: позиции байтов не сдвигаются.
    let lower = html.to_ascii_lowercase();
    let mut found: Vec<(String, String)> = Vec::new();
    for (at, _) in lower.match_indices("<meta") {
        let a = attributes(&html[at + 5..]);
        let value = |k: &str| a.iter().find(|(n, _)| n == k).map(|x| x.1.as_str());
        if let (Some(key), Some(content)) = (value("property").or_else(|| value("name")).or_else(|| value("itemprop")), value("content")) {
            if !content.trim().is_empty() {
                found.push((key.to_ascii_lowercase(), content.to_string()));
            }
        }
    }
    let first = |keys: &[&str]| {
        keys.iter()
            .find_map(|k| found.iter().find(|(n, _)| n == k).map(|x| x.1.clone()))
    };
    let tag_title = lower.find("<title").and_then(|at| {
        let from = at + lower[at..].find('>')? + 1;
        let to = from + lower[from..].find("</title")?;
        Some(html[from..to].to_string())
    });
    let linked_image = lower.match_indices("<link").find_map(|(at, _)| {
        let a = attributes(&html[at + 5..]);
        a.iter().any(|(n, v)| n == "rel" && v == "image_src").then(|| {
            a.iter().find(|(n, _)| n == "href").map(|x| x.1.clone())
        })?
    });
    let discovered = lower.match_indices("<link").find_map(|(at, _)| {
        let a = attributes(&html[at + 5..]);
        a.iter()
            .any(|(n, v)| n == "type" && v.eq_ignore_ascii_case("application/json+oembed"))
            .then(|| a.iter().find(|(n, _)| n == "href").map(|x| entities(&x.1)))?
    });
    let [data_title, data_description, data_image] = linked_data(html, &lower);
    let social_title = first(&["og:title", "twitter:title"]);
    let social = social_title.is_some();
    Meta {
        title: clean(&social_title.or(data_title).or(tag_title).or_else(|| first(&["title"])).unwrap_or_default(), 200),
        description: clean(&first(&["og:description", "twitter:description", "description"]).or(data_description).unwrap_or_default(), 300),
        site: clean(&first(&["og:site_name"]).unwrap_or_default(), 60),
        image: first(&["og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:image:src", "thumbnailurl", "image"])
            .or(data_image)
            .or(linked_image)
            .map(|s| entities(s.trim())),
        social,
        oembed: discovered,
    }
}

/// Адрес картинки относительно страницы.
fn join(base: &str, link: &str) -> Option<String> {
    if is_web(link) {
        return Some(link.to_string());
    }
    let (scheme, rest) = base.split_once("://")?;
    if let Some(tail) = link.strip_prefix("//") {
        return Some(format!("{scheme}://{tail}"));
    }
    if link.split(['/', '?', '#']).next().is_some_and(|s| s.contains(':')) {
        return None;
    }
    let path = rest.split(['?', '#']).next().unwrap_or(rest);
    let origin = path.split('/').next().unwrap_or(path);
    if link.starts_with('/') {
        return Some(format!("{scheme}://{origin}{link}"));
    }
    let dir = path.rfind('/').map_or(path, |at| &path[..at]);
    Some(format!("{scheme}://{dir}/{link}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_open_graph_entities_and_old_encoding() {
        let m = parse(
            "<HEAD><TITLE>запасное</TITLE><meta content='Кот &amp; пёс &#171;дома&#187;' property=og:title>\
             <meta name=\"description\" content=\"a > b\"><meta property=\"og:image\" content=\"/i.png?a=1&amp;b=2\">",
        );
        assert_eq!(m.title, "Кот & пёс «дома»");
        assert_eq!(m.description, "a > b");
        assert_eq!(m.image.as_deref(), Some("/i.png?a=1&b=2"));
        assert_eq!(decode(&[0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0xb8], "text/html; charset=windows-1251"), "Приветё");
    }

    #[test]
    fn resolves_relative_image_addresses() {
        let base = "https://a.ru/x/y.html?q=/1";
        assert_eq!(join(base, "p.png").unwrap(), "https://a.ru/x/p.png");
        assert_eq!(join(base, "/p.png").unwrap(), "https://a.ru/p.png");
        assert_eq!(join(base, "//cdn.ru/p.png").unwrap(), "https://cdn.ru/p.png");
        assert_eq!(join("https://a.ru", "p.png").unwrap(), "https://a.ru/p.png");
        assert!(join(base, "data:image/png;base64,AA").is_none());
        assert!(join(base, "file:///etc/passwd").is_none());
    }

    const JPEG: &[u8] = &[0xff, 0xd8, 0xff, 0xe0, 1, 2, 3];

    /// Подмена сети: адрес начинается с ключа — отдаём его содержимое, иначе «404».
    fn web(pages: Vec<(&'static str, &'static str, Vec<u8>)>) -> impl Fn(&str, u64) -> Result<Page, String> {
        move |url, _| {
            pages
                .iter()
                .find(|(prefix, _, _)| url.starts_with(prefix))
                .map(|(_, mime, data)| Page { url: url.to_string(), mime: mime.to_string(), data: data.clone() })
                .ok_or_else(|| format!("Страница не открылась: 404 {url}"))
        }
    }

    const STUB: &str = "<title> - YouTube</title><meta name=description content='Смотрите любимые видео'>";
    const VIDEO: &str = r#"{"title":"Never Gonna Give You Up","author_name":"Rick Astley","provider_name":"YouTube","thumbnail_url":"https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"}"#;

    #[test]
    fn youtube_links_of_every_kind() {
        for url in [
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://youtube.com/watch?list=x&v=dQw4w9WgXcQ&t=10s",
            "https://m.youtube.com/watch?v=dQw4w9WgXcQ#c",
            "https://youtu.be/dQw4w9WgXcQ?si=abc",
            "https://www.youtube.com/shorts/dQw4w9WgXcQ",
            "https://www.youtube.com/live/dQw4w9WgXcQ?feature=share",
            "https://music.youtube.com/watch?v=dQw4w9WgXcQ",
        ] {
            assert_eq!(youtube_id(url).as_deref(), Some("dQw4w9WgXcQ"), "{url}");
            assert!(oembed_address(url).unwrap().ends_with("url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ"));
        }
        for url in ["https://youtube.com/@channel", "https://youtube.com.example.org/watch?v=dQw4w9WgXcQ", "https://youtu.be/short"] {
            assert_eq!(youtube_id(url), None, "{url}");
        }
    }

    #[test]
    fn youtube_stub_page_is_replaced_by_embed_data() {
        let get = web(vec![
            ("https://www.youtube.com/oembed", "application/json", VIDEO.into()),
            ("https://www.youtube.com/watch", "text/html", STUB.into()),
            ("https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault", "image/jpeg", JPEG.to_vec()),
        ]);
        let v = preview("https://youtu.be/dQw4w9WgXcQ", &get).unwrap();
        assert_eq!(v["title"], "Never Gonna Give You Up");
        assert_eq!(v["site"], "YouTube · Rick Astley");
        assert_eq!(v["description"], "");
        assert_eq!(v["image"]["ext"], "jpg");
    }

    #[test]
    fn youtube_description_comes_from_a_real_page_only() {
        let real = "<meta property=og:title content='Never Gonna Give You Up'><meta property=og:description content='Официальный клип'>";
        let get = web(vec![
            ("https://www.youtube.com/oembed", "application/json", VIDEO.into()),
            ("https://www.youtube.com/watch", "text/html", real.into()),
        ]);
        assert_eq!(preview("https://youtu.be/dQw4w9WgXcQ", &get).unwrap()["description"], "Официальный клип");
        // Без ответа сервиса заглушка не превращается в карточку.
        let get = web(vec![("https://www.youtube.com/watch", "text/html", STUB.into())]);
        assert!(preview("https://youtu.be/dQw4w9WgXcQ", &get).is_err());
    }

    #[test]
    fn robot_checks_are_not_cards_but_real_articles_are() {
        let get = web(vec![("https://a.ru/", "text/html", "<title>Just a moment...</title>".into())]);
        assert!(preview("https://a.ru/x", &get).is_err());
        let article = "<meta property=og:title content='Access denied: история одной ошибки'>";
        let get = web(vec![("https://a.ru/", "text/html", article.into())]);
        assert!(preview("https://a.ru/x", &get).is_ok());
    }

    #[test]
    fn linked_data_and_discovered_oembed() {
        let html = r#"<title>Сайт</title><script type="application/ld+json">{"@graph":[{"@type":"Organization","name":"Издатель"},
            {"@type":"NewsArticle","headline":"Заголовок статьи","description":"Кратко","image":[{"url":"/p.jpg"}]}]}</script>"#;
        let get = web(vec![("https://a.ru/n", "text/html", html.into()), ("https://a.ru/p.jpg", "image/jpeg", JPEG.to_vec())]);
        let v = preview("https://a.ru/n", &get).unwrap();
        assert_eq!((v["title"].as_str().unwrap(), v["description"].as_str().unwrap()), ("Заголовок статьи", "Кратко"));
        assert_eq!(v["image"]["ext"], "jpg");

        let html = r#"<title>Плеер</title><link rel=alternate type="application/json+oembed" href="/oe?u=1&amp;f=json">"#;
        let answer = r#"{"title":"Ролик","author_name":"Автор","provider_name":"Видео","thumbnail_url":"/t.jpg"}"#;
        let get = web(vec![
            ("https://b.ru/v", "text/html", html.into()),
            ("https://b.ru/oe?u=1&f=json", "application/json", answer.into()),
            ("https://b.ru/t.jpg", "image/jpeg", JPEG.to_vec()),
        ]);
        let v = preview("https://b.ru/v", &get).unwrap();
        assert_eq!((v["title"].as_str().unwrap(), v["site"].as_str().unwrap()), ("Ролик", "Видео · Автор"));
        assert_eq!(v["image"]["ext"], "jpg");
    }

    #[test]
    fn x_post_text_comes_from_embed_markup() {
        let answer = r##"{"author_name":"Имя","provider_name":"Twitter","html":"<blockquote><p lang=\"ru\">Привет <a href=\"#\">#мир</a></p>&mdash; Имя</blockquote>"}"##;
        let get = web(vec![("https://publish.twitter.com/oembed", "application/json", answer.into())]);
        let v = preview("https://x.com/user/status/1", &get).unwrap();
        assert_eq!((v["title"].as_str().unwrap(), v["description"].as_str().unwrap()), ("Имя", "Привет #мир"));
    }
}
