#!/usr/bin/env python3
"""Builds the sounds and music that ship with the editor (server/assets).

Only needed to change the library; the finished files are in the repository.
Needs: ffmpeg, fluidsynth, the FluidR3 soundfont (MIT), sonic-pi-samples (the CC0 files only), python3 with numpy and mido.
On Ubuntu: apt install fluidsynth fluid-soundfont-gm sonic-pi-samples && pip install numpy mido
Tunes are old enough to be in the public domain, in new arrangements.
"""
import os, subprocess, sys, tempfile, wave
import mido, numpy as np

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "server", "assets")
SF2 = "/usr/share/sounds/sf2/FluidR3_GM.sf2"
CC0 = "/usr/share/sonic-pi/samples"
TMP = tempfile.mkdtemp()
SR = 48000
only = set(sys.argv[1:])

# General MIDI programs used
CEL, GLOCK, BOX, VIB, MARIMBA, XYL, BELLS = 8, 9, 10, 11, 12, 13, 14
PIANO, ORGAN = 0, 19
VIOLIN, CELLO, BASS, TREM, PIZZ, HARP, TIMP, STR, SLOW, CHOIR, HIT = 40, 42, 43, 44, 45, 46, 47, 48, 49, 52, 55
TRP, TBN, TUBA, MUTED, HORN, BRASS, OBOE, BSN, CLAR, FLUTE, PICC = 56, 57, 58, 59, 60, 61, 68, 70, 71, 73, 72
KICK, SNARE, CLAP, HAT, TOM1, TOM2, TOM3, CRASH, RIDE, SPLASH, COWBELL, SHAKER, WOODHI, WOODLO, TRI, JINGLE, TAMB = 36, 38, 39, 42, 50, 47, 41, 49, 51, 55, 56, 82, 76, 77, 81, 83, 54


