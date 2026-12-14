// Native audio engine. Replaces the Web Audio engine that used to run inside the
// webview: that audio came out of msedgewebview2.exe, which OBS "Application
// Audio Capture" on Soundboard Streaming could not see. Now this process plays
// the sound itself.
//
// Every sound is decoded once (symphonia, or the webview as a fallback for
// codecs symphonia lacks, e.g. Opus) to 48 kHz stereo f32 and kept in RAM. It is
// played on up to two outputs at the same time: "Monitor" (what you hear) and
// "Stream" (a device OBS/Discord listens to). Each output is a WASAPI stream on
// its own thread with its own mixer, so one slow device never stalls the other.

use crate::store::{Settings, Sound};
use crate::wasapi::{self, RATE};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

const STOP_FADE: f64 = 0.025;
const MAX_VOICES_PER_SOUND: usize = 8;
const TARGET_RMS: f64 = 0.125_892_54; // -18 dBFS

/// Decoded sound: interleaved stereo at RATE.
pub struct Pcm {
    pub data: Vec<f32>,
}

impl Pcm {
    pub fn frames(&self) -> usize {
        self.data.len() / 2
    }
    pub fn duration(&self) -> f64 {
        self.frames() as f64 / RATE as f64
    }
}

// ---------------------------------------------------------------------------
// decoding

pub fn decode_file(path: &Path) -> Result<Pcm, String> {
    use symphonia::core::codecs::audio::AudioDecoderOptions;
    use symphonia::core::errors::Error;
    use symphonia::core::formats::probe::Hint;
    use symphonia::core::formats::{FormatOptions, TrackType};
    use symphonia::core::io::MediaSourceStream;
    use symphonia::core::meta::MetadataOptions;

    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let mut format = symphonia::default::get_probe()
        .probe(&hint, mss, FormatOptions::default(), MetadataOptions::default())
        .map_err(|e| format!("format tidak didukung ({e})"))?;
    let (track_id, mut decoder) = {
        let track = format.default_track(TrackType::Audio).ok_or("tidak ada audio di file")?;
        let params = track.codec_params.as_ref().and_then(|p| p.audio()).ok_or("bukan file audio")?;
        let dec = symphonia::default::get_codecs()
            .make_audio_decoder(params, &AudioDecoderOptions::default())
            .map_err(|e| format!("codec tidak didukung ({e})"))?;
        (track.id, dec)
    };

    let mut rate = 0u32;
    let mut stereo: Vec<f32> = vec![];
    let mut tmp: Vec<f32> = vec![];
    loop {
        let packet = match format.next_packet() {
            Ok(Some(p)) => p,
            Ok(None) => break,
            Err(Error::DecodeError(_)) => continue,
            Err(e) => {
                if stereo.is_empty() {
                    return Err(e.to_string());
                }
                break;
            }
        };
        if packet.track_id != track_id {
            continue;
        }
        match decoder.decode(&packet) {
            Ok(buf) => {
                let spec = buf.spec();
                rate = spec.rate();
                let ch = spec.channels().count().max(1);
                buf.copy_to_vec_interleaved(&mut tmp);
                push_stereo(&mut stereo, &tmp, ch);
            }
            Err(Error::DecodeError(_)) => continue,
            Err(e) => {
                if stereo.is_empty() {
                    return Err(e.to_string());
                }
                break;
            }
        }
    }
    if stereo.is_empty() || rate == 0 {
        return Err("file audio kosong".into());
    }
    Ok(Pcm { data: resample(&stereo, rate, RATE) })
}

/// Down/up-mixes interleaved audio with `ch` channels to stereo.
fn push_stereo(out: &mut Vec<f32>, src: &[f32], ch: usize) {
    match ch {
        1 => {
            for &s in src {
                out.push(s);
                out.push(s);
            }
        }
        2 => out.extend_from_slice(src),
        _ => {
            for f in src.chunks_exact(ch) {
                // L/R plus a share of centre and surrounds (ITU-ish), clipped later.
                let (mut l, mut r) = (f[0], f[1]);
                if ch >= 3 {
                    l += f[2] * 0.707;
                    r += f[2] * 0.707;
                }
                if ch >= 6 {
                    l += f[4] * 0.707;
                    r += f[5] * 0.707;
                }
                out.push(l);
                out.push(r);
            }
        }
    }
}

