"""Make caption tracks and optional offline macOS narration from the chapter list."""
import argparse
from pathlib import Path
from html import escape
import shutil
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent


def duration(path):
    return float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries",
        "format=duration", "-of", "csv=p=0", path]))


def stamp(seconds):
    return f"00:{seconds//60:02}:{seconds%60:02}.000"


def render(video, cues, folder, narrate):
    length = round(duration(video))
    starts = [t for t, _ in cues] + [length]
    if len(cues) != 4 or starts[0] != 0 or any(x >= y for x, y in zip(starts, starts[1:])):
        raise ValueError(f"Check timestamps for {video}")
    track = folder / (video.stem + ".vtt")
    captions = ["WEBVTT\n"]
    with tempfile.TemporaryDirectory() as tmp:
        audio = []
        filters = []
        for i, (start, words) in enumerate(cues):
            end = starts[i+1]
            captions.append(f"{stamp(start)} --> {stamp(end)}\n{words}\n")
            if narrate:
                voice = Path(tmp) / f"{i}.aiff"
                spoken = words.replace("RUN_", "run ").replace("_", " ").replace("L1", "level one")
                subprocess.run(["say", "-r", "172", "-o", voice, spoken], check=True)
                factor = max(1, duration(voice) / (end - start - .25))
                audio.extend(["-i", voice])
                filters.append(f"[{i+1}:a]atempo={factor},apad,atrim=duration={end-start}[a{i}]")
        with track.open("x", encoding="utf-8") as output:
            output.write("\n".join(captions))
        if narrate:
            labels = "".join(f"[a{i}]" for i in range(len(cues)))
            filters.append(f"{labels}concat=n={len(cues)}:v=0:a=1[voice]")
            out = folder / f"{video.stem}-narrated.mp4"
            subprocess.run(["ffmpeg", "-v", "error", "-n", "-i", video, *audio,
                "-i", track, "-filter_complex", ";".join(filters), "-map", "0:v", "-map",
                "[voice]", "-map", f"{len(cues)+1}:s", "-c:v", "copy", "-c:a", "aac",
                "-c:s", "mov_text", "-movflags", "+faststart", out], check=True)
            if abs(duration(out) - length) > .1:
                raise ValueError(f"Duration mismatch for {out}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--narrate", action="store_true")
    args = parser.parse_args()
    args.output.mkdir(mode=0o700)
    index = ["""<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hardware Explorer walkthroughs</title>
<style>body{font:1rem/1.5 system-ui;max-width:68rem;margin:auto;padding:1rem;color-scheme:light dark}
video{width:100%;height:auto}section{margin:3rem auto}li{margin:.6rem 0}</style>
<h1>Hardware Explorer walkthroughs</h1><p>Use the chapter links to replay a step. Each clip has an English transcript.</p>"""]
    chapters = (ROOT / "README.md").read_text(encoding="utf-8")
    videos = re.findall(r"^## \[(.+?)\]\(([a-z]+\.mp4)\)", chapters, re.M)
    if len(videos) != 5:
        raise ValueError("Expected five complete walkthroughs")
    for title, name in videos:
        video = ROOT / name
        marks = re.findall(r"\]\(" + re.escape(video.name) + r"#t=(\d+)\) (.+)", chapters)
        render(video, [(int(t), words) for t, words in marks], args.output, args.narrate)
        slug = video.stem
        if not args.narrate:
            shutil.copyfile(video, args.output / name)
        src = slug + "-narrated.mp4" if args.narrate else name
        shutil.copyfile(video.with_suffix(".jpg"), args.output / (slug + ".jpg"))
        index.append(f'''<section><h2>{escape(title)}</h2>
<video controls playsinline preload="none" aria-label="{escape(title)}" poster="{slug}.jpg" src="{src}">
<track default kind="captions" label="English" srclang="en" src="{slug}.vtt"></video><ol>''')
        for t, words in marks:
            index.append(f'<li><a href="{src}#t={t}">0:{int(t):02}</a> {escape(words)}</li>')
        index.append("</ol></section>")
    (args.output / "index.html").write_text("\n".join(index) + "</html>", encoding="utf-8")
