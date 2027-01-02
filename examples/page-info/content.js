document.getElementById('chengzi-page-info')?.remove()
if (pluginSettings.show) {
  const badge = document.createElement('small')
  badge.id = 'chengzi-page-info'
  badge.textContent = pluginSettings.text
  badge.style.cssText = 'position:fixed;bottom:12px;background:#194536;color:white;padding:6px 12px;border-radius:12px'
  badge.style[pluginSettings.side === '左下角' ? 'left' : 'right'] = '12px'
  badge.style.fontSize = Math.max(10, Math.min(32, pluginSettings.size)) + 'px'
  document.body.append(badge)
}