/// Windowed-sinc resampler for whole clips (stereo, interleaved).
pub fn resample(src: &[f32], from: u32, to: u32) -> Vec<f32> {
    if from == to || src.len() < 4 {
        return src.to_vec();
    }
    const HALF: isize = 16; // taps on each side
    let frames = (src.len() / 2) as isize;
    let ratio = to as f64 / from as f64;
    let cutoff = ratio.min(1.0) * 0.97; // below the lower Nyquist
    let out_frames = ((frames as f64) * ratio).round() as usize;
    let mut out = Vec::with_capacity(out_frames * 2);
    let step = 1.0 / ratio;
    for i in 0..out_frames {
        let x = i as f64 * step;
        let base = x.floor() as isize;
        let (mut l, mut r, mut wsum) = (0.0f64, 0.0f64, 0.0f64);
        for k in (base - HALF + 1)..=(base + HALF) {
            let d = x - k as f64;
            let t = d * cutoff;
            let sinc = if t.abs() < 1e-9 { 1.0 } else { (std::f64::consts::PI * t).sin() / (std::f64::consts::PI * t) };
            // Blackman window over the kernel span.
            let wpos = (d + HALF as f64) / (2.0 * HALF as f64);
            let win = if (0.0..=1.0).contains(&wpos) {
                0.42 - 0.5 * (2.0 * std::f64::consts::PI * wpos).cos() + 0.08 * (4.0 * std::f64::consts::PI * wpos).cos()
            } else {
                0.0
            };
            let w = sinc * win;
            wsum += w;
            if k >= 0 && k < frames {
                l += src[(k * 2) as usize] as f64 * w;
                r += src[(k * 2 + 1) as usize] as f64 * w;
            }
        }
        let norm = if wsum.abs() > 1e-9 { 1.0 / wsum } else { 0.0 };
        out.push((l * norm) as f32);
        out.push((r * norm) as f32);
    }
    out
}

/// Gain that brings the clip to about -18 dBFS RMS (gated over 50 ms blocks,
/// ignoring near-silence), capped so the peak stays below 0 dBFS.
pub fn analyze_loudness(p: &Pcm) -> f64 {
    let block = (RATE as usize / 20).max(1);
    let gate = 10f64.powf(-50.0 / 20.0);
    let frames = p.frames();
    let mut peak = 0f64;
    let (mut gated_sum, mut gated_blocks) = (0f64, 0usize);
    let mut start = 0;
    while start < frames {
        let end = (start + block).min(frames);
        let (mut sum, mut count) = (0f64, 0usize);
        let mut i = start;
        while i < end {
            let l = p.data[i * 2] as f64;
            let r = p.data[i * 2 + 1] as f64;
            peak = peak.max(l.abs()).max(r.abs());
            let v = (l + r) / 2.0;
            sum += v * v;
            count += 1;
            i += 2;
        }
        let rms = (sum / count.max(1) as f64).sqrt();
        if rms > gate {
            gated_sum += rms * rms;
            gated_blocks += 1;
        }
        start = end;
    }
    if gated_blocks == 0 || peak == 0.0 {
        return 1.0;
    }
    let rms = (gated_sum / gated_blocks as f64).sqrt();
    let gain = (TARGET_RMS / rms).min(0.98 / peak);
    gain.clamp(0.1, 4.0)
}

// ---------------------------------------------------------------------------
// mixer (one per output, used by its WASAPI thread)

struct MixVoice {
    vid: u64,
    buf: Arc<Pcm>,
    start: usize,
    len: usize,
    looped: bool,
    level: f32,
    fade_in: usize,
    fade_out: usize,
    pos: usize,
    /// (frames left, total) of a stop fade.
    stopping: Option<(usize, usize)>,
    done: bool,
}

impl MixVoice {
    fn render(&mut self, out: &mut [f32]) {
        for f in out.chunks_exact_mut(2) {
            if !self.looped && self.pos >= self.len {
                self.done = true;
                return;
            }
            let idx = self.start + if self.looped { self.pos % self.len } else { self.pos };
            let mut env = self.level;
            if self.pos < self.fade_in {
                env *= self.pos as f32 / self.fade_in as f32;
            }
            if !self.looped && self.fade_out > 0 {
                let left = self.len - self.pos;
                if left < self.fade_out {
                    env *= left as f32 / self.fade_out as f32;
                }
            }
            if let Some((left, total)) = self.stopping.as_mut() {
                if *left == 0 {
                    self.done = true;
                    return;
                }
                env *= *left as f32 / *total as f32;
                *left -= 1;
            }
            f[0] += self.buf.data[idx * 2] * env;
            f[1] += self.buf.data[idx * 2 + 1] * env;
            self.pos += 1;
        }
    }
}

