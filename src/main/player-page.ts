// Loaded in a sandboxed WebContentsView with no application bridge.
export const playerPage = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src 'self' https: http:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>橙子播放器</title>
<style>
* { box-sizing:border-box }
body { margin:0; height:100vh; display:grid; grid-template-rows:auto minmax(0,1fr) auto;
  background:#131416; color:#f5f5f5; font:14px system-ui,sans-serif; color-scheme:dark }
header,footer,form { display:flex; align-items:center; gap:12px; flex-wrap:wrap }
header,footer { padding:16px clamp(14px,3vw,36px) }
h1 { margin:0 10px 0 0; font-size:16px; font-weight:600 }
h1:before { content:"▶"; font-size:12px; margin-right:9px; color:#ffa552 }
form { flex:1; min-width:min(330px,100%); gap:8px }
input,button,select,label { font:inherit; border:1px solid #3e4044; background:#24262a; padding:9px 13px; border-radius:9px }
button,label,select { cursor:pointer }
button:hover,label:hover,select:hover { background:#33363b }
input { background:#191a1d; flex:1; min-width:100px }
form button { background:#ffa552; color:#222; font-weight:600; border-color:transparent }
form button:hover { background:#ffb773 }
main { position:relative; display:grid; place-items:center; background:black; min-height:0 }
video { position:absolute; width:100%; height:100%; inset:0 }
section { text-align:center; line-height:1.8; padding:20px; color:#aaaeb5 }
section b { display:block; font-size:21px; font-weight:500; color:#fafafa }
footer { font-size:13px; color:#bfc2c8; gap:8px }
footer button,select { padding:6px 10px }
output { flex:1; min-width:130px; overflow-wrap:anywhere }
</style></head>
<body>
<header><h1>橙子播放器</h1>
<form><input type="text" placeholder="粘贴网络流或视频地址" aria-label="播放地址" required spellcheck="false">
<button>播放</button></form>
<label>本地文件<input type="file" accept="video/*,audio/*,.mkv,.m3u8,.ts,.flv,.mpd" hidden></label></header>
<main><section><b>拖入视频或音频</b>支持 MP4、WebM、MKV、M3U8 等格式</section>
<video controls playsinline hidden></video></main>
<footer><output role="status">等待播放</output>
<button id="back">退 10 秒</button><button id="next">进 10 秒</button>
<select aria-label="播放速度"><option>0.25</option><option>0.5</option><option>0.75</option><option selected value="1">1.0 ×</option>
<option>1.25</option><option>1.5</option><option>1.75</option><option>2</option><option>3</option><option>4</option></select>
<button id="compat">兼容播放</button></footer>
<script>
const video = document.querySelector('video')
const field = document.querySelector('input')
const info = document.querySelector('output')
const speed = document.querySelector('select')
const source = new URL(location.href).searchParams.get('url')
let compat = false
let offset = 0
document.querySelector('form').onsubmit = event => {
  event.preventDefault()
  const next = field.value.trim()
  if (!next) return
  if (source === next) return play(compat)
  location.assign('chengzi://mytv/?url=' + encodeURIComponent(next))
}
function play(convert, start = 0) {
  if (!source) return
  compat = convert
  offset = start
  info.textContent = convert ? '正在启动兼容播放…' : '正在加载…'
  video.src = convert ? '/stream?start=' + start : source.startsWith('file:') ? '/local' : source
  video.play().catch(error => {
    if (error.name === 'NotAllowedError') info.textContent = '请点击播放'
  })
}
video.onplaying = () => { info.textContent = compat ? '兼容播放 · FFmpeg' : '正在播放' }
video.onpause = () => { if (!video.error) info.textContent = '已暂停' }
video.onwaiting = () => { info.textContent = '正在缓冲…' }
video.onended = () => { info.textContent = '播放结束' }
video.onerror = () => {
  if (!compat) play(true)
  else info.textContent = '无法播放，请检查地址、网络或媒体格式'
}
function seek(seconds) {
  const time = Math.max(0, seconds)
  if (compat && (time < offset || !video.buffered.length || time > offset + video.buffered.end(video.buffered.length - 1))) play(true, time)
  else video.currentTime = time - offset
}
document.querySelector('#compat').onclick = () => play(true)
document.querySelector('#back').onclick = () => seek(offset + video.currentTime - 10)
document.querySelector('#next').onclick = () => seek(offset + video.currentTime + 10)
speed.onchange = () => { video.playbackRate = video.defaultPlaybackRate = Number(speed.value) }
video.onratechange = () => {
  const rate = String(video.playbackRate)
  if (!Array.from(speed.options).some(option => option.value === rate)) speed.add(new Option(rate, rate))
  speed.value = rate
}
window.controlPlayer = (action, n) => {
  if (!source) return { error: '请先选择播放地址' }
  if (action === 'play') video.play().catch(() => { info.textContent = '无法开始播放' })
  if (action === 'pause') video.pause()
  if (action === 'seek') seek(n)
  if (action === 'volume') { video.volume = n; video.muted = false }
  if (action === 'mute') video.muted = true
  if (action === 'unmute') video.muted = false
  if (action === 'rate') video.playbackRate = video.defaultPlaybackRate = n
  return { paused:video.paused, time:offset + video.currentTime, duration:Number.isFinite(video.duration) ? offset + video.duration : null,
    volume:video.volume, muted:video.muted, rate:video.playbackRate, ready:video.readyState >= 2, status:info.textContent }
}
if (source) {
  field.value = source
  document.querySelector('section').hidden = true
  video.hidden = false
  const path = new URL(source).pathname
  document.title = (path.split('/').pop() || '媒体') + ' · 橙子播放器'
  play(/\\.(m3u8|mpd|ts|m2ts|flv|wmv|avi|wma)$/i.test(path))
}
</script></body></html>`
