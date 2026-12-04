# Juxta launch video

`render_video.py` creates a 1080×1920, 24 fps H.264/AAC MP4, a 1080×1440 PNG cover and six preview frames. The timeline uses the repository's demo GIFs, code-drawn typography/shapes and macOS Tingting synthetic narration. No external stock music or footage is included. The UI content is a demonstration sample, not a newly recorded end-to-end product validation.

Requirements: Python 3 with Pillow, FFmpeg/ffprobe on PATH, and macOS `say` with the Tingting voice. The default Chinese font is STHeiti; override `JUXTA_VIDEO_FONT` if needed.

```bash
python3 marketing/render_video.py --preview
python3 marketing/render_video.py
```

Outputs are under ignored `dist/promo/`. `xiaohongshu-post.json` contains the intended title/body and publication status. Review generated frames, audio duration and actual rendered video before publishing.