/// Mic samples from the capture thread, read by the Stream output.
pub struct MicRing {
    q: Mutex<VecDeque<f32>>,
    primed: AtomicBool,
}

impl MicRing {
    fn new() -> Arc<MicRing> {
        Arc::new(MicRing { q: Mutex::new(VecDeque::new()), primed: AtomicBool::new(false) })
    }
    fn push(&self, s: &[f32]) {
        let mut q = self.q.lock().unwrap();
        q.extend(s.iter().copied());
        // Never let the mic lag: keep at most ~80 ms queued.
        let max = (RATE as usize * 2) * 80 / 1000;
        if q.len() > max {
            let drop = q.len() - (RATE as usize * 2) * 30 / 1000;
            q.drain(..drop);
        }
    }
    fn mix_into(&self, out: &mut [f32], vol: f32) {
        let mut q = self.q.lock().unwrap();
        // Jitter buffer: start reading once 20 ms are queued.
        if !self.primed.load(Ordering::Relaxed) {
            if q.len() < (RATE as usize * 2) * 20 / 1000 {
                return;
            }
            self.primed.store(true, Ordering::Relaxed);
        }
        let n = out.len().min(q.len());
        for (o, s) in out.iter_mut().zip(q.drain(..n)) {
            *o += s * vol;
        }
        if n < out.len() {
            self.primed.store(false, Ordering::Relaxed); // underrun: re-buffer
        }
    }
}

#[derive(Default)]
struct Mix {
    voices: Vec<MixVoice>,
    vol: f32,
    vol_target: f32,
    mic: Option<(Arc<MicRing>, f32)>,
}

impl Mix {
    fn render(&mut self, out: &mut [f32]) {
        out.fill(0.0);
        for v in self.voices.iter_mut() {
            v.render(out);
        }
        self.voices.retain(|v| !v.done);
        // Smooth volume changes (~15 ms) so slider moves never click.
        let k = 1.0 / (0.015 * RATE as f32);
        for f in out.chunks_exact_mut(2) {
            self.vol += (self.vol_target - self.vol) * k;
            f[0] *= self.vol;
            f[1] *= self.vol;
        }
        // The mic bypasses the soundboard volume.
        if let Some((ring, vol)) = &self.mic {
            ring.mix_into(out, *vol);
        }
        for s in out.iter_mut() {
            *s = s.clamp(-1.0, 1.0);
        }
    }
}

// ---------------------------------------------------------------------------
// outputs and mic capture

struct Running {
    device: String,
    stop: Arc<AtomicBool>,
}

struct Output {
    mix: Arc<Mutex<Mix>>,
    run: Mutex<Option<Running>>,
    error: Arc<Mutex<String>>,
}

impl Output {
    fn new() -> Output {
        Output { mix: Arc::new(Mutex::new(Mix::default())), run: Mutex::new(None), error: Arc::new(Mutex::new(String::new())) }
    }

    fn active(&self) -> bool {
        self.run.lock().unwrap().is_some()
    }

    /// None closes the output; Some(device) (re)opens it when the device changed.
    fn set_device(&self, dev: Option<String>, notify: Arc<dyn Fn() + Send + Sync>) {
        let mut run = self.run.lock().unwrap();
        if run.as_ref().map(|r| &r.device) == dev.as_ref() {
            return;
        }
        if let Some(r) = run.take() {
            r.stop.store(true, Ordering::Relaxed);
        }
        self.mix.lock().unwrap().voices.clear();
        *self.error.lock().unwrap() = String::new();
        let Some(device) = dev else { return };
        let stop = Arc::new(AtomicBool::new(false));
        *run = Some(Running { device: device.clone(), stop: stop.clone() });
        let mix = self.mix.clone();
        let error = self.error.clone();
        std::thread::Builder::new()
            .name("audio-out".into())
            .spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    let set_err = |msg: String| {
                        let changed = {
                            let mut e = error.lock().unwrap();
                            let c = *e != msg;
                            *e = msg;
                            c
                        };
                        if changed {
                            notify();
                        }
                    };
                    let res = wasapi::run_render(
                        &device,
                        &stop,
                        &mut |o| set_err(if o.fallback { format!("Device tidak tersedia, memakai default ({})", o.name) } else { String::new() }),
                        &mut |buf| mix.lock().unwrap().render(buf),
                    );
                    if let Err(e) = res {
                        set_err(format!("Gagal membuka device: {e}"));
                        std::thread::sleep(Duration::from_millis(1500));
                    }
                }
            })
            .ok();
    }
}

