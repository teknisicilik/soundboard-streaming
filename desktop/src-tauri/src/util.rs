// Small helpers that mirror the JavaScript coercions the Electron version relied
// on (Number(v), String(v), str.slice(0, n)), so library.json files written by
// either version read back the same way.

use serde_json::Value;

/// `Number(v)` for JSON values; `None` where JS would give NaN.
pub fn num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        Value::Null => Some(0.0),
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                Some(0.0)
            } else {
                t.parse::<f64>().ok().filter(|n| n.is_finite())
            }
        }
        _ => None,
    }
    .filter(|n| n.is_finite())
}

/// `clamp(v, lo, hi, fallback)` from the JS store.
pub fn clamp(v: &Value, lo: f64, hi: f64, fallback: f64) -> f64 {
    match num(v) {
        Some(n) => n.max(lo).min(hi),
        None => fallback,
    }
}

/// `clamp` for a field that may be missing: missing is `undefined` in JS → NaN → fallback.
pub fn clamp_opt(v: Option<&Value>, lo: f64, hi: f64, fallback: f64) -> f64 {
    v.map(|v| clamp(v, lo, hi, fallback)).unwrap_or(fallback)
}

/// `String(v)`.
pub fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => {
            let f = n.as_f64().unwrap_or(0.0);
            if f.fract() == 0.0 && f.abs() < 1e21 {
                format!("{}", f as i64)
            } else {
                n.to_string()
            }
        }
        Value::Array(a) => a.iter().map(|x| if x.is_null() { String::new() } else { js_string(x) }).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// `s.slice(0, n)` counted in UTF-16 units like JS, without splitting a surrogate pair.
pub fn trunc(s: &str, n: usize) -> String {
    let mut units = 0;
    let mut out = String::new();
    for c in s.chars() {
        units += c.len_utf16();
        if units > n {
            break;
        }
        out.push(c);
    }
    out
}

/// `String(v == null ? '' : v).slice(0, n)`
pub fn str_or_empty(v: Option<&Value>, n: usize) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(v) => trunc(&js_string(v), n),
    }
}

/// `String(v || fallback).slice(0, n)` (falsy → fallback)
pub fn str_or(v: Option<&Value>, fallback: &str, n: usize) -> String {
    let falsy = match v {
        None | Some(Value::Null) => true,
        Some(Value::Bool(b)) => !b,
        Some(Value::String(s)) => s.is_empty(),
        Some(Value::Number(x)) => x.as_f64().map(|f| f == 0.0 || f.is_nan()).unwrap_or(true),
        _ => false,
    };
    if falsy {
        trunc(fallback, n)
    } else {
        trunc(&js_string(v.unwrap()), n)
    }
}

pub fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Number(x)) => x.as_f64().map(|f| f != 0.0 && !f.is_nan()).unwrap_or(false),
        _ => true,
    }
}

pub fn new_id() -> String {
    let b: [u8; 6] = rand::random();
    b.iter().map(|x| format!("{x:02x}")).collect()
}

pub fn new_pin() -> String {
    format!("{:06}", rand::random::<u64>() % 1_000_000)
}

pub fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// `path.basename` for both separators.
pub fn basename(p: &str) -> &str {
    p.rsplit(['/', '\\']).next().unwrap_or(p)
}

/// Splits "name.ext" into ("name", ".ext") like path.basename / path.extname.
pub fn split_ext(file: &str) -> (&str, String) {
    let base = basename(file);
    match base.rfind('.') {
        Some(i) if i > 0 => (&base[..i], base[i..].to_lowercase()),
        _ => (base, String::new()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn coercions() {
        assert_eq!(clamp(&json!("3"), 0.0, 10.0, 1.0), 3.0);
        assert_eq!(clamp(&json!("x"), 0.0, 10.0, 1.0), 1.0);
        assert_eq!(clamp(&json!(99), 0.0, 10.0, 1.0), 10.0);
        assert_eq!(js_string(&json!(4)), "4");
        assert_eq!(clamp_opt(None, 2.0, 10.0, 4.0), 4.0);
        assert_eq!(clamp_opt(Some(&json!(null)), 2.0, 10.0, 4.0), 2.0);
        assert_eq!(trunc("🔊🔊🔊🔊🔊", 8), "🔊🔊🔊🔊");
        assert_eq!(split_ext("C:\\x\\Air_Horn.MP3"), ("Air_Horn", ".mp3".into()));
        assert_eq!(split_ext(".hidden"), (".hidden", String::new()));
        assert_eq!(new_pin().len(), 6);
        assert_eq!(new_id().len(), 12);
    }
}
