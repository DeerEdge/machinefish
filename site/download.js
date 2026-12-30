// Points the button at the newest disk image; without an answer it keeps opening the releases page.
const res = await fetch('https://api.github.com/repos/DeerEdge/machinefish/releases/latest').catch(() => undefined)
const release = res?.ok ? await res.json() : undefined
const dmg = release?.assets.find(a => a.name.endsWith('.dmg'))
if (dmg) document.querySelector('#download').href = dmg.browser_download_url
