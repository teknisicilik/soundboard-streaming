// WASAPI shared-mode streams for the native audio engine (see audio.rs).
// Every stream is 48 kHz stereo f32; Windows converts to the device's own mix
// format (AUTOCONVERTPCM), so the mixer never has to care about device rates.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use windows::core::PCWSTR;
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::Media::Audio::{
    eCapture, eConsole, eRender, EDataFlow, IAudioCaptureClient, IAudioClient, IAudioRenderClient, IMMDevice,
    IMMDeviceEnumerator, MMDeviceEnumerator, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
    AUDCLNT_STREAMFLAGS_EVENTCALLBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, DEVICE_STATE_ACTIVE, WAVEFORMATEX,
    WAVEFORMATEXTENSIBLE, WAVEFORMATEXTENSIBLE_0,
};
use windows::Win32::System::Com::StructuredStorage::PropVariantToStringAlloc;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};

pub const RATE: u32 = 48000;
const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;
const KSDATAFORMAT_SUBTYPE_IEEE_FLOAT: windows::core::GUID = windows::core::GUID::from_u128(0x00000003_0000_0010_8000_00aa00389b71);
/// 20 ms device buffer: low latency, still safe for a debug build.
const BUFFER_100NS: i64 = 200_000;

pub fn com() {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
}

fn enumerator() -> windows::core::Result<IMMDeviceEnumerator> {
    com();
    unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }
}

fn flow(render: bool) -> EDataFlow {
    if render {
        eRender
    } else {
        eCapture
    }
}

fn device_id(d: &IMMDevice) -> String {
    unsafe {
        match d.GetId() {
            Ok(p) => {
                let s = p.to_string().unwrap_or_default();
                CoTaskMemFree(Some(p.0 as *const _));
                s
            }
            Err(_) => String::new(),
        }
    }
}

