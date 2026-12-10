"""Synthesize the original sample sounds bundled with the app (all made here, CC0).

Run:  python tools/make_samples.py
Writes WAV files into samples/. The four field recordings from Wikimedia Commons
(applause, drum roll, gong, whistle) are added separately — see samples/CREDITS.md.
"""
import os
import wave
import numpy as np

SR = 44100
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "samples")
rng = np.random.default_rng(7)


def t(sec):
    return np.arange(int(SR * sec)) / SR


def env(n, a=0.01, r=0.1):
    e = np.ones(n)
    na, nr = int(SR * a), int(SR * r)
    if na:
        e[:na] = np.linspace(0, 1, na)
    if nr:
        e[-nr:] *= np.linspace(1, 0, nr)
    return e


def saw(freq, sec):
    x = t(sec)
    ph = np.cumsum(np.broadcast_to(freq, x.shape) / SR) if np.ndim(freq) else freq * x
    return 2 * (ph % 1) - 1


def square(freq, sec):
    return np.sign(np.sin(2 * np.pi * freq * t(sec)))


def sine_sweep(f0, f1, sec, curve=1.0):
    x = np.linspace(0, 1, int(SR * sec)) ** curve
    f = f0 + (f1 - f0) * x
    return np.sin(2 * np.pi * np.cumsum(f) / SR)


def lowpass(x, cutoff):
    # one-pole low-pass, cutoff may be an array
    a = np.exp(-2 * np.pi * np.broadcast_to(cutoff, x.shape) / SR)
    y = np.zeros_like(x)
    prev = 0.0
    for i in range(len(x)):
        prev = (1 - a[i]) * x[i] + a[i] * prev
        y[i] = prev
    return y


def noise(sec):
    return rng.uniform(-1, 1, int(SR * sec))


def pad_to(x, sec):
    n = int(SR * sec)
    return np.pad(x, (0, max(0, n - len(x))))[:n] if len(x) < n else x


def mix_at(base, x, at):
    i = int(SR * at)
    need = i + len(x)
    if need > len(base):
        base = np.pad(base, (0, need - len(base)))
    base[i:i + len(x)] += x
    return base


def write(name, x, peak=0.9):
    x = np.asarray(x, dtype=np.float64)
    m = np.max(np.abs(x)) or 1
    x = x / m * peak
    data = (x * 32767).astype("<i2").tobytes()
    with wave.open(os.path.join(OUT, name), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(data)
    print(f"{name:24s} {len(x)/SR:5.2f}s")


def airhorn():
    out = np.zeros(1)
    for i, (start, dur) in enumerate([(0, 0.22), (0.27, 0.22), (0.54, 1.1)]):
        f = 466 * (1 + 0.004 * np.sin(2 * np.pi * 6 * t(dur)))
        tone = sum(saw(f * k, dur) for k in (1, 1.26, 1.5)) / 3
        tone = lowpass(tone, 3500) * env(len(tone), 0.01, 0.06)
        out = mix_at(out, tone, start)
    return np.tanh(out * 2.5)


def sad_trombone():
    out = np.zeros(1)
    notes = [(311, 0.45), (294, 0.45), (277, 0.45), (262, 1.5)]
    at = 0
    for i, (f, d) in enumerate(notes):
        vib = 1 + (0.012 * np.sin(2 * np.pi * 5.5 * t(d)) if i == 3 else 0)
        x = saw(f * vib, d)
        wah = 600 + 1800 * np.sin(np.linspace(0, np.pi, len(x)))
        x = lowpass(x, wah) * env(len(x), 0.03, 0.12)
        out = mix_at(out, x, at)
        at += d
    return out


def drum_kick(sec=0.35):
    x = sine_sweep(150, 45, sec, 0.4) * np.exp(-t(sec) * 9)
    return x


def snare(sec=0.25):
    n = noise(sec) * np.exp(-t(sec) * 18)
    body = np.sin(2 * np.pi * 190 * t(sec)) * np.exp(-t(sec) * 25)
    return lowpass(n, 6000) * 0.8 + body * 0.5


def cymbal(sec=1.2):
    n = noise(sec)
    hp = n - lowpass(n, 6000)
    return hp * np.exp(-t(sec) * 3.2) * 1.8


def rimshot():
    out = np.zeros(1)
    out = mix_at(out, snare(0.2), 0.0)
    out = mix_at(out, drum_kick(0.3) * 0.8, 0.0)
    out = mix_at(out, snare(0.2), 0.22)
    out = mix_at(out, drum_kick(0.3) * 0.8, 0.44)
    out = mix_at(out, cymbal(1.4), 0.44)
    return out


def ding():
    d = 1.8
    x = sum(a * np.sin(2 * np.pi * f * t(d)) * np.exp(-t(d) * k)
            for f, a, k in [(1318, 1, 2.2), (2637, 0.4, 3.5), (3950, 0.2, 5), (1760, 0.25, 3)])
    return x * env(len(x), 0.002, 0.05)


def buzzer():
    d = 0.9
    x = (square(110, d) + square(116, d) * 0.7)
    return lowpass(x, 2000) * env(len(x), 0.005, 0.08)


def correct():
    out = np.zeros(1)
    for i, f in enumerate([880, 1318]):
        d = 0.5 if i else 0.16
        x = (np.sin(2 * np.pi * f * t(d)) + 0.3 * np.sin(2 * np.pi * 2 * f * t(d))) * np.exp(-t(d) * 4) * env(int(SR * d), 0.005, 0.05)
        out = mix_at(out, x, i * 0.14)
    return out


def crickets():
    out = np.zeros(int(SR * 3.5))
    for start in np.arange(0.1, 3.2, 0.55):
        for p in range(3):
            d = 0.035
            chirp = np.sin(2 * np.pi * 4300 * t(d)) * np.sin(np.pi * np.linspace(0, 1, int(SR * d)))
            out = mix_at(out, chirp * (0.6 + 0.4 * rng.random()), start + p * 0.05)
    return out


def laser():
    out = np.zeros(1)
    for i in range(2):
        d = 0.22
        x = sine_sweep(1800, 250, d, 0.5) * np.exp(-t(d) * 8)
        x += 0.3 * np.sign(x)
        out = mix_at(out, x, i * 0.18)
    return out


def boing():
    d = 0.8
    x = t(d)
    f = 180 + 120 * np.sin(2 * np.pi * 9 * x) * np.exp(-x * 4) + 80 * x
    y = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-x * 3.2)
    return y * env(len(y), 0.003, 0.05)


