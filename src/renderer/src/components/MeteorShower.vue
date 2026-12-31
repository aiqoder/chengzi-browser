<script setup lang="ts">
defineProps<{ avoidCenter?: boolean }>()

// 固定每条轨迹的起点和相位，预览不断换帧时动画仍连续。
const trails = Array.from({ length: 24 }, (_, i) => ({
  left: (i * 37 + 7) % 100 + '%',
  top: (i * 83 + 13) % 100 + '%',
  animationDuration: 2.4 + i % 5 * .37 + 's',
  animationDelay: -(i * 1.37 + .4) + 's'
}))
</script>

<template>
  <div class="shower" aria-hidden="true">
    <i v-for="(style, index) in trails" :key="index" :style="style" />
    <div class="signal" :class="{ raised: avoidCenter }">
      <svg viewBox="0 0 32 32" fill="currentColor">
        <path d="M13 3Q14 15 26 16Q14 17 13 29Q12 17 0 16Q12 15 13 3Z" />
        <path d="M25 0Q25.5 6.5 32 7Q25.5 7.5 25 14Q24.5 7.5 18 7Q24.5 6.5 25 0Z" />
      </svg>
      <span>AI 正在操作中...</span>
    </div>
  </div>
</template>

<style scoped>
.shower { position:absolute; inset:0; overflow:hidden; pointer-events:none; user-select:none }
i {
  position:absolute; width:clamp(80px,19cqmin,190px); height:2px; border-radius:50%;
  color:#387aff; background:linear-gradient(90deg,white,currentColor 7%,transparent);
  transform-origin:left center; opacity:0; animation:fall linear infinite;
}
i:nth-child(3n) { color:#00bcd9; width:clamp(58px,13cqmin,128px) }
i:nth-child(4n) { color:#9560ff; height:1px }
i:nth-child(7n) { color:#ff9a37 }
i::before {
  content:''; position:absolute; left:-2px; top:50%; translate:0 -50%; width:5px; height:5px;
  border-radius:50%; background:white;
  box-shadow:0 0 3px 1px currentColor,0 0 11px 3px currentColor,
    14px -4px 0 -1.5px currentColor,28px 4px 0 -1.5px currentColor,48px -6px 0 -2px currentColor;
}
i:nth-child(3n+1)::after {
  content:''; position:absolute; inset:-8px auto auto -9px; width:18px; height:18px; background:white;
  clip-path:polygon(50% 0,57% 43%,100% 50%,57% 57%,50% 100%,43% 57%,0 50%,43% 43%);
}
@keyframes fall {
  0% { transform:rotate(-38deg) translateX(42cqmin) scaleX(.4); opacity:0 }
  12%,34% { opacity:.95 }
  52%,100% { transform:rotate(-38deg) translateX(-50cqmin) scaleX(1.2); opacity:0 }
}
.signal {
  position:absolute; top:50%; left:50%; translate:-50% -50%; display:flex; align-items:center;
  gap:.55em; padding:.65em 1.2em; width:max-content; border:1px solid transparent; border-radius:2em;
  background:linear-gradient(115deg,#0b2048,#202058) padding-box,
    linear-gradient(115deg,#4cf8ff,#82acff 45%,#c6a1ff) border-box;
  box-shadow:0 0 18px #36cfff55,0 5px 28px #4944ff42,inset 0 0 12px #56aaff30;
  font-size:clamp(17px,2.6cqmin,24px); font-weight:650; letter-spacing:.06em; color:white;
}
.raised { top:30% }
svg { width:1.3em; height:1.3em; color:#80f6ff; filter:drop-shadow(0 0 5px #22d5ff) }
span { text-shadow:0 0 10px #74dfff; animation:blink 1.6s ease-in-out infinite }
@keyframes blink { 0%,100% { opacity:1 } 50% { opacity:.58 } }
@container (width < 650px) { i:nth-child(n+15) { display:none } }
@media (prefers-reduced-motion:reduce) {
  i { display:none }
  span { animation:none }
}
</style>