struct Mic {
    run: Mutex<Option<Running>>,
    ring: Mutex<Option<Arc<MicRing>>>,
    error: Arc<Mutex<String>>,
}

impl Mic {
    /// Starts (or keeps) capture from `device`; returns the ring to mix from.
    fn start(&self, device: &str, notify: Arc<dyn Fn() + Send + Sync>) -> Arc<MicRing> {
        let mut run = self.run.lock().unwrap();
        if let (Some(r), Some(ring)) = (run.as_ref(), self.ring.lock().unwrap().as_ref()) {
            if r.device == device {
                return ring.clone();
            }
        }
        if let Some(r) = run.take() {
            r.stop.store(true, Ordering::Relaxed);
        }
        let ring = MicRing::new();
        *self.ring.lock().unwrap() = Some(ring.clone());
        let stop = Arc::new(AtomicBool::new(false));
        *run = Some(Running { device: device.to_string(), stop: stop.clone() });
        let device = device.to_string();
        let error = self.error.clone();
        let r2 = ring.clone();
        std::thread::Builder::new()
            .name("audio-mic".into())
            .spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    let set_err = |msg: String| {
                        let changed = {
                            let mut e = error.lock().unwrap();
                            let c = *e != msg;
                            *e = msg;
                            c
                        };
                        if changed {
                            notify();
                        }
                    };
                    let res = wasapi::run_capture(
                        &device,
                        &stop,
                        &mut |o| set_err(if o.fallback { format!("Mic tidak tersedia, memakai default ({})", o.name) } else { String::new() }),
                        &mut |s| r2.push(s),
                    );
                    if let Err(e) = res {
                        set_err(format!("Mic gagal dibuka: {e}"));
                        std::thread::sleep(Duration::from_millis(1500));
                    }
                }
            })
            .ok();
        ring
    }

    fn stop(&self) {
        if let Some(r) = self.run.lock().unwrap().take() {
            r.stop.store(true, Ordering::Relaxed);
        }
        *self.ring.lock().unwrap() = None;
        *self.error.lock().unwrap() = String::new();
    }
}

// ---------------------------------------------------------------------------
// engine

pub enum Event {
    /// [{id, pos, dur, loop}] of what is playing.
    State(Value),
    /// A sound started (for the OBS scene of a pad).
    Started(String),
    /// Loudness gain / duration found for a sound (saved in the library).
    Analyzed(String, Option<f64>, f64),
    /// Symphonia can't decode this sound: ask the webview to decode it.
    NeedDecode(String),
    /// Output/mic errors changed.
    Status,
}

type Handler = Arc<dyn Fn(Event) + Send + Sync>;

struct Rec {
    vid: u64,
    started: Instant,
    dur: f64,
    looped: bool,
    fade_out: f64,
}

#[derive(Default)]
struct State {
    sounds: HashMap<String, Sound>,
    dir: PathBuf,
    bufs: HashMap<String, Arc<Pcm>>,
    loading: HashSet<String>,
    /// Sounds symphonia could not decode, waiting for the webview.
    web: HashSet<String>,
    /// Presses waiting for a webview decode.
    pending: Vec<String>,
    voices: HashMap<String, Vec<Rec>>,
    normalize: bool,
    master: f64,
    vol_monitor: f64,
    vol_stream: f64,
    duplicate: bool,
    mic_wanted: bool,
    last_state: String,
    last_emit: Option<Instant>,
}

pub struct Engine {
    st: Mutex<State>,
    loaded: Condvar,
    monitor: Output,
    stream: Output,
    mic: Mic,
    handler: Mutex<Option<Handler>>,
    next_vid: AtomicU64,
    preload: Mutex<Option<std::sync::mpsc::Sender<String>>>,
}