fn device_name(d: &IMMDevice) -> String {
    unsafe {
        let Ok(store) = d.OpenPropertyStore(STGM_READ) else { return String::new() };
        let Ok(v) = store.GetValue(&PKEY_Device_FriendlyName) else { return String::new() };
        match PropVariantToStringAlloc(&v) {
            Ok(p) => {
                let s = p.to_string().unwrap_or_default();
                CoTaskMemFree(Some(p.0 as *const _));
                s
            }
            Err(_) => String::new(),
        }
    }
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct DeviceInfo {
    pub id: String,
    pub name: String,
}

/// Active output (render) or input (capture) devices.
pub fn list(render: bool) -> Vec<DeviceInfo> {
    let Ok(en) = enumerator() else { return vec![] };
    let mut out = vec![];
    unsafe {
        let Ok(col) = en.EnumAudioEndpoints(flow(render), DEVICE_STATE_ACTIVE) else { return out };
        let n = col.GetCount().unwrap_or(0);
        for i in 0..n {
            if let Ok(d) = col.Item(i) {
                out.push(DeviceInfo { id: device_id(&d), name: device_name(&d) });
            }
        }
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

pub fn default_device(render: bool) -> Option<DeviceInfo> {
    let en = enumerator().ok()?;
    let d = unsafe { en.GetDefaultAudioEndpoint(flow(render), eConsole).ok()? };
    Some(DeviceInfo { id: device_id(&d), name: device_name(&d) })
}

/// What a stream ended up opening.
pub struct Opened {
    pub name: String,
    /// The wanted device was missing and the default is used instead.
    pub fallback: bool,
}

fn resolve(render: bool, want: &str) -> Result<(IMMDevice, Opened, bool), String> {
    let en = enumerator().map_err(|e| e.message())?;
    unsafe {
        if !want.is_empty() && want != "default" {
            let w: Vec<u16> = want.encode_utf16().chain(Some(0)).collect();
            if let Ok(d) = en.GetDevice(PCWSTR(w.as_ptr())) {
                if d.GetState().map(|s| s == DEVICE_STATE_ACTIVE).unwrap_or(false) {
                    let name = device_name(&d);
                    return Ok((d, Opened { name, fallback: false }, false));
                }
            }
        }
        let d = en
            .GetDefaultAudioEndpoint(flow(render), eConsole)
            .map_err(|_| if render { "Tidak ada device output audio" } else { "Tidak ada mikrofon" }.to_string())?;
        let name = device_name(&d);
        let fallback = !want.is_empty() && want != "default";
        Ok((d, Opened { name, fallback }, true))
    }
}

fn format() -> WAVEFORMATEXTENSIBLE {
    WAVEFORMATEXTENSIBLE {
        Format: WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_EXTENSIBLE,
            nChannels: 2,
            nSamplesPerSec: RATE,
            nAvgBytesPerSec: RATE * 8,
            nBlockAlign: 8,
            wBitsPerSample: 32,
            cbSize: 22,
        },
        Samples: WAVEFORMATEXTENSIBLE_0 { wValidBitsPerSample: 32 },
        dwChannelMask: 0x3, // front left | front right
        SubFormat: KSDATAFORMAT_SUBTYPE_IEEE_FLOAT,
    }
}

struct Event(HANDLE);
impl Drop for Event {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

fn client(dev: &IMMDevice) -> Result<(IAudioClient, Event), String> {
    unsafe {
        let client: IAudioClient = dev.Activate(CLSCTX_ALL, None).map_err(|e| e.message())?;
        let wf = format();
        client
            .Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                BUFFER_100NS,
                0,
                &wf as *const WAVEFORMATEXTENSIBLE as *const WAVEFORMATEX,
                None,
            )
            .map_err(|e| e.message())?;
        let ev = Event(CreateEventW(None, false, false, PCWSTR::null()).map_err(|e| e.message())?);
        client.SetEventHandle(ev.0).map_err(|e| e.message())?;
        Ok((client, ev))
    }
}

/// Plays until `stop` is set (Ok), the default device changes while following
/// it (Ok, so the caller reopens), or the device fails (Err). `fill` gets an
/// interleaved stereo buffer to write.
pub fn run_render(
    want: &str,
    stop: &AtomicBool,
    on_open: &mut dyn FnMut(&Opened),
    fill: &mut dyn FnMut(&mut [f32]),
) -> Result<(), String> {
    com();
    let (dev, opened, following) = resolve(true, want)?;
    let my_id = device_id(&dev);
    let (client, ev) = client(&dev)?;
    unsafe {
        let total = client.GetBufferSize().map_err(|e| e.message())?;
        let rc: IAudioRenderClient = client.GetService().map_err(|e| e.message())?;
        // Start with a buffer of silence so the first period never underruns.
        let p = rc.GetBuffer(total).map_err(|e| e.message())?;
        std::ptr::write_bytes(p, 0, total as usize * 8);
        rc.ReleaseBuffer(total, 0).map_err(|e| e.message())?;
        client.Start().map_err(|e| e.message())?;
        on_open(&opened);
        let mut checked = Instant::now();
        let result = loop {
            WaitForSingleObject(ev.0, 100);
            if stop.load(Ordering::Relaxed) {
                break Ok(());
            }
            if following && checked.elapsed() > Duration::from_millis(1000) {
                checked = Instant::now();
                if default_device(true).map(|d| d.id != my_id).unwrap_or(false) {
                    break Ok(()); // Windows default changed: reopen on the new one
                }
            }
            let padding = match client.GetCurrentPadding() {
                Ok(p) => p,
                Err(e) => break Err(e.message()),
            };
            let n = total.saturating_sub(padding);
            if n == 0 {
                continue;
            }
            let p = match rc.GetBuffer(n) {
                Ok(p) => p,
                Err(e) => break Err(e.message()),
            };
            let buf = std::slice::from_raw_parts_mut(p as *mut f32, n as usize * 2);
            fill(buf);
            if let Err(e) = rc.ReleaseBuffer(n, 0) {
                break Err(e.message());
            }
        };
        let _ = client.Stop();
        result
    }
}

/// Records from an input device until `stop` is set; `push` gets interleaved
/// stereo samples at RATE.
pub fn run_capture(
    want: &str,
    stop: &AtomicBool,
    on_open: &mut dyn FnMut(&Opened),
    push: &mut dyn FnMut(&[f32]),
) -> Result<(), String> {
    com();
    let (dev, opened, _) = resolve(false, want)?;
    let (client, ev) = client(&dev)?;
    unsafe {
        let cc: IAudioCaptureClient = client.GetService().map_err(|e| e.message())?;
        client.Start().map_err(|e| e.message())?;
        on_open(&opened);
        let result = loop {
            WaitForSingleObject(ev.0, 100);
            if stop.load(Ordering::Relaxed) {
                break Ok(());
            }
            let mut failed = None;
            loop {
                match cc.GetNextPacketSize() {
                    Ok(0) => break,
                    Ok(_) => {}
                    Err(e) => {
                        failed = Some(e.message());
                        break;
                    }
                }
                let mut data: *mut u8 = std::ptr::null_mut();
                let mut frames = 0u32;
                let mut flags = 0u32;
                if let Err(e) = cc.GetBuffer(&mut data, &mut frames, &mut flags, None, None) {
                    failed = Some(e.message());
                    break;
                }
                let n = frames as usize * 2;
                if flags & 0x2 != 0 || data.is_null() {
                    // AUDCLNT_BUFFERFLAGS_SILENT
                    push(&vec![0.0; n]);
                } else {
                    push(std::slice::from_raw_parts(data as *const f32, n));
                }
                let _ = cc.ReleaseBuffer(frames);
            }
            if let Some(e) = failed {
                break Err(e);
            }
        };
        let _ = client.Stop();
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_devices() {
        // Smoke test: enumeration must not crash (CI machines may have none).
        let outs = list(true);
        for d in &outs {
            assert!(!d.id.is_empty());
        }
        let _ = default_device(true);
        let _ = list(false);
    }
}
