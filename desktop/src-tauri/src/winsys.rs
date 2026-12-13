// Windows integration for deck buttons: master volume / mute of the default
// speakers and microphone, per-app volume and mute (audio sessions), media
// keys, key combinations sent to other apps.
// Core Audio is COM: every call runs on a blocking thread with COM initialised.

use crate::hotkeys::parse_accel;
use serde_json::{json, Value};
use tauri_plugin_global_shortcut::{Code, Modifiers};
use windows::core::{Interface, PWSTR};
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{
    eCapture, eConsole, eRender, EDataFlow, IAudioSessionControl2, IAudioSessionManager2, IMMDevice,
    IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator,
};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Input::KeyboardAndMouse::*;

fn com() {
    // Already initialised on this thread (any mode) is fine too.
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
}

fn device(flow: EDataFlow) -> windows::core::Result<IMMDevice> {
    com();
    unsafe {
        let en: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        en.GetDefaultAudioEndpoint(flow, eConsole)
    }
}

fn endpoint(flow: EDataFlow) -> windows::core::Result<IAudioEndpointVolume> {
    unsafe { device(flow)?.Activate(CLSCTX_ALL, None) }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Dev {
    Speaker,
    Mic,
}

fn flow(d: Dev) -> EDataFlow {
    match d {
        Dev::Speaker => eRender,
        Dev::Mic => eCapture,
    }
}

/// (volume 0..100, muted) of the default speaker or microphone.
pub fn get(d: Dev) -> Option<(u32, bool)> {
    let ep = endpoint(flow(d)).ok()?;
    unsafe {
        let v = ep.GetMasterVolumeLevelScalar().ok()?;
        let m = ep.GetMute().ok()?.as_bool();
        Some(((v * 100.0).round() as u32, m))
    }
}

/// on: Some(true/false) sets, None toggles. Returns the new mute state.
pub fn set_mute(d: Dev, on: Option<bool>) -> Result<bool, String> {
    let ep = endpoint(flow(d)).map_err(|e| no_device(d, e))?;
    unsafe {
        let cur = ep.GetMute().map_err(|e| e.message())?.as_bool();
        let want = on.unwrap_or(!cur);
        ep.SetMute(want, std::ptr::null()).map_err(|e| e.message())?;
        Ok(want)
    }
}

/// op: "set" (value = 0..100) | "up" | "down" (value = step). Returns the new volume.
pub fn change_volume(d: Dev, op: &str, value: f64) -> Result<u32, String> {
    let ep = endpoint(flow(d)).map_err(|e| no_device(d, e))?;
    unsafe {
        let cur = ep.GetMasterVolumeLevelScalar().map_err(|e| e.message())? as f64 * 100.0;
        let next = match op {
            "up" => cur + value,
            "down" => cur - value,
            _ => value,
        }
        .clamp(0.0, 100.0);
        ep.SetMasterVolumeLevelScalar((next / 100.0) as f32, std::ptr::null()).map_err(|e| e.message())?;
        Ok(next.round() as u32)
    }
}

fn no_device(d: Dev, e: windows::core::Error) -> String {
    let what = if d == Dev::Mic { "mic" } else { "speaker" };
    format!("Tidak ada {what} default ({})", e.message())
}

fn process_name(pid: u32) -> Option<String> {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 520];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len);
        let _ = CloseHandle(h);
        ok.ok()?;
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        let file = path.rsplit('\\').next().unwrap_or(&path).to_string();
        Some(file.strip_suffix(".exe").or_else(|| file.strip_suffix(".EXE")).unwrap_or(&file).to_string())
    }
}

/// Audio sessions of the default speaker: (process name, volume control).
fn sessions() -> windows::core::Result<Vec<(String, ISimpleAudioVolume)>> {
    unsafe {
        let mgr: IAudioSessionManager2 = device(eRender)?.Activate(CLSCTX_ALL, None)?;
        let en = mgr.GetSessionEnumerator()?;
        let mut out = vec![];
        for i in 0..en.GetCount()? {
            let Ok(ctl) = en.GetSession(i) else { continue };
            let Ok(ctl2) = ctl.cast::<IAudioSessionControl2>() else { continue };
            let pid = ctl2.GetProcessId().unwrap_or(0);
            if pid == 0 {
                continue; // system sounds
            }
            let Some(name) = process_name(pid) else { continue };
            if let Ok(vol) = ctl.cast::<ISimpleAudioVolume>() {
                out.push((name, vol));
            }
        }
        Ok(out)
    }
}

/// Names of apps currently holding an audio session (for the deck editor).
pub fn audio_apps() -> Vec<String> {
    let mut names: Vec<String> = sessions().unwrap_or_default().into_iter().map(|s| s.0).collect();
    names.sort_by_key(|n| n.to_lowercase());
    names.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
    names
}