impl Engine {
    pub fn new() -> Arc<Engine> {
        let e = Arc::new(Engine {
            st: Mutex::new(State { master: 1.0, vol_monitor: 1.0, vol_stream: 1.0, ..Default::default() }),
            loaded: Condvar::new(),
            monitor: Output::new(),
            stream: Output::new(),
            mic: Mic { run: Mutex::new(None), ring: Mutex::new(None), error: Arc::new(Mutex::new(String::new())) },
            handler: Mutex::new(None),
            next_vid: AtomicU64::new(1),
            preload: Mutex::new(None),
        });
        // Pre-decode everything on one background thread so the first press is instant.
        let (tx, rx) = std::sync::mpsc::channel::<String>();
        *e.preload.lock().unwrap() = Some(tx);
        let weak = Arc::downgrade(&e);
        std::thread::Builder::new()
            .name("audio-load".into())
            .spawn(move || {
                while let Ok(id) = rx.recv() {
                    let Some(e) = weak.upgrade() else { break };
                    e.load(&id);
                }
            })
            .ok();
        // Ends of sounds and the periodic progress for remotes.
        let weak = Arc::downgrade(&e);
        std::thread::Builder::new()
            .name("audio-tick".into())
            .spawn(move || loop {
                std::thread::sleep(Duration::from_millis(40));
                let Some(e) = weak.upgrade() else { break };
                e.tick();
            })
            .ok();
        e
    }

    pub fn set_handler(&self, h: Handler) {
        *self.handler.lock().unwrap() = Some(h);
    }

    fn emit(&self, ev: Event) {
        let h = self.handler.lock().unwrap().clone();
        if let Some(h) = h {
            h(ev);
        }
    }

    fn notifier(self: &Arc<Self>) -> Arc<dyn Fn() + Send + Sync> {
        let weak = Arc::downgrade(self);
        Arc::new(move || {
            if let Some(e) = weak.upgrade() {
                e.emit(Event::Status);
            }
        })
    }

    // ---- configuration -------------------------------------------------------
    pub fn configure(self: &Arc<Self>, s: &Settings) {
        let dev = |id: &str| if id.is_empty() { "default".to_string() } else { id.to_string() };
        let mon = s.monitor.enabled.then(|| dev(&s.monitor.device_id));
        let stream_dev = dev(&s.stream.device_id);
        let same = mon.as_deref() == Some(stream_dev.as_str());
        let stream = (s.stream.enabled && !same).then_some(stream_dev);
        let notify = self.notifier();
        self.monitor.set_device(mon, notify.clone());
        self.stream.set_device(stream, notify.clone());
        {
            let mut st = self.st.lock().unwrap();
            st.duplicate = s.stream.enabled && same;
            st.normalize = s.normalize;
            st.vol_monitor = s.monitor.volume;
            st.vol_stream = s.stream.volume;
            st.master = s.master_volume;
            st.mic_wanted = s.mic.enabled;
        }
        self.apply_volumes();
        if s.mic.enabled && self.stream.active() {
            let ring = self.mic.start(&dev(&s.mic.device_id), notify);
            self.stream.mix.lock().unwrap().mic = Some((ring, s.mic.volume as f32));
        } else {
            self.mic.stop();
            self.stream.mix.lock().unwrap().mic = None;
        }
    }

    /// Master volume while the slider is being dragged (not saved yet).
    pub fn set_master(&self, v: f64) {
        self.st.lock().unwrap().master = v;
        self.apply_volumes();
    }

    fn apply_volumes(&self) {
        let (m, a, b) = {
            let st = self.st.lock().unwrap();
            (st.master, st.vol_monitor, st.vol_stream)
        };
        self.monitor.mix.lock().unwrap().vol_target = (m * a) as f32;
        self.stream.mix.lock().unwrap().vol_target = (m * b) as f32;
    }

    pub fn status(&self) -> Value {
        let st = self.st.lock().unwrap();
        let mic_err = if st.mic_wanted && !self.stream.active() {
            "Aktifkan output Stream (device berbeda dari Monitor) untuk mic passthrough".to_string()
        } else {
            self.mic.error.lock().unwrap().clone()
        };
        json!({
            "monitor": { "active": self.monitor.active(), "error": *self.monitor.error.lock().unwrap() },
            "stream": { "active": self.stream.active(), "error": *self.stream.error.lock().unwrap(), "duplicate": st.duplicate },
            "micError": mic_err,
        })
    }

