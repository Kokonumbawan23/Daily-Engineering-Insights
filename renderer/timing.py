#!/usr/bin/env python3
"""Voice-first timing: the narration decides how long each caption and scene lasts.

The script is written first, with planned caption times (a, b) and planned scene lengths
(dur). Then every caption is voiced. retime() takes the length of each voiced clip and:

  * lays the captions back to back: each caption lasts as long as its speech plus a short
    pause (GAP), and the last one in a scene gets a longer pause (END);
  * never makes a stretch of a scene shorter than MIN_KEEP of what was planned, so the
    animations drawn for that caption keep a readable pace (the extra time is a pause after
    the speech);
  * sets the scene's new length from that, and stores a time map ("warp": [[new, old], ...])
    so render.py plays the scene's animations stretched or squeezed to the new times: what was
    planned to happen during a caption still happens while that caption is spoken.

Captions in the returned script carry the new times; parts keep their planned times and are
mapped through "warp" when drawn. The video then needs no speed-up of the voice at all.
"""
import copy

GAP = 0.30        # pause after each caption's speech
END = 0.70        # pause after the last caption of a scene
LEAD_MAX = 0.50   # silence before a scene's first caption, at most
MIN_KEEP = 0.80   # a caption's stretch of a scene keeps at least this share of its planned length


def retime(content, durations, gap=GAP):
    """durations: one speech length in seconds per caption, in script order (scene by scene,
    captions sorted by their planned start). gap: pause added after each caption's speech; 0 when the
    clips already end with their natural pause (one continuous narration). Returns a new script."""
    out = copy.deepcopy(content)
    k = 0
    report = []
    for si, sc in enumerate(out["scenes"]):
        caps = sorted(sc.get("captions", []), key=lambda c: c["a"])
        old_dur = float(sc["dur"])
        if not caps:
            continue
        old = [0.0] + [float(c["a"]) for c in caps] + [old_dur]
        new = [0.0, min(float(caps[0]["a"]), LEAD_MAX)]
        for i, c in enumerate(caps):
            d = durations[k]
            k += 1
            planned = old[i + 2] - old[i + 1]
            last = i == len(caps) - 1
            length = max(d + (END if last else gap), MIN_KEEP * planned)
            new.append(new[-1] + length)
        for i, c in enumerate(caps):
            c["a"] = round(new[i + 1], 3)
            c["b"] = round(new[i + 2], 3)
        sc["captions"] = caps
        sc["dur"] = round(new[-1], 3)
        sc["warp"] = [[round(n, 3), round(o, 3)] for n, o in zip(new, old)]
        report.append(f"scene {si + 1}: planned {old_dur:.1f}s -> {sc['dur']:.1f}s")
    if k != len(durations):
        raise ValueError(f"{len(durations)} clips for {k} captions")
    out["timing"] = "voice"
    return out, report


def warp_time(sc, t):
    """Map a time in the retimed scene to the planned time its parts were written for."""
    w = sc.get("warp")
    if not w:
        return t
    if t <= w[0][0]:
        return t
    for (n0, o0), (n1, o1) in zip(w, w[1:]):
        if t <= n1:
            return o0 + (t - n0) * (o1 - o0) / (n1 - n0) if n1 > n0 else o1
    return w[-1][1] + (t - w[-1][0])
