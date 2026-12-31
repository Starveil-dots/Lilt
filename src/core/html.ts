import packedRuntime from '../../generated/player.gz.txt?raw'
import { actions } from './clips'
import { neededInk } from './ink/exchange'
import { forStorage } from './file-version'
import { shareWindows } from './ink/panel-archive'
import { type Project, layer, pruneAssets } from './model'
import { type Shot, clipID } from './production/data'
import { readScene, sceneKey } from './production/external'
import { viewOf } from './production/cuts'
import { clipProject } from './clips'
import { type Sink } from './png'
import type { Notify } from './export'

function clean(p: Project, shots?: Shot[], background?: string | null, language?: 'zh' | 'en' | 'none') {
  // Export only actions that contribute to this view. Never ship review
  // crops, unused takes, voice recordings or the editor's library state.
  const needed = new Set(shots ? shots.filter((s) => !s.external).map((s) => s.clip) : [clipID(p)])
  const b = p.production
  for (const id of needed)
    for (const row of [...(b?.angles ?? []), ...(b?.strips ?? [])]) if (row.clip === id) needed.add(row.source)
  if (needed.size && !needed.has(clipID(p))) p = clipProject(p, [...needed][0])
  const within = (row: { clip: string }) => needed.has(row.clip)
  const keep = <T>(values: Record<string, T>) =>
    Object.fromEntries(Object.entries(values).filter(([key]) => needed.has(key)))
  const copy: Project = {
    ...p,
    notes: undefined,
    production: b
      ? {
          ...b,
          audio: undefined,
          mouths: undefined,
          voices: b.voices?.filter(within).map((v) => ({ ...v, source: undefined, recording: undefined })),
          music: undefined,
          links: undefined,
          poses: undefined,
          tags: undefined,
          shots:
            shots?.map((s) =>
              s.external
                ? {
                    ...s,
                    external: { ...s.external, embedded: undefined, asset: sceneKey(s.external), version: 1 },
                  }
                : s,
            ) ?? [],
          packed: undefined,
          cameras: keep(b.cameras),
          rigs: keep(b.rigs ?? {}),
          exposures: b.exposures.filter(within),
          effects: b.effects?.filter(within),
          angles: b.angles?.filter(within),
          turns: b.turns?.filter(within),
          strips: b.strips?.filter(within),
        }
      : undefined,
    clips: b
      ? p.clips
          ?.filter((a) => needed.has(a.action.id))
          .map((clip) => ({ ...clip, audio: undefined, markers: undefined }))
      : undefined,
    sounds: undefined,
    audio: undefined,
    markers: undefined,
    expressions: undefined,
    tileNames: b ? { ...p.tileNames } : undefined,
    background: background === undefined ? p.background : (background ?? undefined),
    assets: { ...p.assets },
    layers: !needed.size
      ? [layer('合成', p.width, p.height)]
      : b
        ? p.layers
        : p.layers.map((l) =>
            l.visible ? l : { ...l, image: undefined, pins: [], cells: [{ t: 0, paths: [] }] },
          ),
  }
  if (b?.flat && copy.production) {
    const layers = actions(copy)
    const bank = neededInk(b.flat, layers, new Set(layers.flatMap((c) => c.layers.map((l) => l.id))))
    bank.language = language ?? b.flat.language
    bank.style = ''
    bank.subtitles = b.flat.subtitles.filter(
      (t) => t.language === bank.language && (needed.has(t.clip) || (!!shots && t.clip === '@film')),
    )
    bank.grades.push(...b.flat.grades.filter((g) => g.shot && shots?.some((s) => s.id === g.shot)))
    copy.production.flat = bank
  }
  pruneAssets(copy)
  return forStorage(copy, shareWindows(copy))
}
export async function standalone(
  p: Project,
  background: string | null | undefined,
  sink: Sink,
  report: Notify,
) {
  const view = viewOf(p)
  const encoder = new TextEncoder()
  const write = async (text: string) => {
    for (let at = 0; at < text.length; ) {
      let to = Math.min(text.length, at + 262144)
      if (to < text.length && /[\ud800-\udbff]/.test(text[to - 1])) to--
      await sink(encoder.encode(text.slice(at, to)))
      at = to
    }
  }
  const json = (data: unknown) => JSON.stringify(data).replaceAll('<', '\\u003c')
  const output = clean(
    view?.root ?? p,
    view?.segments.map((s) => s.shot),
    background,
    view?.scope.language,
  )
  const compressed = Uint8Array.from(atob(packedRuntime), (ch) => ch.charCodeAt(0))
  const script = await new Response(
    new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip')),
  ).text()
  const runtime = script.replace(/<\/script/gi, '<\\/script')
  await write(`<!doctype html>
<html lang="zh-CN"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; base-uri 'none'">
<title>绘动 Lilt</title>
<style>
html,body{margin:0;display:grid;place-items:center}body{width:100%;height:100dvh}
canvas{display:block;width:min(100vw,calc(100dvh * ${p.width / p.height}));aspect-ratio:${p.width} / ${p.height};outline:none;cursor:pointer}
canvas:focus-visible{outline:2px solid #81e7c2;outline-offset:-3px}output{position:fixed;left:16px;bottom:16px;color:#cdd7e5;font:14px sans-serif;background:#1c1f25;border-radius:8px;padding:8px 12px;display:none}
</style>
</head><body><canvas tabindex="0" role="button" aria-label="播放或暂停"></canvas><output></output>
<script type="application/json" id="scene">`)
  await write(json(output))
  await write('</script>\n')
  const included = new Set<string>()
  for (const [i, row] of view?.segments.entries() ?? []) {
    const e = row.shot.external
    if (!e) continue
    const key = sceneKey(e) + '@1'
    if (included.has(key)) continue
    included.add(key)
    report(i / view!.segments.length, '内嵌镜头 · ' + row.shot.name)
    const asset = clean(
      await readScene(view!.root, e),
      undefined,
      background,
      view?.scope.language ?? view?.root.production?.flat?.language,
    )
    await write('<script type="application/json" class="source">')
    await write(json([key, asset]))
    await write('</script>\n')
  }
  await write(`
<script>${runtime}
</script>
<script>
(async()=>{
  const canvas=document.querySelector('canvas'),data=JSON.parse(document.getElementById('scene').textContent);
  document.title=data.name+' · 绘动 Lilt';
  const sources=Object.fromEntries([...document.querySelectorAll('script.source')].map(el=>JSON.parse(el.textContent)));
  const player=await Lilt.createPlayer(canvas,data,{responsive:true,sources,scope:${JSON.stringify(view?.scope ?? {}).replaceAll('<', '\\u003c')}});
  window.scene=player;
  const toggle=()=>player.playing?player.pause():player.play();
  canvas.onclick=toggle;
  window.onkeydown=e=>{if(e.key===' '||e.key==='Enter'){e.preventDefault();toggle()}else if(e.key==='ArrowRight'||e.key==='ArrowLeft'){player.pause();player.seek(Math.round(player.frame)+(e.key==='ArrowRight'?1:-1))}};
})().catch(e=>{const out=document.querySelector('output');out.textContent=e.message;out.style.display='block'});
</script></body></html>`)
  report(1, '播放器已写出')
}