    // ---- library ---------------------------------------------------------------
    pub fn set_library(&self, sounds: &[Sound], dir: &Path) {
        let mut todo = vec![];
        {
            let mut st = self.st.lock().unwrap();
            st.dir = dir.to_path_buf();
            let ids: HashSet<&str> = sounds.iter().map(|s| s.id.as_str()).collect();
            let gone: Vec<String> = st.sounds.keys().filter(|k| !ids.contains(k.as_str())).cloned().collect();
            for id in gone {
                st.sounds.remove(&id);
                st.bufs.remove(&id);
                st.web.remove(&id);
                if let Some(list) = st.voices.remove(&id) {
                    for r in list {
                        self.stop_voice(r.vid, STOP_FADE);
                    }
                }
            }
            for s in sounds {
                let changed_file = st.sounds.get(&s.id).map(|o| o.file != s.file).unwrap_or(false);
                if changed_file {
                    st.bufs.remove(&s.id);
                }
                st.sounds.insert(s.id.clone(), s.clone());
                if !st.bufs.contains_key(&s.id) && !st.web.contains(&s.id) {
                    todo.push(s.id.clone());
                }
            }
        }
        if let Some(tx) = self.preload.lock().unwrap().as_ref() {
            for id in todo {
                let _ = tx.send(id);
            }
        }
    }

    /// Decodes a sound if needed (blocking). None when it isn't decodable here.
    fn load(&self, id: &str) -> Option<Arc<Pcm>> {
        let (path, analyzed) = {
            let mut st = self.st.lock().unwrap();
            loop {
                if let Some(b) = st.bufs.get(id) {
                    return Some(b.clone());
                }
                if st.web.contains(id) {
                    return None;
                }
                if !st.loading.contains(id) {
                    break;
                }
                st = self.loaded.wait(st).unwrap();
            }
            let s = st.sounds.get(id)?;
            let analyzed = s.gain.is_some() && s.duration > 0.0;
            let path = st.dir.join(&s.file);
            st.loading.insert(id.to_string());
            (path, analyzed)
        };
        let res = decode_file(&path);
        let mut st = self.st.lock().unwrap();
        st.loading.remove(id);
        self.loaded.notify_all();
        match res {
            Ok(pcm) => {
                let pcm = Arc::new(pcm);
                st.bufs.insert(id.to_string(), pcm.clone());
                drop(st);
                if !analyzed {
                    self.emit(Event::Analyzed(id.to_string(), Some(analyze_loudness(&pcm)), pcm.duration()));
                }
                Some(pcm)
            }
            Err(e) => {
                if path.exists() {
                    eprintln!("decode {}: {e} — memakai decoder webview", path.display());
                    st.web.insert(id.to_string());
                    drop(st);
                    self.emit(Event::NeedDecode(id.to_string()));
                } else {
                    eprintln!("decode {}: file hilang", path.display());
                }
                None
            }
        }
    }

    /// PCM decoded by the webview (interleaved stereo at 48 kHz).
    pub fn put_pcm(self: &Arc<Self>, id: &str, data: Vec<f32>) {
        let pcm = Arc::new(Pcm { data });
        let (analyzed, pending) = {
            let mut st = self.st.lock().unwrap();
            let Some(s) = st.sounds.get(id) else { return };
            let analyzed = s.gain.is_some() && s.duration > 0.0;
            st.web.remove(id);
            st.bufs.insert(id.to_string(), pcm.clone());
            let pending: Vec<String> = st.pending.iter().filter(|p| *p == id).cloned().collect();
            st.pending.retain(|p| p != id);
            (analyzed, pending)
        };
        if !analyzed {
            self.emit(Event::Analyzed(id.to_string(), Some(analyze_loudness(&pcm)), pcm.duration()));
        }
        for id in pending {
            self.press(&id);
        }
    }

    // ---- playback --------------------------------------------------------------
    pub fn is_playing(&self, id: &str) -> bool {
        self.st.lock().unwrap().voices.get(id).map(|v| !v.is_empty()).unwrap_or(false)
    }

