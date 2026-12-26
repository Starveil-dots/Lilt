import { readProjectFile } from '../core/project-file'
import { useState, useRef } from 'react'
import {
  Clapperboard,
  Plus,
  Split,
  Copy,
  Trash2,
  Check,
  Smile,
  ChevronRight,
  PencilLine,
  Link2,
} from 'lucide-react'
import { actions, applyFace, bindGroup, current, putFace } from '../core/clips'
import { type Layer, validParent, fmt } from '../core/model'
import { useStudio, edit, get, modal, notify, selectedLayer } from '../studio'
import { importClip, createClip, deleteClip, switchClip } from '../controls'
import { Btn, Dialog, Select } from './parts'

export function ActionBar() {
  const p = useStudio((s) => s.p)
  return (
    <div className="actionBar">
      <Clapperboard />
      <Select
        label="当前动作"
        options={actions(p).map((a) => [a.action.id, a.action.name] as const)}
        value={current(p).action.id}
        onChange={(v) => switchClip(v)}
      />
      <Btn icon title="管理动作" onClick={() => modal('clips')}>
        <Plus />
      </Btn>
      <Btn icon title="表情组合" onClick={() => modal('faces')}>
        <Smile />
      </Btn>
    </div>
  )
}
export function ClipsDialog() {
  const p = useStudio((s) => s.p),
    a = current(p),
    list = actions(p)
  const [name, setName] = useState(''),
    [err, setErr] = useState(''),
    [del, setDel] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const [share, sync] = useState(true),
    [pending, busy] = useState(false)
  async function load(f: File) {
    busy(true)
    try {
      const count = await importClip(await readProjectFile(f), name || f.name.replace(/\.lilt$/i, ''), share)
      notify('已导入动作 · 共用 ' + count + ' 组位图')
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      busy(false)
    }
  }
  const run = (mode: 'duplicate' | 'hold' | 'rename') => {
    const text = name.trim()
    try {
      if (!text) throw Error('请先输入动作名称')
      if (list.some((c) => c.action.name === text)) throw Error('已有同名动作')
      if (mode === 'rename')
        edit(
          '重命名动作',
          (p) => {
            if (p.version === 1) p.version = 2
            p.action = { ...a.action, name: text }
          },
          { modal: undefined },
          true,
        )
      else createClip(text, mode === 'hold')
    } catch (e) {
      setErr((e as Error).message)
    }
  }
  const available = new Map<string, Layer>()
  for (const clip of p.clips ?? [])
    for (const l of clip.layers) if (l.image && !p.layers.some((q) => q.id === l.id)) available.set(l.id, l)
  return (
    <Dialog title="工程动作" cls="clipDialog" locked={pending}>
      <div className="dialogBody">
        <div className="clipList">
          {list.map((c) => (
            <button
              key={c.action.id}
              className={c.action.id === a.action.id ? 'chosen' : ''}
              onClick={() => switchClip(c.action.id)}
            >
              <Clapperboard />
              <strong>{c.action.name}</strong>
              <span>
                {c.frames} 帧 · {fmt(c.frames / c.fps, 3)} 秒
              </span>
              {c.action.id === a.action.id ? <Check /> : <ChevronRight />}
            </button>
          ))}
        </div>
        <p className="muted">各段动作拥有各自的关键帧、声音和标记。编辑同一张位图会同步到所有引用它的动作。</p>
        <label className="form">
          动作名称
          <input
            aria-label="动作名称"
            placeholder="例如：挥手"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className="row wrap">
          <Btn className="secondary" onClick={() => run('rename')}>
            <PencilLine />
            重命名当前动作
          </Btn>
          <Btn className="secondary" onClick={() => run('duplicate')}>
            <Copy />
            复制动作
          </Btn>
          <Btn className="primary" onClick={() => run('hold')}>
            <Plus />
            从当前帧新建
          </Btn>
        </div>
        <hr />
        <div className="row">
          <input
            hidden
            type="file"
            ref={picker}
            accept=".lilt"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void load(f)
              e.target.value = ''
            }}
          />
          <Btn className="secondary" disabled={pending} onClick={() => picker.current?.click()}>
            导入 .lilt 动作
          </Btn>
          <label className="check">
            <input type="checkbox" checked={share} onChange={(e) => sync(e.currentTarget.checked)} />
            合并同名部件的图块
          </label>
        </div>
        <p className="muted">导入同尺寸工程当前选中的动作。未填名称时使用文件名。</p>
        {!!available.size && (
          <>
            <hr />
            <strong>从其他动作复用部件</strong>
            <div className="row wrap">
              {[...available.values()].map((l) => (
                <Btn
                  className="secondary"
                  key={l.id}
                  onClick={() => {
                    const item = structuredClone(l)
                    item.cells = [item.cells[0]]
                    item.cells[0].t = 0
                    if (!validParent(p, item.id, item.parent)) item.parent = undefined
                    edit(
                      '复用部件',
                      (p) => {
                        p.layers.push(item)
                      },
                      { selected: item.id, channel: 'x', pinId: undefined, modal: undefined },
                      true,
                    )
                  }}
                >
                  <Plus />
                  {l.name}
                </Btn>
              ))}
            </div>
          </>
        )}
        {err && (
          <p role="alert" className="error">
            {err}
          </p>
        )}
      </div>
      <div className="dialogFoot">
        <Btn
          className="danger"
          disabled={list.length < 2}
          onClick={() => {
            if (!del) {
              setDel(true)
              return
            }
            try {
              deleteClip()
            } catch (e) {
              setErr((e as Error).message)
              setDel(false)
            }
          }}
        >
          <Trash2 />
          {del ? '确认删除动作与关联批注' : '删除当前动作'}
        </Btn>
        <span className="grow" />
        <Btn onClick={() => modal()}>关闭</Btn>
      </div>
    </Dialog>
  )
}
function Picker({
  layers,
  selection,
  set,
}: {
  layers: Layer[]
  selection: string[]
  set: (ids: string[]) => void
}) {
  return (
    <div className="partsPicker">
      {layers.map((l) => (
        <label key={l.id} className={'check ' + (selection.includes(l.id) ? 'on' : '')}>
          <input
            type="checkbox"
            checked={selection.includes(l.id)}
            onChange={(e) =>
              set(e.target.checked ? [...selection, l.id] : selection.filter((id) => id !== l.id))
            }
          />
          <span>{l.name}</span>
        </label>
      ))}
    </div>
  )
}
export function ParentDialog() {
  const s = get(),
    p = s.p,
    l = selectedLayer(s)
  const [parent, choose] = useState(l.id),
    [ids, setIds] = useState<string[]>(p.layers.filter((a) => a.parent === l.id).map((a) => a.id))
  const [trim, setTrim] = useState(true),
    [error, setError] = useState('')
  const list = p.layers.filter((o) => !o.locked && validParent(p, o.id, parent || undefined))
  const execute = () => {
    try {
      if (!ids.length) throw Error('请选择要一起移动的图层')
      if (edit('批量设置父层', (p) => bindGroup(p, ids, parent || null, trim), { modal: undefined }, true))
        notify('已更新 ' + ids.length + ' 个图层的父层')
      else modal()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <Dialog title="批量设置父层">
      <div className="dialogBody">
        <div className="fieldRow">
          <span>跟随对象</span>
          <Select
            label="批量父层"
            value={parent}
            options={[['', '无 · 解除关联'], ...p.layers.map((a) => [a.id, a.name] as const)]}
            onChange={(v) => {
              choose(v)
              setIds([])
            }}
          />
        </div>
        <div className="heading">
          <h2>子层 · {ids.length}</h2>
          <div className="row">
            <Btn
              onClick={() =>
                setIds(list.filter((l) => /眼|眉|嘴|腮红|耳坠|汗|睫毛|瞳|五官/.test(l.name)).map((l) => l.id))
              }
            >
              选面部
            </Btn>
            <Btn onClick={() => setIds(list.map((l) => l.id))}>全选</Btn>
            <Btn onClick={() => setIds([])}>清空</Btn>
          </div>
        </div>
        <Picker layers={list} selection={ids} set={setIds} />
        {parent && (
          <label className="check">
            <input type="checkbox" checked={trim} onChange={(e) => setTrim(e.target.checked)} />
            扣除与父层完全相同的位移轨道，避免重复移动
          </label>
        )}
        <p className="muted">只修改勾选的图层。子层会跟随父层移动、旋转和缩放；解除关联时在上方选择「无」。</p>
        {error && <span className="error">{error}</span>}
      </div>
      <div className="dialogFoot">
        <Btn onClick={() => modal()}>取消</Btn>
        <Btn className="primary" disabled={!ids.length} onClick={execute}>
          <Link2 />
          应用关联
        </Btn>
      </div>
    </Dialog>
  )
}
export function FacesDialog() {
  const p = useStudio((s) => s.p),
    t = useStudio((s) => s.time)
  const layers = p.layers.filter((l) => l.image)
  const [ids, setIds] = useState(layers.filter((l) => /眼|眉|嘴|腮红|汗/.test(l.name)).map((l) => l.id))
  const [name, setName] = useState(''),
    [creating, toggle] = useState(!p.expressions?.length)
  return (
    <Dialog title="表情组合">
      <div className="dialogBody">
        <div className="heading">
          <h2>在第 {fmt(t)} 帧换表情</h2>
          <Btn className="secondary" onClick={() => toggle(!creating)}>
            <Plus />
            保存当前组合
          </Btn>
        </div>
        {!!p.expressions?.length && (
          <div className="faceGrid">
            {p.expressions.map((ex) => (
              <div key={ex.name}>
                <Btn
                  title={'应用表情 ' + ex.name}
                  onClick={() => {
                    if (
                      edit(
                        '换表情 · ' + ex.name,
                        (p) => applyFace(p, ex, t),
                        { modal: undefined, selection: undefined },
                        true,
                      )
                    )
                      notify('已在第 ' + fmt(t) + ' 帧应用「' + ex.name + '」')
                    else modal()
                  }}
                >
                  <Smile />
                  {ex.name}
                </Btn>
                <Btn
                  icon
                  title={'删除表情 ' + ex.name}
                  onClick={() =>
                    edit(
                      '删除表情',
                      (p) => {
                        p.expressions = p.expressions?.filter((v) => v.name !== ex.name)
                      },
                      {},
                      true,
                    )
                  }
                >
                  <Trash2 />
                </Btn>
              </div>
            ))}
          </div>
        )}
        {creating && (
          <>
            <label className="form">
              表情名
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：嘴角上扬" />
            </label>
            <Picker layers={layers} selection={ids} set={setIds} />
            {!layers.length ? (
              <p className="muted">需要至少一个位图层。</p>
            ) : (
              <Btn
                className="primary"
                disabled={!ids.length || !name.trim() || p.expressions?.some((a) => a.name === name.trim())}
                onClick={() => {
                  if (edit('保存表情', (p) => putFace(p, name, ids, t), {}, true)) {
                    toggle(false)
                    setName('')
                  }
                }}
              >
                <Check />
                保存这组图块
              </Btn>
            )}
          </>
        )}
        <p className="muted">表情会在当前帧写入一组图块，保留各部件原有的位移和下一画格。</p>
      </div>
      <div className="dialogFoot">
        <Btn onClick={() => modal()}>关闭</Btn>
      </div>
    </Dialog>
  )
}
export function ParentButton() {
  return (
    <Btn icon title="批量设置父层" onClick={() => modal('parents')}>
      <Split />
    </Btn>
  )
}
