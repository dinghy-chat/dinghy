#!/usr/bin/env bash
# Turns the frames that tests/e2e/readme-demo.spec.ts records into docs/media/demo.gif, at the speed
# they were recorded. Needs ffmpeg.
#   scripts/demo-gif.sh <directory given to RECORD_DEMO>
set -euo pipefail

frames="${1:?Usage: scripts/demo-gif.sh <directory>}/frames/frames.txt"
out="docs/media/demo.gif"
# The GIF's width. The frames are wider, so this keeps the text sharp after the scale.
width=1440
palette="$(mktemp --suffix=.png)"
trap 'rm -f "$palette"' EXIT

input=(-f concat -safe 0 -i "$frames")
scale="fps=20,scale=$width:-2:flags=lanczos"

# A palette made from these frames, then the GIF without dithering, which keeps flat UI colors clean
# and the file small.
ffmpeg -v error -y "${input[@]}" -vf "$scale,palettegen=stats_mode=full:max_colors=256" "$palette"
ffmpeg -v error -y "${input[@]}" -i "$palette" -filter_complex \
  "[0:v]$scale[x];[x][1:v]paletteuse=dither=none:diff_mode=rectangle" -loop 0 "$out"
ls -l "$out"
