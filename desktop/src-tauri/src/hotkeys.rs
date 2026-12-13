// Global hotkeys. The UI records Electron-style accelerators ("Ctrl+Alt+End",
// "num5", "F13") and library.json stores them that way; this turns them into
// global-shortcut keys.

use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};

fn key_code(k: &str) -> Option<Code> {
    let lower = k.to_ascii_lowercase();
    if k.len() == 1 {
        let c = k.chars().next().unwrap().to_ascii_uppercase();
        let code = match c {
            'A' => Code::KeyA, 'B' => Code::KeyB, 'C' => Code::KeyC, 'D' => Code::KeyD, 'E' => Code::KeyE,
            'F' => Code::KeyF, 'G' => Code::KeyG, 'H' => Code::KeyH, 'I' => Code::KeyI, 'J' => Code::KeyJ,
            'K' => Code::KeyK, 'L' => Code::KeyL, 'M' => Code::KeyM, 'N' => Code::KeyN, 'O' => Code::KeyO,
            'P' => Code::KeyP, 'Q' => Code::KeyQ, 'R' => Code::KeyR, 'S' => Code::KeyS, 'T' => Code::KeyT,
            'U' => Code::KeyU, 'V' => Code::KeyV, 'W' => Code::KeyW, 'X' => Code::KeyX, 'Y' => Code::KeyY,
            'Z' => Code::KeyZ,
            '0' => Code::Digit0, '1' => Code::Digit1, '2' => Code::Digit2, '3' => Code::Digit3, '4' => Code::Digit4,
            '5' => Code::Digit5, '6' => Code::Digit6, '7' => Code::Digit7, '8' => Code::Digit8, '9' => Code::Digit9,
            '-' => Code::Minus, '=' => Code::Equal, '[' => Code::BracketLeft, ']' => Code::BracketRight,
            ';' => Code::Semicolon, '\'' => Code::Quote, ',' => Code::Comma, '.' => Code::Period,
            '/' => Code::Slash, '\\' => Code::Backslash, '`' => Code::Backquote,
            _ => return None,
        };
        return Some(code);
    }
    if let Some(n) = lower.strip_prefix('f').and_then(|n| n.parse::<u8>().ok()) {
        let f = [
            Code::F1, Code::F2, Code::F3, Code::F4, Code::F5, Code::F6, Code::F7, Code::F8, Code::F9, Code::F10,
            Code::F11, Code::F12, Code::F13, Code::F14, Code::F15, Code::F16, Code::F17, Code::F18, Code::F19,
            Code::F20, Code::F21, Code::F22, Code::F23, Code::F24,
        ];
        return f.get((n as usize).checked_sub(1)?).copied();
    }
    if let Some(n) = lower.strip_prefix("num").and_then(|n| n.parse::<u8>().ok()) {
        let nums = [
            Code::Numpad0, Code::Numpad1, Code::Numpad2, Code::Numpad3, Code::Numpad4, Code::Numpad5, Code::Numpad6,
            Code::Numpad7, Code::Numpad8, Code::Numpad9,
        ];
        return nums.get(n as usize).copied();
    }
    Some(match lower.as_str() {
        "space" => Code::Space,
        "enter" | "return" => Code::Enter,
        "tab" => Code::Tab,
        "backspace" => Code::Backspace,
        "delete" | "del" => Code::Delete,
        "insert" => Code::Insert,
        "home" => Code::Home,
        "end" => Code::End,
        "pageup" => Code::PageUp,
        "pagedown" => Code::PageDown,
        "up" => Code::ArrowUp,
        "down" => Code::ArrowDown,
        "left" => Code::ArrowLeft,
        "right" => Code::ArrowRight,
        "numadd" => Code::NumpadAdd,
        "numsub" => Code::NumpadSubtract,
        "nummult" => Code::NumpadMultiply,
        "numdiv" => Code::NumpadDivide,
        "numdec" => Code::NumpadDecimal,
        "printscreen" => Code::PrintScreen,
        "pause" => Code::Pause,
        "scrolllock" => Code::ScrollLock,
        "esc" | "escape" => Code::Escape,
        _ => return None,
    })
}

/// "Ctrl+Shift+K" → Shortcut. `None` when it can't be represented.
pub fn parse_accel(accel: &str) -> Option<Shortcut> {
    let parts: Vec<&str> = accel.split('+').map(str::trim).filter(|p| !p.is_empty()).collect();
    let (key, mods) = parts.split_last()?;
    let mut m = Modifiers::empty();
    for p in mods {
        m |= match p.to_ascii_lowercase().as_str() {
            "ctrl" | "control" | "commandorcontrol" | "cmdorctrl" => Modifiers::CONTROL,
            "alt" | "option" | "altgr" => Modifiers::ALT,
            "shift" => Modifiers::SHIFT,
            "super" | "meta" | "cmd" | "command" | "win" => Modifiers::SUPER,
            _ => return None,
        };
    }
    Some(Shortcut::new(if m.is_empty() { None } else { Some(m) }, key_code(key)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn electron_accelerators() {
        let s = parse_accel("Ctrl+Alt+End").unwrap();
        assert_eq!(s, Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::End));
        assert_eq!(parse_accel("num5").unwrap(), Shortcut::new(None, Code::Numpad5));
        assert_eq!(parse_accel("F13").unwrap(), Shortcut::new(None, Code::F13));
        assert_eq!(parse_accel("Shift+/").unwrap(), Shortcut::new(Some(Modifiers::SHIFT), Code::Slash));
        assert_eq!(parse_accel("Super+Q").unwrap(), Shortcut::new(Some(Modifiers::SUPER), Code::KeyQ));
        assert!(parse_accel("Ctrl+").is_none());
        assert!(parse_accel("Hyper+A").is_none());
        assert!(parse_accel("").is_none());
    }
}