class Score:
    def __init__(self, bpm): self.bpm, self.ev, self.ch, self.vol = bpm, [], {}, {}
    def chan(self, prog):
        if prog not in self.ch: self.ch[prog] = [c for c in range(16) if c != 9][len(self.ch)]
        return self.ch[prog]
    def n(self, prog, pitch, at, dur, vel=90, bend=None):
        for p in (pitch if isinstance(pitch, (list, tuple)) else [pitch]):
            self.ev.append((at, 1, self.chan(prog), p, vel)); self.ev.append((at + dur, 0, self.chan(prog), p, 0))
        if bend:
            c = self.chan(prog)
            for i in range(17): self.ev.append((at + dur * i / 16, 2, c, int(bend * i / 16), 0))
            self.ev.append((at + dur + .02, 2, c, 0, 0))
    def d(self, pitch, at, vel=90): self.ev.append((at, 1, 9, pitch, vel)); self.ev.append((at + .2, 0, 9, pitch, 0))
    def tune(self, prog, notes, at=0, vel=90, up=0, legato=.92):
        """[(pitch or None, beats), ...] one after another; returns where it ends."""
        for p, b in notes:
            if p is not None: self.n(prog, [x + up for x in p] if isinstance(p, (list, tuple)) else p + up, at, b * legato, vel)
            at += b
        return at
    def render(self, tempo=None, gain=.7):
        m = mido.MidiFile(ticks_per_beat=480); t = mido.MidiTrack(); m.tracks.append(t)
        for prog, c in self.ch.items(): t.append(mido.Message("program_change", channel=c, program=prog)); t.append(mido.Message("control_change", channel=c, control=91, value=60))
        ev = [(b, 3, 0, bpm, 0) for b, bpm in (tempo or [(0, self.bpm)])] + self.ev
        last = 0
        for at, kind, c, p, v in sorted(ev, key=lambda e: (e[0], 0 if e[1] == 3 else 1 if e[1] == 0 else 2)):
            dt = int(round(at * 480)) - last; last += dt
            if kind == 3: t.append(mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(p), time=dt))
            elif kind == 2: t.append(mido.Message("pitchwheel", channel=c, pitch=max(-8192, min(8191, p)), time=dt))
            else: t.append(mido.Message("note_on" if kind else "note_off", channel=c, note=p, velocity=v, time=dt))
        mid, wav = os.path.join(TMP, "x.mid"), os.path.join(TMP, "x.wav"); m.save(mid)
        subprocess.run(["fluidsynth", "-ni", "-g", str(gain), "-r", str(SR), "-F", wav, SF2, mid], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return read(wav)


def read(f):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", f, "-f", "f32le", "-ac", "2", "-ar", str(SR), "-"], check=True, capture_output=True).stdout
    return np.frombuffer(raw, np.float32).reshape(-1, 2).copy()
def sample(name, speed=1.0):
    x = read(os.path.join(CC0, name + ".flac"))
    if speed != 1:
        i = np.arange(0, len(x) - 1, speed); x = np.stack([np.interp(i, np.arange(len(x)), x[:, c]) for c in (0, 1)], 1)
    return x
def tt(sec): return np.arange(int(sec * SR)) / SR
def st(x): return np.stack([x, x], 1).astype(np.float32)
def noise(sec, lo, hi, seed=1):
    n = int(sec * SR); f = np.fft.rfftfreq(n, 1 / SR); s = np.fft.rfft(np.random.default_rng(seed).normal(size=n))
    s[(f < lo) | (f > hi)] = 0; x = np.fft.irfft(s, n); return x / np.abs(x).max()
def mix(*parts):
    end = max(int(at * SR) + len(x) for x, at, _ in parts); out = np.zeros((end, 2), np.float32)
    for x, at, g in parts: i = int(at * SR); out[i:i + len(x)] += x * g
    return out
def room(x, sec=1.2, wet=.25, seed=3):
    ir = noise(sec, 150, 7000, seed) * np.exp(-tt(sec) * 5 / sec); n = len(x) + len(ir)
    w = np.stack([np.fft.irfft(np.fft.rfft(x[:, c], n) * np.fft.rfft(ir, n), n) for c in (0, 1)], 1)
    w *= np.abs(x).max() / max(1e-6, np.abs(w).max()); y = np.zeros((n, 2)); y[:len(x)] = x; return y * (1 - wet) + w * wet

def write(kind, name, x, sec=None, fade=.3, lufs=-16):
    if sec: x = x[:int(sec * SR)]
    k = min(len(x), int(fade * SR)); x = x.copy(); x[-k:] *= np.linspace(1, 0, k)[:, None] ** 2
    x = x / max(1e-6, np.abs(x).max()) * .89
    if kind == "sounds":  # every sound equally loud at its loudest moment, so one volume setting suits them all
        w = min(len(x), int(.3 * SR)); c = np.cumsum((x.astype(np.float64) ** 2).mean(1)); e = max((c[w:] - c[:-w]).max() if len(c) > w else 0, c[w - 1]) / w; e = max(1e-6, e) ** .5; x = np.tanh(x * min(3, .16 / e) / .89) * .89
    wav = os.path.join(TMP, "o.wav")
    with wave.open(wav, "wb") as w: w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes((x * 32767).astype("<i2").tobytes())
    out = os.path.join(ROOT, kind, name + ".mp3"); os.makedirs(os.path.dirname(out), exist_ok=True)
    af = ["-af", f"silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse,apad=pad_dur=0.3,loudnorm=I={lufs}:TP=-1.5:LRA=11,aresample={SR}"] if kind == "music" else []
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", wav, *af, "-map_metadata", "-1", "-b:a", "160k" if kind == "music" else "128k", out], check=True)
    print(f"{kind}/{name} {len(x) / SR:.2f}s {os.path.getsize(out) // 1024} KB")

SOUNDS, MUSIC = {}, {}
def sound(name): return lambda f: SOUNDS.setdefault(name, f)
def music(name): return lambda f: MUSIC.setdefault(name, f)

# ---------- comedy and drama, played by an orchestra ----------
@sound("dun-dun-dun")
def _():
    s = Score(120)
    for at, r, d, v in ((0, 0, .45, 105), (.6, -1, .45, 110), (1.2, -5, 3.2, 127)):
        for p in (TBN, STR, HORN): s.n(p, [48 + r, 51 + r, 55 + r], at, d, v)
        s.n(TUBA, 36 + r, at, d, v); s.n(TIMP, 36 + r, at, .5, v); s.n(TREM, [60 + r, 63 + r, 66 + r], at, d, v)
    s.d(CRASH, 1.2, 110); return s.render(), 3.4, 1.2
@sound("sting-shock")
def _():
    s = Score(120); s.n(HIT, [48, 60], 0, 1, 127); s.n(TREM, [68, 69, 74, 75], 0, 4, 120); s.n(BRASS, [42, 48, 54], 0, .6, 127); s.n(TIMP, 36, 0, 1, 127); s.d(CRASH, 0, 120); return s.render(), 2.8, 1.4
@sound("sting-reveal")
def _():
    s = Score(120); s.n(SLOW, [50, 57, 62, 65], 0, 5, 95); s.n(CHOIR, [62, 65, 69], .3, 4.5, 90); s.n(TIMP, 38, 0, 1, 120); s.n(BELLS, [74], 0, 3, 100); return mix((s.render(), 0, 1), (sample("misc_cineboom")[:SR * 4], 0, .5)), 3.6, 1.6
@sound("womp-womp")
def _():
    s = Score(120); s.n(MUTED, 58, 0, .5, 110); s.n(TBN, 46, 0, .5, 100); s.n(MUTED, 53, .7, 1.4, 115, -3500); s.n(TBN, 41, .7, 1.4, 105, -3500); return s.render(), 1.6, .3
@sound("sad-trombone")
def _():
    s = Score(120)
    for i, (p, d) in enumerate(((62, .6), (61, .6), (60, .6), (59, 2.2))): s.n(MUTED, p - 3, i * .7, d, 112, -2600 if i == 3 else -300); s.n(TBN, p - 15, i * .7, d, 90, -2600 if i == 3 else -300)
    return s.render(), 2.6, .5
@sound("ta-da")
def _():
    s = Score(140); s.n(TRP, [67, 71, 74], 0, .3, 115); s.n(BRASS, [55, 62], 0, .3, 110); s.n(TRP, [67, 72, 76, 79], .4, 2.4, 122); s.n(BRASS, [48, 55, 64], .4, 2.4, 118); s.n(TIMP, 36, .4, 1, 120); s.d(CRASH, .4, 115); s.d(SNARE, 0, 90); return s.render(), 2, .7
@sound("rimshot")
def _():
    return mix((sample("drum_tom_mid_hard"), 0, .8), (sample("drum_tom_lo_hard"), .17, .8), (sample("drum_snare_hard"), .36, .9), (sample("drum_splash_hard"), .36, .8)), 1.7, .7
@sound("awkward-pluck")
def _():
    s = Score(110); s.n(PIZZ, [55, 67], 0, .3, 110); s.n(PIZZ, [54, 66], .5, .3, 105); s.n(BSN, 43, 1.1, .6, 95); return s.render(), 1.5, .4
@sound("tiptoe")
def _():
    s = Score(132)
    for i, p in enumerate((48, 55, 51, 55, 47, 55, 50, 43)): s.n(PIZZ, [p, p + 12], i * .5, .2, 98); s.n(XYL, p + 24, i * .5, .1, 45)
    return s.render(), 2.2, .3
@sound("magic")
def _():
    s = Score(120)
    for i, p in enumerate((60, 62, 64, 67, 69, 72, 74, 76, 79, 81, 84, 86, 88, 91, 93, 96)): s.n(HARP, p, i * .085, 1.5, 80 + i); s.n(CEL, p + 12, i * .085 + .04, 1, 55)
    s.d(TRI, 1.36, 80); return s.render(), 2.2, 1
@sound("angels")
def _():
    s = Score(120); s.n(CHOIR, [60, 64, 67, 72, 76], 0, 4.4, 112); s.n(HARP, [72, 76, 79, 84], .1, 2, 70); s.n(ORGAN, [48, 60], 0, 4.4, 45); return s.render(), 3, 1
@sound("sleigh-bells")
def _():
    s = Score(150)
    for i in range(12): s.d(JINGLE, i * .5, 118 if i % 2 == 0 else 78)
    return s.render(gain=1.6), 2.4, .8
@sound("church-bell")
def _():
    s = Score(120); s.n(BELLS, [55, 67], 0, 7, 125); return s.render(), 3.6, 1.8
@sound("chime")
def _():
    s = Score(120); s.n(GLOCK, [84], 0, 2, 110); s.n(GLOCK, [91], .18, 2, 110); s.n(CEL, [84, 91], .18, 2, 70); return s.render(), 1.6, .8
@sound("ding")
def _():
    s = Score(120); s.n(GLOCK, 88, 0, 2, 118); s.n(VIB, 88, 0, 1.5, 60); return s.render(), 1.2, .6
@sound("big-ding")
def _():
    s = Score(120); s.n(BELLS, 76, 0, 3, 122); s.n(GLOCK, [88, 95], 0, 3, 110); s.n(CEL, 100, 0, 2, 80); return s.render(), 1.8, .9
@sound("drum-roll")
def _(): return mix((sample("drum_roll")[int(.6 * SR):int(3.4 * SR)], 0, 1), (sample("drum_cymbal_hard"), 2.6, .7)), 4, 1.2
@sound("suspense")
def _():
    s = Score(120); s.n(TREM, [45, 46], 0, 8, 100); s.n(TREM, [69, 70], 1, 7, 70); s.n(TIMP, 33, 0, 1, 90); s.n(TIMP, 33, 3, 1, 105); return s.render(), 4, 1.5
# ---------- recorded sounds (all CC0) ----------
@sound("record-scratch")
def _(): return mix((sample("vinyl_backspin", 1.15), 0, 1), (sample("vinyl_scratch"), .12, .8)), .95, .15
@sound("rewind")
def _(): return sample("vinyl_rewind"), 1.9, .3
@sound("whoosh")
def _(): return sample("ambi_swoosh", 1.7), 1.05, .35
@sound("dark-whoosh")
def _(): return sample("ambi_dark_woosh", 1.3), 2.6, .8
@sound("boom")
def _(): return sample("misc_cineboom"), 3.4, 2
@sound("crow")
def _(): return room(mix((sample("misc_crow"), 0, 1), (sample("misc_crow", .94), .75, .8)), 1, .2), 1.9, .6
@sound("cash-register")
def _(): return sample("perc_till"), 1.8, .5
@sound("door-slam")
def _(): return sample("perc_door"), 2, .6
@sound("pop")
def _(): return mix((sample("elec_pop"), 0, 1), (sample("elec_blip2"), 0, .15)), .3, .1
@sound("cowbell")
def _(): return sample("drum_cowbell"), .4, .2
@sound("boing")
def _(): return sample("elec_twang"), .8, .3
# ---------- made from scratch ----------
@sound("crickets")
def _():
    t = tt(3.6); y = np.zeros(len(t))
    for f, rate, ph, g in ((4350, 2.3, 0, 1), (4720, 1.9, .4, .5), (3980, 2.7, .9, .35)):
        gate = np.clip(np.sin(2 * np.pi * (rate * t + ph)) * 3, 0, 1) * (.5 + .5 * np.sign(np.sin(2 * np.pi * 31 * t))); y += g * gate * np.sin(2 * np.pi * f * t + .3 * np.sin(2 * np.pi * 62 * t))
    return room(st(y * .4 + noise(3.6, 200, 900) * .02), .6, .3), 3.4, .8
@sound("tick-tock")
def _():
    s = Score(120)
    for i in range(8): s.d(WOODHI if i % 2 == 0 else WOODLO, i, 105)
    return s.render(gain=1.3), 4, .3
@sound("buzzer")
def _():
    t = tt(.85); y = sum(np.sign(np.sin(2 * np.pi * f * t)) for f in (147, 156, 220.5)) / 3; k = np.fft.rfft(y); k[np.fft.rfftfreq(len(y), 1 / SR) > 3200] = 0
    return room(st(np.fft.irfft(k, len(y)) * np.minimum(1, t / .01)), .4, .12), 1.0, .15
@sound("correct")
def _():
    s = Score(120); s.n(VIB, [76], 0, .3, 115); s.n(GLOCK, [76], 0, .3, 100); s.n(VIB, [84], .3, 1.4, 118); s.n(GLOCK, [84], .3, 1.4, 105); return s.render(), 1.1, .5
@sound("camera-shutter")
def _():
    def click(sec, lo, hi, sd): return st(noise(sec, lo, hi, sd) * np.exp(-tt(sec) * 90))
    return room(mix((click(.09, 1200, 9000, 5), 0, 1), (click(.05, 300, 2500, 6), .012, .7), (click(.09, 900, 7000, 7), .105, .8), (st(noise(.16, 1500, 5000, 8) * .12), .02, 1)), .15, .1), .34, .08
@sound("heartbeat")
def _():
    def thump(f): t = tt(.28); return st(np.sin(2 * np.pi * (f * t + 14 * (1 - np.exp(-t * 28)) / 28)) * np.exp(-t * 17))
    return mix(*[(thump(54), i * .95 + o, g) for i in range(4) for o, g in ((0, 1), (.27, .7))]), 3.7, .3
@sound("thunder")
def _():
    t = tt(5); rng = np.random.default_rng(4); env = np.exp(-t * .9) * (1 - np.exp(-t * 25))
    for at in rng.uniform(.1, 2.6, 9): env += .5 * np.exp(-((t - at) / .16) ** 2) * np.exp(-at * .5)
    crack = noise(5, 400, 6000, 9) * np.exp(-t * 9) * .7
    return room(st(noise(5, 22, 260, 11) * env + crack), 2, .3), 5, 2
@sound("riser")
def _():
    s = Score(120); s.n(TREM, [57, 64, 69], 0, 5, 70); w = s.render()[:int(2.5 * SR)]; c = sample("drum_cymbal_hard")[:int(2.5 * SR)][::-1]
    x = mix((w, 0, 1), (c, 2.5 - len(c) / SR, .8)); return x * (np.linspace(.03, 1, len(x)) ** 1.6)[:, None], 2.5, .04
@sound("click")
def _(): return sample("elec_tick"), .12, .005
@sound("glitch")
def _(): return mix((sample("glitch_perc2"), 0, 1), (sample("glitch_perc4"), .18, .8)), .6, .15
@sound("power-down")
def _():
    t = tt(1.7); f = 210 * np.exp(-t * 1.9) + 28; ph = np.cumsum(f) / SR; y = (np.sin(2 * np.pi * ph) + .5 * np.sin(4 * np.pi * ph) + .3 * np.sign(np.sin(2 * np.pi * ph))) * np.exp(-t * 1.1)
    return room(mix((st(noise(.05, 500, 8000, 2) * np.exp(-tt(.05) * 60)), 0, .9), (st(y), .02, .7)), .8, .15), 2.1, .5

# ---------- music: old tunes, new arrangements ----------
@music("carol-of-the-bells-epic")
def _():
    """Leontovych, 1914. Slow-motion entrances and anything taken far too seriously."""
    s = Score(168); m = [(70, 1), (69, .5), (70, .5), (67, 1)]; bars = 48
    bass = [55, 53, 51, 50]
    for b in range(bars):
        at = b * 3; v = 62 + min(48, b * 2)
        s.tune(CEL if b < 8 else PIZZ, m, at, v, 12 if b < 8 else 0)
        if b >= 4: s.tune(BELLS if b < 24 else TRP, m, at, v - (18 if b >= 24 else 10), 0)
        r = bass[(b // 1) % 4] if b >= 8 else 55
        if b >= 8: s.n(CELLO, [r, r - 12], at, 2.8, v); s.n(SLOW, [r + 7, r + 12, r + 15 if r in (55, 50) else r + 16], at, 2.9, v - 12)
        if b >= 16:
            s.n(TIMP, r - 12, at, .8, v + 5); s.d(TOM3, at, v); s.d(TOM2, at + 1.5, v - 20); s.d(TOM2, at + 2, v - 12); s.d(TOM2, at + 2.5, v - 4)
            s.n(CHOIR, [r + 12, r + 19, r + 24], at, 2.9, v - 8)
        if b >= 24:
            s.n(HORN, [r + 12, r + 19], at, 2.8, v); s.n(TBN, [r, r + 7], at, 2.5, v)
            s.tune(STR, [(79, .5), (77, .5), (75, .5), (74, .5), (72, .5), (70, .5)] if b % 4 < 2 else [(74, .5), (75, .5), (77, .5), (79, .5), (81, .5), (82, .5)], at, v - 5)
            if b % 4 == 0: s.d(CRASH, at, v)
        for k in range(3): s.d(JINGLE, at + k, 60 if b < 16 else 85)
    s.n(BRASS, [43, 55, 62, 67, 70], bars * 3, 4, 120); s.n(TIMP, 43, bars * 3, 1, 127); s.d(CRASH, bars * 3, 120); s.n(BELLS, 67, bars * 3, 5, 120)
    return s.render(), None, 2.5
@music("sneaky-sugar-plum")
def _():
    """Tchaikovsky, 1892. Scheming, whispering, sneaking about."""
    s = Score(108)
    for b in range(40):
        r = [40, 40, 45, 40][b // 2 % 4]
        s.n(PIZZ, [r, r + 12], b * 2, .3, 78); s.n(PIZZ, [r + 19, r + 24, r + 27], b * 2 + 1, .3, 62); s.d(SHAKER, b * 2 + .5, 40); s.d(SHAKER, b * 2 + 1.5, 40)
    q = .25
    A = [(None, .5), (91, q), (88, q), (91, .5), (90, .5), (87, .5), (88, .5), (86, q), (86, q), (86, .5), (85, q), (85, q), (85, .5), (84, q), (84, q), (84, .5), (83, q), (88, q), (84, q), (88, q), (83, 1.0)]
    B = [(None, .5), (79, q), (76, q), (79, .5), (78, .5), (84, .5), (83, .5), (91, q), (91, q), (91, .5), (90, q), (90, q), (90, .5), (88, q), (88, q), (88, .5), (87, q), (90, q), (88, q), (90, q), (87, 1.0)]
    assert sum(b for _, b in A) == sum(b for _, b in B) == 8
    for k in range(4):
        at = 8 + k * 16
        s.tune(CEL, A, at, 100); s.tune(CEL, B, at + 8, 100); s.tune(GLOCK, A if k % 2 else B, at + (0 if k % 2 else 8), 42)
        s.n(BSN, 52, at + 7, .4, 82); s.n(BSN, 51, at + 7.5, .4, 82); s.n(BSN, 50, at + 15, .4, 82); s.n(BSN, 47, at + 15.5, .4, 85)
    return s.render(), None, 1.5
@music("mountain-king-showdown")
def _():
    """Grieg, 1875. A contest that starts calm and gets out of hand."""
    s = Score(116); e = .5
    A = [47, 49, 50, 52, 54, 50, 54, None, 53, 49, 53, None, 52, 48, 52, None]; B = [47, 49, 50, 52, 54, 50, 54, 59, 57, 54, 50, 54, 57, None, None, None]
    C = [54, 56, 58, 59, 61, 58, 61, None, 62, 58, 62, None, 61, 58, 61, None]; D = [54, 56, 58, 59, 61, 58, 61, None, 62, 58, 62, None, 61, None, None, None]
    seq = [A, B, C, D, A, B] * 2
    for k, ph in enumerate(seq):
        at = k * 8; v = min(118, 70 + k * 5)
        for i, p in enumerate(ph):
            if p is None: continue
            s.n(PIZZ if k < 6 else STR, [p, p + 12], at + i * e, .3, v)
            if k < 4: s.n(BSN, p, at + i * e, .3, v - 12)
            if k >= 4: s.n(CLAR, p + 12, at + i * e, .3, v - 10)
            if k >= 6: s.n(PICC, p + 24, at + i * e, .3, v - 22); s.n(BRASS, p, at + i * e, .25, v - 14)
        r = 35 if ph in (A, B) else 42
        for b in range(8):
            s.n(TUBA if k >= 6 else BASS, r if b % 2 == 0 else r + 7, at + b, .35, v - 8)
            if k >= 2: s.d(HAT, at + b + .5, 45 + k * 3)
            if k >= 6: s.d(KICK, at + b, 88); s.d(SNARE, at + b + .5, 72)
            elif k >= 3: s.d(WOODHI, at + b + .5, 70)
        if k >= 8: s.d(CRASH, at, 95)
    end = len(seq) * 8
    for i, at in enumerate((0, 1, 2)): s.n(BRASS, [47, 54, 59, 62], end + at, .3, 122); s.n(TIMP, 35, end + at, .4, 125); s.d(CRASH, end + at, 100)
    tempo = [(i * 4, int(116 + 74 * (i / (end / 4)) ** 1.5)) for i in range(end // 4 + 1)]
    return s.render(tempo), None, 1
JB = [(64, 1), (64, 1), (64, 2), (64, 1), (64, 1), (64, 2), (64, 1), (67, 1), (60, 1.5), (62, .5), (64, 4), (65, 1), (65, 1), (65, 1.5), (65, .5), (65, 1), (64, 1), (64, 1), (64, .5), (64, .5), (64, 1), (62, 1), (62, 1), (64, 1), (62, 2), (67, 2)]
JB2 = JB[:20] + [(67, 1), (67, 1), (65, 1), (62, 1), (60, 4)]
@music("jingle-bells-bouncy")
def _():
    """Pierpont, 1857. Cheerful montage."""
    s = Score(184)
    ch = [48, 48, 48, 48, 53, 48, 50, 55, 48, 48, 48, 48, 53, 48, 55, 48]
    for rep in range(3):
        o = rep * 64; up = 12
        for part, st_ in ((JB, 0), (JB2, 32)):
            tot = sum(b for _, b in part); assert abs(tot - 32) < .01, tot
            s.tune([MARIMBA, CLAR, XYL][rep], part, o + st_, 100, up, .7); s.tune([PIZZ, PIZZ, STR][rep], part, o + st_, 72, 0, .6)
        for b, r in enumerate(ch):
            at = o + b * 4; third = 3 if r == 50 else 4
            s.n(TUBA, r - 12, at, .7, 88); s.n(TUBA, r - 5, at + 2, .7, 82)
            for x in (1, 3): s.n(PIZZ, [r + 12, r + 12 + third, r + 19], at + x, .3, 70); s.d(CLAP if rep else WOODHI, at + x, 48)
            for x in range(4): s.d(JINGLE, at + x, 90 if x % 2 == 0 else 62)
            if rep: s.d(KICK, at, 78); s.d(KICK, at + 2, 78); s.d(SNARE, at + 1, 52); s.d(SNARE, at + 3, 52)
    s.n(BRASS, [48, 60, 64, 67, 72], 192, .5, 112); s.d(SPLASH, 192, 95)
    return s.render(), None, 1
SN = [(67, 1.5), (69, .5), (67, 1), (64, 3), (67, 1.5), (69, .5), (67, 1), (64, 3), (74, 2), (74, 1), (71, 3), (72, 2), (72, 1), (67, 3), (69, 2), (69, 1), (72, 1.5), (71, .5), (69, 1), (67, 1.5), (69, .5), (67, 1), (64, 3), (69, 2), (69, 1), (72, 1.5), (71, .5), (69, 1), (67, 1.5), (69, .5), (67, 1), (64, 3), (74, 2), (74, 1), (77, 1.5), (74, .5), (71, 1), (72, 3), (76, 3), (72, 1.5), (67, .5), (64, 1), (67, 1.5), (65, .5), (62, 1), (60, 6)]
assert sum(b for _, b in SN) == 72
SNH = [48, 48, 48, 48, 55, 55, 48, 48, 53, 53, 48, 48, 53, 53, 48, 48, 55, 55, 48, 48, 48, 55, 48, 48]
@music("silent-night-creepy")
def _():
    """Gruber, 1818, on a tired music box. The lights are out and somebody heard something."""
    s = Score(76); s.tune(BOX, SN, 3, 92, 12, 1)
    for b, r in enumerate(SNH):
        at = 3 + b * 3; s.n(TREM, [r - 12, r - 9 if b % 4 == 3 else r - 5], at, 3, 42)
        if b % 2 == 0: s.n(CHOIR, [r + 12, r + 13] if b % 8 == 6 else [r + 12, r + 15], at, 5.5, 34)
        if b % 4 == 2: s.n(TIMP, 36, at, 1, 60)
    x = s.render(); t = np.arange(len(x)); wob = t + 26 * np.sin(2 * np.pi * .45 * t / SR) * 4
    return np.stack([np.interp(wob, t, x[:, c]) for c in (0, 1)], 1), None, 3
@music("silent-night-warm")
def _():
    """Gruber, 1818, piano and strings. Goodbyes and the one sincere moment."""
    s = Score(84); s.tune(PIANO, SN, 3, 78, 0, 1.05); s.tune(PIANO, SN, 3 + 72, 84, 12, 1.05); s.tune(VIOLIN, SN, 3 + 72, 58, 12, 1)
    for rep in range(2):
        for b, r in enumerate(SNH):
            at = 3 + rep * 72 + b * 3
            for i, p in enumerate((r - 12, r - 5, r, r + 4, r + 7, r + 4)): s.n(PIANO, p, at + i * .5, 1.6, 50)
            if rep or b >= 8: s.n(SLOW, [r, r + 7, r + 16], at, 3.05, 44 + rep * 10)
            if rep: s.n(CELLO, r - 12, at, 3, 52)
    return s.render(), None, 4
@music("deck-the-halls-strut")
def _():
    """Traditional, 16th century. Winners, matching outfits, credits."""
    s = Score(176); L = [(79, 1.5), (77, .5), (76, 1), (74, 1), (72, 1), (74, 1), (76, 1), (72, 1), (74, .5), (76, .5), (77, .5), (74, .5), (76, 1.5), (74, .5), (72, 1), (71, 1), (72, 2)]
    M = [(74, 1.5), (76, .5), (77, 1), (74, 1), (76, 1.5), (77, .5), (79, 1), (74, 1), (76, .5), (78, .5), (79, 1), (81, .5), (83, .5), (84, 1), (83, 1), (81, 1), (79, 2)]
    E = [(79, 1.5), (77, .5), (76, 1), (74, 1), (72, 1), (74, 1), (76, 1), (72, 1), (81, .5), (81, .5), (81, .5), (81, .5), (79, 1.5), (77, .5), (76, 1), (74, 1), (72, 2)]
    H = [[48, 48, 55, 48], [55, 48, 50, 55], [48, 48, 53, 48]]
    for rep in range(3):
        for k, (ph, h) in enumerate(((L, H[0]), (L, H[0]), (M, H[1]), (E, H[2]))):
            at = rep * 64 + k * 16; lead = [CLAR, TRP, STR][rep]
            assert abs(sum(b for _, b in ph) - 16) < .01
            s.tune(lead, ph, at, 94, 0 if rep else -12, .7); s.tune(GLOCK, ph, at, 54, 12, .5)
            if rep: s.tune(BRASS, ph, at, 70, -12, .6)
            for b, r in enumerate(h):
                a = at + b * 4
                for x in range(4):
                    s.n(BASS if rep == 0 else TUBA, [r - 12, r - 8 if r != 50 else r - 9, r - 5, r - 3][x], a + x, .7, 86); s.d(RIDE, a + x, 58); s.d(JINGLE, a + x, 62)
                    if x % 2: s.d(SNARE, a + x, 56); s.n(PIZZ, [r + 12, r + 16 if r != 50 else r + 15, r + 19], a + x, .3, 66); s.d(RIDE, a + x + .66, 44)
                s.d(KICK, a, 80); s.d(KICK, a + 2, 72)
    s.n(BRASS, [48, 60, 64, 67, 72, 76], 192, 2, 115); s.d(CRASH, 192, 105); s.n(TIMP, 36, 192, 1, 115)
    return s.render(), None, 1.5
@music("jolly-drama")
def _():
    """Original. Low strings and ticking: the talking-to-camera tension bed."""
    s = Score(96); prog = [45, 45, 41, 40]
    for b in range(40):
        r = prog[b // 2 % 4]; at = b * 4
        for i in range(8): s.n(PIZZ, [r, r + 7, r + 12, r + 7, r + 15 if r != 40 and r != 41 else r + 16, r + 7, r + 12, r + 7][i], at + i * .5, .3, 72 if i % 4 else 88)
        s.n(CELLO, r - 12 if r > 43 else r, at, 3.9, 62); s.d(SHAKER, at + 1, 34); s.d(SHAKER, at + 3, 34); s.d(WOODLO, at + 2, 30)
        if b >= 8 and b % 4 == 3: s.tune(BSN, [(r + 12, .5), (r + 11, .5), (r + 8, 1)], at + 2, 74)
        if b >= 16: s.n(TREM, [r + 24, r + 27 if r not in (40, 41) else r + 28], at, 3.9, 38)
        if b % 8 == 0: s.n(TIMP, 33, at, 1, 84)
    return s.render(), None, 2

if __name__ == "__main__":
    for kind, table in (("sounds", SOUNDS), ("music", MUSIC)):
        for name, f in table.items():
            if only and name not in only: continue
            x, sec, fade = f(); write(kind, name, x, sec, fade)