def whoosh():
    d = 0.9
    n = noise(d)
    cut = 300 + 4500 * np.sin(np.pi * np.linspace(0, 1, len(n))) ** 2
    return lowpass(n, cut) * np.sin(np.pi * np.linspace(0, 1, len(n))) ** 1.5


def explosion():
    d = 2.4
    n = noise(d)
    x = lowpass(lowpass(n, 900 * np.exp(-t(d) * 1.2) + 80), 1200) * np.exp(-t(d) * 1.6)
    thump = sine_sweep(90, 30, 0.6, 0.5) * np.exp(-t(0.6) * 5)
    x = mix_at(x * 3, thump * 1.5, 0)
    return np.tanh(x * 2)


def level_up():
    out = np.zeros(1)
    notes = [523, 659, 784, 1047, 784, 1047, 1319]
    for i, f in enumerate(notes):
        d = 0.5 if i == len(notes) - 1 else 0.11
        x = (square(f, d) * 0.5 + np.sin(2 * np.pi * f * t(d))) * env(int(SR * d), 0.003, 0.04)
        out = mix_at(out, lowpass(x, 5000), i * 0.09)
    return out


def countdown():
    out = np.zeros(1)
    for i in range(3):
        d = 0.15
        x = np.sin(2 * np.pi * 880 * t(d)) * env(int(SR * d), 0.003, 0.03)
        out = mix_at(out, x, i * 1.0)
    d = 0.8
    x = (np.sin(2 * np.pi * 1760 * t(d)) + 0.3 * np.sin(2 * np.pi * 3520 * t(d))) * env(int(SR * d), 0.003, 0.2)
    return mix_at(out, x, 3.0)


def dun_dun():
    out = np.zeros(1)
    hits = [(0.0, 0.32, 1.0), (0.42, 0.32, 1.0), (0.84, 2.0, 1.06)]
    for at, d, k in hits:
        chord = [98 * k, 116.5 * k, 146.8 * k, 196 * k]
        x = sum(saw(f, d) for f in chord) / 4
        x = lowpass(x, 1400) * env(len(x), 0.01, min(0.4, d * 0.5))
        out = mix_at(out, x, at)
        out = mix_at(out, drum_kick(0.32) * 0.8, at)
    return np.tanh(out * 1.5)


def censor_beep():
    d = 3.0
    return np.sin(2 * np.pi * 1000 * t(d)) * env(int(SR * d), 0.005, 0.005)


def bgm_loop():
    bpm = 96
    beat = 60 / bpm
    bars = 4
    total = beat * 4 * bars
    out = np.zeros(int(SR * total))
    chords = [[220, 261.6, 329.6], [174.6, 220, 261.6], [196, 246.9, 293.7], [164.8, 207.7, 246.9]]
    for b, chord in enumerate(chords):
        d = beat * 4
        x = sum(np.sin(2 * np.pi * f * t(d)) + 0.2 * np.sin(2 * np.pi * 2 * f * t(d)) for f in chord) / 3
        x *= env(len(x), 0.05, 0.08) * 0.35
        out = mix_at(out, x, b * d)
        bass = np.sin(2 * np.pi * chord[0] / 2 * t(d)) * env(len(x), 0.01, 0.1) * 0.5
        out = mix_at(out, bass, b * d)
    for i in range(4 * bars):
        out = mix_at(out, drum_kick(0.3) * 0.9, i * beat) if i % 2 == 0 else mix_at(out, snare(0.2) * 0.5, i * beat)
        hh = noise(0.05)
        hh = (hh - lowpass(hh, 7000)) * np.exp(-t(0.05) * 60) * 0.4
        out = mix_at(out, hh, i * beat + beat / 2)
    return out[: int(SR * total)]


def main():
    os.makedirs(OUT, exist_ok=True)
    write("air-horn.wav", airhorn())
    write("sad-trombone.wav", sad_trombone())
    write("ba-dum-tss.wav", rimshot())
    write("ding.wav", ding())
    write("buzzer-salah.wav", buzzer())
    write("benar.wav", correct())
    write("krik-krik.wav", crickets(), 0.5)
    write("pew-pew.wav", laser())
    write("boing.wav", boing())
    write("whoosh.wav", whoosh())
    write("boom.wav", explosion())
    write("level-up.wav", level_up())
    write("countdown.wav", countdown())
    write("dun-dun-duun.wav", dun_dun())
    write("sensor-beep.wav", censor_beep(), 0.5)
    write("musik-santai-loop.wav", bgm_loop(), 0.7)


if __name__ == "__main__":
    main()
