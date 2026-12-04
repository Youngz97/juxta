#!/usr/bin/env python3
"""Reproducible portrait launch video. Requires Python/Pillow, ffmpeg, macOS say.
Uses only committed demo GIFs; sample content is labelled as a demonstration.
Run: python3 marketing/render_video.py [--preview]
"""
import argparse, bisect, json, math, os, subprocess
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageOps
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'dist/promo'
OUT.mkdir(parents=True, exist_ok=True)
W,H,FPS = 1080,1920,24
FONT = os.environ.get('JUXTA_VIDEO_FONT','/System/Library/Fonts/STHeiti Medium.ttc')
LATIN = '/System/Library/Fonts/Supplemental/Arial Bold.ttf'
BG='#101C2B'; FG='#F5F3E9'; MUTED='#A9B9C8'; ACCENT='#BDF783'; BLUE='#76B6FF'
SCENES = [
 dict(k='INTRO', title=['英文资料', '边看，边读懂'], sub='我做了一个开源双语阅读扩展', voice='英文资料读起来太费劲？我做了随心译，一个开源双语阅读扩展。网页、视频和论文，都能对照着看。', min=7.5),
 dict(k='01 / WEB', title=['读技术文档', '原文译文放一起'], sub='保留代码块 · 支持划词翻译', gif='webpage', voice='读技术文档时，把译文放在原文旁边，代码块保持原样。不懂的句子，还能划词翻译。', min=8),
 dict(k='02 / VIDEO', title=['看外语视频', '双语字幕跟着走'], sub='YouTube / Netflix · 字幕侧栏与导出', gif='subtitles', voice='看外语视频，用双语字幕对照理解。还能在字幕侧栏查找内容，导出字幕。', min=7),
 dict(k='03 / PDF', title=['读英文论文', '图表公式留原位'], sub='双页对照 · 支持导出 Markdown', gif='pdf', voice='读英文论文，可以双页对照。图表和公式保留，阅读结果也能导出。', min=7),
 dict(k='04 / CHOICE', title=['翻译用什么', '你自己选'], sub='免费机翻 / 自带 API Key / 本地 Ollama', gif='byok', voice='先用内置免费机翻，也能接自己的模型接口，或者本地模型。在线翻译会把文本发送给所选服务商。', min=9),
 dict(k='TRY IT', title=['Juxta 随心译', '开源，欢迎试用'], sub='Chrome 扩展 · MIT 许可', voice='目前需要手动安装，还没上架商店。项目提供演示和安装说明。欢迎反馈，你最想用它读什么？', min=9),
]
fonts={}
def font(n,latin=False):
 key=(n,latin)
 if key not in fonts: fonts[key]=ImageFont.truetype(LATIN if latin else FONT,n)
 return fonts[key]
def tx(draw,xy,text,n=36,color=FG,latin=False):
 draw.text(xy,text,font=font(n,latin),fill=color,anchor='lt')
def rr(d,box,fill,r=24,outline=None,width=2): d.rounded_rectangle(box,r,fill=fill,outline=outline,width=width)
def base(i):
 im=Image.new('RGB',(W,H),BG); d=ImageDraw.Draw(im)
 # quiet grid and accent rail
 for y in range(0,H,96): d.line((0,y,W,y),fill='#182637',width=1)
 d.rectangle((0,0,14,H),fill=ACCENT)
 icon=Image.open(ROOT/'public/icon/128.png').convert('RGBA').resize((62,62))
 im.paste(icon,(72,96),icon)
 tx(d,(155,107),'JUXTA / 随心译',34)
 tx(d,(790,115),'OPEN SOURCE',23,MUTED,True)
 rr(d,(72,225,390,277),ACCENT,r=24)
 tx(d,(94,239),SCENES[i]['k'],24,BG,True)
 for n,line in enumerate(SCENES[i]['title']): tx(d,(72,325+n*116),line,86,FG if n==0 else ACCENT)
 tx(d,(76,585),SCENES[i]['sub'],31,MUTED)
 tx(d,(72,1793),'演示样例 · 代码合成视频 / 合成旁白',25,MUTED)
 tx(d,(943,1793),f'{i+1:02}',25,MUTED,True)
 return im