    pub fn press(self: &Arc<Self>, id: &str) {
        let Some(mode) = self.st.lock().unwrap().sounds.get(id).map(|s| s.mode.clone()) else { return };
        match mode.as_str() {
            "toggle" | "loop" => {
                if self.is_playing(id) {
                    return self.stop(id, false);
                }
                self.start(id, mode == "loop");
            }
            "restart" | "hold" => {
                self.stop(id, true);
                self.start(id, false);
            }
            _ => self.start(id, false), // overlap
        }
    }

    pub fn release(&self, id: &str) {
        let hold = self.st.lock().unwrap().sounds.get(id).map(|s| s.mode == "hold").unwrap_or(false);
        if hold {
            self.stop(id, false);
        }
    }

    fn start(self: &Arc<Self>, id: &str, looped: bool) {
        let ready = self.st.lock().unwrap().bufs.get(id).cloned();
        match ready {
            Some(buf) => self.start_with(id, buf, looped),
            None => {
                // Not decoded yet: decode off the caller's thread, then play.
                let me = self.clone();
                let id = id.to_string();
                std::thread::spawn(move || match me.load(&id) {
                    Some(buf) => me.start_with(&id, buf, looped),
                    None => {
                        let mut st = me.st.lock().unwrap();
                        if st.web.contains(&id) {
                            st.pending.push(id);
                        }
                    }
                });
            }
        }
    }

    fn start_with(&self, id: &str, buf: Arc<Pcm>, looped: bool) {
        let outs: Vec<&Output> = [&self.monitor, &self.stream].into_iter().filter(|o| o.active()).collect();
        if outs.is_empty() {
            return;
        }
        {
            let mut st = self.st.lock().unwrap();
            let Some(s) = st.sounds.get(id).cloned() else { return };
            let total = buf.duration();
            let start = s.trim_start.max(0.0).min((total - 0.01).max(0.0));
            let end = if s.trim_end > start { s.trim_end.min(total) } else { total };
            let dur = (end - start).max(0.01);
            let level = s.volume * if st.normalize { s.gain.unwrap_or(1.0) } else { 1.0 };
            let fade_in = s.fade_in.max(0.0).min(dur / 2.0);
            let fade_out = s.fade_out.max(0.0).min(dur / 2.0);
            let frames = |sec: f64| (sec * RATE as f64).round() as usize;
            let start_f = frames(start).min(buf.frames().saturating_sub(1));
            let len = frames(dur).clamp(1, buf.frames() - start_f);

            let list = st.voices.entry(id.to_string()).or_default();
            while list.len() >= MAX_VOICES_PER_SOUND {
                let old = list.remove(0);
                self.stop_voice(old.vid, STOP_FADE);
            }
            let vid = self.next_vid.fetch_add(1, Ordering::Relaxed);
            for o in &outs {
                o.mix.lock().unwrap().voices.push(MixVoice {
                    vid,
                    buf: buf.clone(),
                    start: start_f,
                    len,
                    looped,
                    level: level as f32,
                    fade_in: frames(fade_in),
                    fade_out: if looped { 0 } else { frames(fade_out) },
                    pos: 0,
                    stopping: None,
                    done: false,
                });
            }
            list.push(Rec { vid, started: Instant::now(), dur, looped, fade_out });
        }
        self.emit(Event::Started(id.to_string()));
        self.emit_state(true);
    }

    fn stop_voice(&self, vid: u64, fade: f64) {
        let n = ((fade * RATE as f64) as usize).max(1);
        for o in [&self.monitor, &self.stream] {
            let mut mix = o.mix.lock().unwrap();
            if let Some(v) = mix.voices.iter_mut().find(|v| v.vid == vid) {
                if v.stopping.is_none() {
                    v.stopping = Some((n, n));
                }
            }
        }
    }

    pub fn stop(&self, id: &str, quick: bool) {
        let list = self.st.lock().unwrap().voices.remove(id);
        let Some(list) = list else { return };
        for r in list {
            let fade = if quick { STOP_FADE } else { STOP_FADE.max(r.fade_out) };
            self.stop_voice(r.vid, fade);
        }
        self.emit_state(true);
    }

    pub fn stop_all(&self) {
        let all: Vec<Rec> = self.st.lock().unwrap().voices.drain().flat_map(|(_, v)| v).collect();
        for r in all {
            self.stop_voice(r.vid, STOP_FADE);
        }
        self.emit_state(true);
    }