fn app_sessions(app: &str) -> Result<Vec<ISimpleAudioVolume>, String> {
    let app = app.trim().trim_end_matches(".exe").to_lowercase();
    if app.is_empty() {
        return Err("Nama aplikasi belum diisi".into());
    }
    let list: Vec<ISimpleAudioVolume> = sessions()
        .map_err(|e| e.message())?
        .into_iter()
        .filter(|(n, _)| n.to_lowercase() == app)
        .map(|s| s.1)
        .collect();
    if list.is_empty() {
        return Err(format!("Aplikasi \"{app}\" sedang tidak memutar audio"));
    }
    Ok(list)
}

pub fn app_mute(app: &str, on: Option<bool>) -> Result<bool, String> {
    let list = app_sessions(app)?;
    unsafe {
        let cur = list[0].GetMute().map(|b| b.as_bool()).unwrap_or(false);
        let want = on.unwrap_or(!cur);
        for v in &list {
            let _ = v.SetMute(want, std::ptr::null());
        }
        Ok(want)
    }
}

pub fn app_volume(app: &str, op: &str, value: f64) -> Result<u32, String> {
    let list = app_sessions(app)?;
    unsafe {
        let cur = list[0].GetMasterVolume().unwrap_or(1.0) as f64 * 100.0;
        let next = match op {
            "up" => cur + value,
            "down" => cur - value,
            _ => value,
        }
        .clamp(0.0, 100.0);
        for v in &list {
            let _ = v.SetMasterVolume((next / 100.0) as f32, std::ptr::null());
        }
        Ok(next.round() as u32)
    }
}

/// Snapshot for deck lamps (speaker + mic of the default devices).
pub fn snapshot() -> Value {
    let sp = get(Dev::Speaker);
    let mic = get(Dev::Mic);
    json!({
        "volume": sp.map(|x| x.0), "muted": sp.map(|x| x.1).unwrap_or(false),
        "micVolume": mic.map(|x| x.0), "micMuted": mic.map(|x| x.1).unwrap_or(false),
    })
}

/// Blocks until the process exits (or the timeout passes).
pub fn wait_process_exit(pid: u32, timeout_ms: u32) {
    use windows::Win32::System::Threading::{WaitForSingleObject, PROCESS_SYNCHRONIZE};
    unsafe {
        if let Ok(h) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
            WaitForSingleObject(h, timeout_ms);
            let _ = CloseHandle(h);
        }
    }
}

// ---- programs -------------------------------------------------------------------

/// Shortcuts in the Start Menu (all users + current user): (name, path), sorted by name.
pub fn start_menu_apps() -> Vec<(String, String)> {
    fn walk(dir: &std::path::Path, out: &mut Vec<(String, String)>, depth: u32) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                if depth < 4 {
                    walk(&p, out, depth + 1);
                }
                continue;
            }
            let ext = p.extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
            if ext != "lnk" && ext != "url" {
                continue;
            }
            let name = p.file_stem().and_then(|x| x.to_str()).unwrap_or("").to_string();
            let low = name.to_lowercase();
            if name.is_empty() || low.contains("uninstall") || low.starts_with("uninst") {
                continue;
            }
            out.push((name, p.to_string_lossy().into_owned()));
        }
    }
    let mut out = vec![];
    for var in ["ProgramData", "APPDATA"] {
        if let Some(base) = std::env::var_os(var) {
            let dir = std::path::PathBuf::from(base).join(r"Microsoft\Windows\Start Menu\Programs");
            walk(&dir, &mut out, 0);
        }
    }
    out.sort_by_key(|x| x.0.to_lowercase());
    out.dedup_by(|a, b| a.0.eq_ignore_ascii_case(&b.0));
    out
}

// ---- keyboard ------------------------------------------------------------------

fn key_input(vk: u16, up: bool) -> INPUT {
    let extended = matches!(
        vk,
        0x21..=0x28 | 0x2D | 0x2E | 0x6F | 0x5B | 0x5C | 0xA3 | 0xA5 | 0xAD..=0xB7
    );
    let mut flags = KEYBD_EVENT_FLAGS(0);
    if up {
        flags |= KEYEVENTF_KEYUP;
    }
    if extended {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
    }
}

fn send(vks: &[u16]) -> Result<(), String> {
    let mut inputs: Vec<INPUT> = vks.iter().map(|vk| key_input(*vk, false)).collect();
    inputs.extend(vks.iter().rev().map(|vk| key_input(*vk, true)));
    let n = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    if n as usize == inputs.len() {
        Ok(())
    } else {
        Err("Windows menolak input keyboard (aplikasi tujuan berjalan sebagai Administrator?)".into())
    }
}