GIFS={}
for key in ['webpage','subtitles','pdf','byok']:
 im=Image.open(ROOT/f'docs/assets/demo-{key}.gif'); frames=[]; ends=[]; t=0
 for n in range(im.n_frames):
  im.seek(n); frames.append(im.convert('RGB').copy()); t+=im.info.get('duration',100)/1000; ends.append(t)
 GIFS[key]=(frames,ends,t)
def demo(key,t):
 frames,ends,total=GIFS[key]
 return frames[min(bisect.bisect_right(ends,t%total),len(frames)-1)]
def frame(i,t,duration):
 im=base(i); d=ImageDraw.Draw(im)
 if i==0:
  y=740; shift=int(12*math.sin(t*0.8))
  rr(d,(72,y+shift,1008,y+275+shift),'#203248',r=30)
  tx(d,(112,y+45+shift),'Read in the original.',44,FG,True)
  d.line((112,y+121+shift,950,y+121+shift),fill='#4A6279',width=2)
  tx(d,(112,y+165+shift),'也用熟悉的语言，读懂它。',46,ACCENT)
  for j,(a,b) in enumerate([('网页','技术文档'),('字幕','外语视频'),('PDF','研究论文')]):
   x=72+j*320; rr(d,(x,1130,x+296,1365),'#203248',r=26)
   tx(d,(x+32,1177),a,50); tx(d,(x+32,1275),b,30,MUTED)
  tx(d,(80,1500),'免费机翻可用，也能自带模型',40)
  tx(d,(80,1570),'无 Juxta 账号 · 无遥测',36,MUTED)
 elif 'gif' in SCENES[i]:
  key=SCENES[i]['gif']; src=demo(key,t)
  # Keep the complete source demo visible inside the portrait layout.
  src.thumbnail((936,595),Image.Resampling.LANCZOS)
  rr(d,(64,697,1016,1320),'#2B4058',r=25)
  im.paste(src,((W-src.width)//2,710))
  d=ImageDraw.Draw(im)
  labels={1:('原文 + 译文','阅读时少一次来回切换'),2:('听得见，也看得懂','双语字幕与可搜索侧栏'),3:('正文对照阅读','图表、公式保留原样'),4:('模型与接口可自选','外部 API 可能产生服务商费用')}
  a,b=labels[i]; tx(d,(80,1400),a,49,ACCENT); tx(d,(80,1485),b,36)
  tx(d,(80,1570),'画面素材：项目 README 演示',29,MUTED)
  if i==4: tx(d,(80,1640),'在线模式：文本直连所选服务商',31,MUTED)
 else:
  rr(d,(72,715,1008,1300),'#203248',r=32)
  for j,(n,a,b) in enumerate([('1','下载并解压安装包','项目发布页 / Releases'),('2','打开 Chrome 扩展管理','开启开发者模式'),('3','加载已解压的扩展程序','选择含 manifest.json 的目录')]):
   y=760+j*166; rr(d,(108,y,166,y+58),ACCENT,r=29); tx(d,(128,y+13),n,31,BG,True)
   tx(d,(195,y+2),a,37); tx(d,(195,y+62),b,29,MUTED)
  tx(d,(80,1380),'GitHub 项目',32,MUTED)
  tx(d,(80,1445),'duanqy1995 / juxta',48,ACCENT,True)
  tx(d,(80,1540),'当前 v0.1.0 · 尚未上架商店',35)
  tx(d,(80,1612),'你最想用它读什么？',42)
 # six-segment progress indicator
 for j in range(6):
  x=72+j*158; rr(d,(x,1730,x+142,1738),'#3D4D5F',r=4)
  p=1 if j<i else (min(t/duration,1) if j==i else 0)
  if p: rr(d,(x,1730,x+max(3,int(142*p)),1738),ACCENT,r=4)
 return im

def run(cmd): subprocess.run([str(v) for v in cmd],check=True,stdout=subprocess.DEVNULL)
def probe(path):
 return float(subprocess.check_output(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0',str(path)]))

def main():
 ap=argparse.ArgumentParser(); ap.add_argument('--preview',action='store_true'); args=ap.parse_args()
 # Purpose-made 3:4 cover: large readable text, own branding, no fabricated UI.
 cover=Image.new('RGB',(1080,1440),BG); d=ImageDraw.Draw(cover)
 d.rectangle((0,0,18,1440),fill=ACCENT)
 tx(d,(76,94),'JUXTA / 随心译',39)
 rr(d,(76,220,440,282),ACCENT,r=28); tx(d,(102,238),'开源 Chrome 扩展',29,BG)
 tx(d,(76,355),'英文资料',108); tx(d,(76,500),'边看边读懂',108,ACCENT)
 for j,label in enumerate(['网页双语阅读','视频双语字幕','PDF 对照翻译']):
  y=735+j*132; rr(d,(76,y,1004,y+105),'#203248',r=20); tx(d,(110,y+29),label,47)
 tx(d,(76,1200),'免费机翻 / 自带模型',39)
 tx(d,(76,1280),'手动安装 · 尚未上架商店',31,MUTED)
 cover.save(OUT/'cover.png')
 previews=[]
 for i in range(6):
  f=frame(i,3,8); f.save(OUT/f'scene-{i+1}.jpg',quality=93); previews.append(f.resize((270,480)))
 contact=Image.new('RGB',(810,960),BG)
 for i,f in enumerate(previews): contact.paste(f,((i%3)*270,(i//3)*480))
 contact.save(OUT/'storyboard.jpg',quality=95)
 if args.preview: return
 durations=[]
 for i,s in enumerate(SCENES):
  aiff=OUT/f'voice-{i}.aiff'
  run(['say','-v','Tingting','-r','235','-o',aiff,s['voice']])
  duration=max(s['min'],probe(aiff)+0.7); duration=math.ceil(duration*FPS)/FPS; durations.append(duration)
  path=OUT/f'segment-{i}.mp4'
  cmd=['ffmpeg','-y','-v','error','-f','rawvideo','-pix_fmt','rgb24','-s',f'{W}x{H}','-r',str(FPS),'-i','pipe:0','-i',str(aiff),'-c:v','libx264','-preset','fast','-crf','21','-pix_fmt','yuv420p','-af','apad,afade=t=in:d=0.08','-t',str(duration),'-c:a','aac','-b:a','160k','-ar','48000','-movflags','+faststart',str(path)]
  proc=subprocess.Popen(cmd,stdin=subprocess.PIPE)
  for f in range(round(duration*FPS)): proc.stdin.write(frame(i,f/FPS,duration).tobytes())
  proc.stdin.close()
  if proc.wait(): raise RuntimeError(f'ffmpeg segment {i} failed')
  print(f'Scene {i+1}/6: {duration:.2f}s',flush=True)
 concat=OUT/'concat.txt'; concat.write_text(''.join(f"file 'segment-{i}.mp4'\n" for i in range(6)))
 run(['ffmpeg','-y','-v','error','-f','concat','-safe','0','-i',concat,'-c','copy','-movflags','+faststart',OUT/'juxta-xiaohongshu.mp4'])
 (OUT/'render-manifest.json').write_text(json.dumps({'width':W,'height':H,'fps':FPS,'durations':durations,'total':sum(durations),'scenes':SCENES,'source':'Committed README demonstration GIFs, not a new live product validation.','voice':'macOS Tingting synthetic narration','music':'none'},ensure_ascii=False,indent=2))
 print('Done:',OUT/'juxta-xiaohongshu.mp4',flush=True)
if __name__=='__main__': main()