    pub fn playing_list(&self) -> Value {
        let st = self.st.lock().unwrap();
        let mut items = vec![];
        for (id, list) in &st.voices {
            let Some(r) = list.last() else { continue };
            let mut pos = r.started.elapsed().as_secs_f64();
            if r.looped {
                pos %= r.dur;
            }
            let pos = pos.clamp(0.0, r.dur);
            let item = json!({ "id": id, "pos": (pos * 1000.0).round() / 1000.0, "dur": (r.dur * 1000.0).round() / 1000.0, "loop": r.looped });
            items.push((r.started, item));
        }
        // Oldest first, so "last" is the most recent sound (now-playing text).
        items.sort_by_key(|(t, _)| *t);
        Value::Array(items.into_iter().map(|(_, v)| v).collect())
    }

    /// Sends the playing list when it changed, or every second while something plays.
    fn emit_state(&self, force: bool) {
        let items = self.playing_list();
        let key = items.as_array().map(|a| a.iter().map(|x| x["id"].to_string()).collect::<Vec<_>>().join(",")).unwrap_or_default();
        {
            let mut st = self.st.lock().unwrap();
            let periodic = !key.is_empty() && st.last_emit.map(|t| t.elapsed() >= Duration::from_secs(1)).unwrap_or(true);
            if !force && key == st.last_state && !periodic {
                return;
            }
            st.last_state = key;
            st.last_emit = Some(Instant::now());
        }
        self.emit(Event::State(items));
    }

    fn tick(&self) {
        let mut ended = false;
        {
            let mut st = self.st.lock().unwrap();
            for list in st.voices.values_mut() {
                let before = list.len();
                list.retain(|r| r.looped || r.started.elapsed().as_secs_f64() < r.dur + 0.02);
                ended |= list.len() != before;
            }
            st.voices.retain(|_, l| !l.is_empty());
        }
        self.emit_state(ended);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resample_keeps_length_and_tone() {
        // 1 s of a 1 kHz sine at 44.1 kHz → 48 kHz.
        let n = 44100;
        let src: Vec<f32> = (0..n).flat_map(|i| {
            let v = (2.0 * std::f32::consts::PI * 1000.0 * i as f32 / 44100.0).sin() * 0.5;
            [v, v]
        }).collect();
        let out = resample(&src, 44100, 48000);
        assert_eq!(out.len() / 2, 48000);
        // Amplitude preserved in the middle (no edge effects).
        let peak = out[2000..90000].iter().fold(0f32, |m, v| m.max(v.abs()));
        assert!((peak - 0.5).abs() < 0.02, "peak {peak}");
    }

    #[test]
    fn loudness_gain() {
        let quiet = Pcm { data: (0..48000).flat_map(|i| { let v = ((i as f32) * 0.05).sin() * 0.01; [v, v] }).collect() };
        let g = analyze_loudness(&quiet);
        assert!(g > 3.0 && g <= 4.0, "gain {g}");
        let silent = Pcm { data: vec![0.0; 9600] };
        assert_eq!(analyze_loudness(&silent), 1.0);
    }

    #[test]
    fn voice_envelope_and_stop() {
        let buf = Arc::new(Pcm { data: vec![1.0; 2000] }); // 1000 frames
        let mut v = MixVoice { vid: 1, buf, start: 0, len: 1000, looped: false, level: 0.5, fade_in: 100, fade_out: 0, pos: 0, stopping: None, done: false };
        let mut out = vec![0.0f32; 400];
        v.render(&mut out);
        assert_eq!(out[0], 0.0); // fade in starts at silence
        assert!((out[398] - 0.5).abs() < 1e-6); // full level after the fade
        v.stopping = Some((10, 10));
        let mut out = vec![0.0f32; 400];
        v.render(&mut out);
        assert!(v.done);
        assert_eq!(out[30], 0.0);
    }

    #[test]
    fn decodes_sample_files() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../samples");
        for f in ["ding.wav", "gong.ogg", "tepuk-tangan.oga"] {
            let p = decode_file(&dir.join(f)).unwrap_or_else(|e| panic!("{f}: {e}"));
            assert!(p.duration() > 0.2, "{f}");
        }
    }
}