/// playPause | next | prev | stop
pub fn media_key(key: &str) -> Result<(), String> {
    let vk = match key {
        "next" => VK_MEDIA_NEXT_TRACK,
        "prev" => VK_MEDIA_PREV_TRACK,
        "stop" => VK_MEDIA_STOP,
        _ => VK_MEDIA_PLAY_PAUSE,
    };
    send(&[vk.0])
}

fn vk_of(code: Code) -> Option<u16> {
    use Code::*;
    let letters = [KeyA, KeyB, KeyC, KeyD, KeyE, KeyF, KeyG, KeyH, KeyI, KeyJ, KeyK, KeyL, KeyM, KeyN, KeyO, KeyP, KeyQ, KeyR, KeyS, KeyT, KeyU, KeyV, KeyW, KeyX, KeyY, KeyZ];
    if let Some(i) = letters.iter().position(|c| *c == code) {
        return Some(0x41 + i as u16);
    }
    let digits = [Digit0, Digit1, Digit2, Digit3, Digit4, Digit5, Digit6, Digit7, Digit8, Digit9];
    if let Some(i) = digits.iter().position(|c| *c == code) {
        return Some(0x30 + i as u16);
    }
    let nums = [Numpad0, Numpad1, Numpad2, Numpad3, Numpad4, Numpad5, Numpad6, Numpad7, Numpad8, Numpad9];
    if let Some(i) = nums.iter().position(|c| *c == code) {
        return Some(0x60 + i as u16);
    }
    let fkeys = [F1, F2, F3, F4, F5, F6, F7, F8, F9, F10, F11, F12, F13, F14, F15, F16, F17, F18, F19, F20, F21, F22, F23, F24];
    if let Some(i) = fkeys.iter().position(|c| *c == code) {
        return Some(0x70 + i as u16);
    }
    Some(match code {
        Space => 0x20,
        Enter | NumpadEnter => 0x0D,
        Tab => 0x09,
        Backspace => 0x08,
        Delete => 0x2E,
        Insert => 0x2D,
        Home => 0x24,
        End => 0x23,
        PageUp => 0x21,
        PageDown => 0x22,
        ArrowUp => 0x26,
        ArrowDown => 0x28,
        ArrowLeft => 0x25,
        ArrowRight => 0x27,
        Escape => 0x1B,
        NumpadAdd => 0x6B,
        NumpadSubtract => 0x6D,
        NumpadMultiply => 0x6A,
        NumpadDivide => 0x6F,
        NumpadDecimal => 0x6E,
        PrintScreen => 0x2C,
        Pause => 0x13,
        ScrollLock => 0x91,
        Minus => 0xBD,
        Equal => 0xBB,
        BracketLeft => 0xDB,
        BracketRight => 0xDD,
        Semicolon => 0xBA,
        Quote => 0xDE,
        Comma => 0xBC,
        Period => 0xBE,
        Slash => 0xBF,
        Backslash => 0xDC,
        Backquote => 0xC0,
        _ => return None,
    })
}

/// Presses a combination like "Ctrl+Shift+M" (same notation as the hotkeys).
pub fn send_keys(accel: &str) -> Result<(), String> {
    let sc = parse_accel(accel).ok_or_else(|| format!("Kombinasi tombol tidak dikenal: {accel}"))?;
    let mut vks = vec![];
    if sc.mods.contains(Modifiers::CONTROL) {
        vks.push(0x11);
    }
    if sc.mods.contains(Modifiers::ALT) {
        vks.push(0x12);
    }
    if sc.mods.contains(Modifiers::SHIFT) {
        vks.push(0x10);
    }
    if sc.mods.contains(Modifiers::SUPER) {
        vks.push(0x5B);
    }
    vks.push(vk_of(sc.key).ok_or_else(|| format!("Tombol tidak didukung: {accel}"))?);
    send(&vks)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_codes() {
        assert_eq!(vk_of(Code::KeyM), Some(0x4D));
        assert_eq!(vk_of(Code::F13), Some(0x7C));
        assert_eq!(vk_of(Code::Numpad5), Some(0x65));
        assert_eq!(vk_of(Code::Digit0), Some(0x30));
    }

    #[test]
    fn reads_default_devices() {
        // Read-only: works on any PC with audio; skipped silently on CI without devices.
        if let Some((v, _)) = get(Dev::Speaker) {
            assert!(v <= 100);
        }
        let _ = audio_apps();
        let apps = start_menu_apps();
        assert!(apps.iter().all(|(n, p)| !n.is_empty() && (p.ends_with(".lnk") || p.ends_with(".url"))));
    }
}
