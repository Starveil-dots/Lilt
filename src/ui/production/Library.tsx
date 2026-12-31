import { readProjectFile } from '../../core/project-file'
import { useEffect, useRef, useState } from 'react'
import {
  BookOpen,
  Plus,
  RefreshCcw,
  FileInput,
  LibraryBig,
  Lock,
  LockOpen,
  Unlink2,
  Save,
  Trash2,
} from 'lucide-react'
import { actions, clipProject } from '../../core/clips'
import { clipID, type AssetKind } from '../../core/production/data'
import { type CatalogItem, listAssets } from '../../core/production/references'
import { library, dependencies } from '../../library'
import { assetsIndex, searchIndex } from '../../core/production/find'
import { localClips } from '../../core/production/relations'
import { ImpactCard } from './Find'
import { dispatch } from '../../production'
import { notify, problem } from '../../studio'
import { save } from '../../io'
import { Btn, Num, Select } from '../parts'
import { Field, Section, Layout, useDesk, LayerChoice, LayerChecks } from './Workspace'

const kinds: Record<AssetKind, string> = {
  character: '角色',
  costume: '服装',
  prop: '道具',
  set: '场景',
  action: '动作',
  shot: '镜头工程',
}
const options = Object.entries(kinds) as [AssetKind, string][]
function Angles() {
  const { p, time, active, seek } = useDesk()
  const id = clipID(p)
  const choices = actions(p).filter((c) => c.action.id !== id)
  const [source, set] = useState(choices[0]?.action.id ?? '')
  const [name, title] = useState('四分之三侧')
  const [sel, pick] = useState('')
  const [mirror, flip] = useState(false),
    [axis, setAxis] = useState(p.width / 2)
  const [group, setGroup] = useState('角色')
  const [item, part] = useState(active),
    [ref, donor] = useState('')
  const [map, assign] = useState<Record<string, string>>({})
  const all = p.production?.angles?.filter((a) => a.clip === id) ?? []
  const angles = all.filter((a) => a.group === group)
  const turns = p.production?.turns?.filter((t) => t.clip === id && t.group === group) ?? []
  const groups = [
    ...new Set([
      '角色',
      ...all.map((a) => a.group),
      ...(p.production?.links?.filter((v) => localClips(v).includes(id)).map((v) => v.id) ?? []),
    ]),
  ]
  const actual = choices.find((a) => a.action.id === source)?.action.id
  return (
    <>
      <Section title="角度换件">
        {groups.length > 1 && (
          <Select
            label="切换角色组"
            value={group}
            onChange={(v) => {
              setGroup(v)
              pick('')
            }}
            options={groups.map((g) => [g, p.production?.links?.find((v) => v.id === g)?.name ?? g])}
          />
        )}
        {sel && (
          <Btn
            className="textLink"
            onClick={() => {
              if (dispatch({ op: 'angle', id: sel, remove: true })) pick('')
            }}
          >
            移除此角度及相关切换键
          </Btn>
        )}
        <Field title="朝向">
          <Select
            label="角色朝向"
            value={sel}
            options={[['', '原始角度'], ...angles.map((a) => [a.id, a.name] as [string, string])]}
            onChange={pick}
          />
        </Field>
        <div className="row split">
          <label className="check">
            <input type="checkbox" checked={mirror} onChange={(e) => flip(e.target.checked)} />
            左右翻转
          </label>
          <Num label="翻转中轴" prefix="轴 X" value={axis} onChange={setAxis} />
        </div>
        <Btn
          className="primary"
          onClick={() => dispatch({ op: 'turn', frame: time, group, angle: sel || null, mirror, axis })}
        >
          在当前帧切换朝向
        </Btn>
        {turns.map((t) => (
          <div className="row" key={t.at}>
            <Btn onClick={() => seek(t.at)}>
              {t.at} f · {angles.find((a) => a.id === t.angle)?.name ?? '原始'}
              {t.mirror ? ' · 反向' : ''}
            </Btn>
            <span className="grow" />
            <Btn
              icon
              title="删除朝向键"
              onClick={() => dispatch({ op: 'turn', frame: t.at, group, remove: true })}
            >
              <Trash2 />
            </Btn>
          </div>
        ))}
      </Section>
      <Section title="登记角度原画">
        {actual ? (
          <>
            <input aria-label="角度名称" value={name} onChange={(e) => title(e.target.value)} />
            <Select
              label="角度原画动作"
              value={actual}
              options={choices.map((c) => [c.action.id, c.action.name])}
              onChange={(v) => {
                set(v)
                assign({})
                donor('')
              }}
            />
            <details>
              <summary>手工指定换件关系（已配 {Object.keys(map).length}）</summary>
              <div className="pFields">
                <LayerChoice p={p} selected={item} label="原有部件" onChange={part} />
                <LayerChoice
                  p={clipProject(p, actual)}
                  selected={ref}
                  none="选择角度部件"
                  label="角度部件"
                  onChange={donor}
                />
                <div className="pair">
                  <Btn className="secondary" disabled={!ref} onClick={() => assign({ ...map, [item]: ref })}>
                    记住这一对
                  </Btn>
                  <Btn onClick={() => assign({})}>清空配对</Btn>
                </div>
                {Object.entries(map).map(([a, b]) => (
                  <small key={a}>
                    {p.layers.find((l) => l.id === a)?.name} →{' '}
                    {clipProject(p, actual).layers.find((l) => l.id === b)?.name}
                  </small>
                ))}
              </div>
            </details>
            <Btn
              className="secondary"
              disabled={!name.trim()}
              onClick={() => {
                const r = dispatch({
                  op: 'angle',
                  group,
                  source: actual,
                  name,
                  map: Object.keys(map).length ? map : undefined,
                })
                if (r) pick(String(r.results[0]))
              }}
            >
              <Plus />
              保存角度
            </Btn>
            <small>默认按 ID 或同名部件匹配。只替换画面，动作轨道保持连续。</small>
          </>
        ) : (
          <p className="muted">先把另一个角度的原画作为动作导入，然后在这里配对部件。</p>
        )}
      </Section>
    </>
  )
}

export function LibraryPage() {
  const { p, active } = useDesk()
  const [embed, allowEmbedding] = useState(false)
  const [parts, setParts] = useState([active]),
    [partial, toggle] = useState(false),
    [children, descendants] = useState(true)
  const [tab, selectTab] = useState<'asset' | 'angles'>('asset')
  const [rows, store] = useState<CatalogItem[]>([]),
    [filter, search] = useState('')
  const [name, title] = useState(p.name),
    [tags, tag] = useState(''),
    [kind, type] = useState<AssetKind>('character')
  const [id, choose] = useState(''),
    [ver, version] = useState(0)
  const [busy, wait] = useState(false),
    [fit, resize] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const refs = dependencies(p)
  const reload = () => listAssets(true).then(store)
  useEffect(() => {
    reload().catch(problem)
  }, [])
  const latest = new Map(rows.map((r) => [r.id, r]))
  const cards = searchIndex(assetsIndex(rows), filter, rows.length).map((r) => latest.get(r.id)!)
  const versions = rows.filter((x) => x.id === id)
  const row = versions.find((x) => x.version === ver) ?? versions.at(-1)
  const run = async (op: string, data: Record<string, unknown> = {}, file?: File) => {
    wait(true)
    try {
      const info = (await library(op, data, file ? await readProjectFile(file) : undefined)) as CatalogItem
      await reload()
      if (op === 'publish') {
        choose(info.id)
        version(info.version)
        notify('已入库 · ' + info.name + ' v' + info.version)
      } else
        notify(
          (
            {
              link: '已加入当前工程',
              shot: '已加入全片时间轴',
              update: '已载入选择的版本',
              sync: '同步完成，锁版项未动',
            } as Record<string, string>
          )[op] ?? '已完成',
        )
    } catch (e) {
      problem(e)
    } finally {
      wait(false)
    }
  }
  const publish = (file?: File, update = false) =>
    run(
      'publish',
      {
        kind: update ? row?.kind : kind,
        name: file ? file.name.replace(/\.lilt$/i, '') : update ? row?.name : name,
        layers: partial && !file && (update ? row?.kind : kind) !== 'shot' ? parts : undefined,
        children,
        id: update ? row?.id : undefined,
        expected: update ? versions.at(-1)?.version : 0,
        embed,
        tags:
          update && !tags.trim()
            ? row?.tags
            : tags
                .split(/[,，]/)
                .map((t) => t.trim())
                .filter(Boolean),
      },
      file,
    )
  return (
    <Layout
      compact
      header={
        <>
          <Btn active={tab === 'asset'} onClick={() => selectTab('asset')}>
            资产引用
          </Btn>
          <Btn active={tab === 'angles'} onClick={() => selectTab('angles')}>
            角度与翻转
          </Btn>
          <span className="grow" />
          <small>当前工程 · {refs.length} 项引用</small>
        </>
      }
      tools={
        tab === 'angles' ? (
          <Angles />
        ) : (
          <>
            {row && (
              <Section title={row.name} actions={<small>{kinds[row.kind]}</small>}>
                <Field title="源版本">
                  <Select
                    label="资产源版本"
                    value={String(row.version)}
                    onChange={(v) => version(Number(v))}
                    options={versions
                      .slice()
                      .reverse()
                      .map((v) => [
                        String(v.version),
                        'v' + v.version + ' · ' + new Date(v.created).toLocaleDateString('zh-CN'),
                      ])}
                  />
                </Field>
                <small>
                  {row.width} × {row.height} · {row.layerNames.length} 层 · {row.actions.length} 段动作
                </small>
                <ImpactCard asset={row.id} />
                {row.kind !== 'shot' && (
                  <label className="check">
                    <input type="checkbox" checked={fit} onChange={(e) => resize(e.target.checked)} />
                    适应画布大小
                  </label>
                )}
                <Btn
                  className="primary"
                  disabled={busy}
                  onClick={() => run(row.kind === 'shot' ? 'shot' : 'link', { id, version: row.version, fit })}
                >
                  <Plus />
                  {row.kind === 'shot'
                    ? '加入分镜（按需加载）'
                    : row.kind === 'action'
                      ? '作为独立源动作加入'
                      : '引用到当前动作'}
                </Btn>
                <Btn onClick={() => run('open', { id, version: row.version })} disabled={busy}>
                  <BookOpen />
                  打开这一版源工程
                </Btn>
              </Section>
            )}
            <Section
              title="当前引用"
              actions={
                <Btn onClick={() => run('sync')} disabled={busy || !refs.some((r) => !r.locked)}>
                  <RefreshCcw />
                  同步全部
                </Btn>
              }
            >
              {refs.map((r) => (
                <div key={r.instance} className="pReference">
                  <strong>
                    {r.label} · v{r.version}
                  </strong>
                  <div className="row">
                    <Btn
                      icon
                      title={r.locked ? '解除锁版' : '锁定引用版本'}
                      active={r.locked}
                      onClick={() => run(r.locked ? 'unlock' : 'lock', { instance: r.instance })}
                    >
                      {r.locked ? <Lock /> : <LockOpen />}
                    </Btn>
                    <Select
                      label={'切换版本 ' + r.label}
                      disabled={r.locked || busy}
                      value={String(r.version)}
                      options={rows
                        .filter((x) => x.id === r.id)
                        .map((x) => [
                          String(x.version),
                          'v' + x.version + (rows.findLast((y) => y.id === x.id) === x ? ' · 最新' : ''),
                        ])}
                      onChange={(v) => run('update', { instance: r.instance, version: Number(v) })}
                    />
                    {r.actions.length > 0 && (
                      <Btn
                        icon
                        title="断开并内嵌此资产"
                        onClick={() => run('detach', { instance: r.instance })}
                      >
                        <Unlink2 />
                      </Btn>
                    )}
                  </div>
                </div>
              ))}
              {!refs.length && <small>链接后只保存引用和本地改动。给别的电脑发送文件时可另存内嵌副本。</small>}
              <Btn
                className="secondary"
                disabled={busy}
                onClick={() => {
                  wait(true)
                  save(true, true).finally(() => wait(false))
                }}
              >
                <Save />
                另存内嵌副本
              </Btn>
            </Section>
            <Section title="发布到资产库">
              <label className="check">
                <input type="checkbox" checked={embed} onChange={(e) => allowEmbedding(e.target.checked)} />
                含外链素材时内嵌全部源帧
              </label>
              <input value={name} aria-label="资产名称" onChange={(e) => title(e.target.value)} />
              <Select value={kind} label="资产类型" options={options} onChange={type} />
              <input
                value={tags}
                aria-label="资产标签"
                placeholder="标签，用逗号分隔"
                onChange={(e) => tag(e.target.value)}
              />
              {kind !== 'shot' && (
                <>
                  <label className="check">
                    <input type="checkbox" checked={partial} onChange={(e) => toggle(e.target.checked)} />
                    只发布选定部件
                  </label>
                  {partial && (
                    <>
                      <LayerChecks p={p} ids={parts} set={setParts} label="发布的部件" />
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={children}
                          onChange={(e) => descendants(e.target.checked)}
                        />
                        包含所选部件的子层
                      </label>
                      <small>保留必要的父层变换、遮罩和关节。子层以外的父级原画不带入。</small>
                    </>
                  )}
                </>
              )}
              <Btn
                className="secondary"
                disabled={busy || (partial && !parts.length && kind !== 'shot')}
                onClick={() => publish()}
              >
                {partial && kind !== 'shot' ? '所选部件存为新资产' : '当前工程存为新资产'}
              </Btn>
              {row && (
                <Btn disabled={busy} onClick={() => publish(undefined, true)}>
                  当前工程发布为选中资产的下一版
                </Btn>
              )}
              <input
                type="file"
                ref={input}
                accept=".lilt"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) publish(f)
                  e.target.value = ''
                }}
              />
              <Btn onClick={() => input.current?.click()} disabled={busy}>
                <FileInput />从 .lilt 文件入库
              </Btn>
            </Section>
          </>
        )
      }
    >
      <div className="shotDock">
        <div className="pLine">
          <h2>
            <LibraryBig />
            资产库
          </h2>
          <input
            aria-label="筛选资产"
            placeholder="搜索名称、角色部件或标签"
            className="pSearch"
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
          <span className="grow" />
          <Btn icon title="刷新资产目录" onClick={() => reload().catch(problem)}>
            <RefreshCcw />
          </Btn>
        </div>
        <div className="catalogReel">
          {cards.length ? (
            cards.map((v) => (
              <button
                key={v.id}
                aria-pressed={id === v.id}
                onClick={() => {
                  choose(v.id)
                  version(v.version)
                  selectTab('asset')
                }}
              >
                {v.preview && <img className="checker" src={v.preview} alt="" />}
                <span>{v.name}</span>
                <small>
                  {kinds[v.kind]} · v{v.version}
                </small>
              </button>
            ))
          ) : (
            <p className="muted">
              {filter
                ? '未匹配到资产。'
                : '在右侧发布当前工程或导入 .lilt。要拼接长片，资产类型选「镜头工程」。'}
            </p>
          )}
        </div>
      </div>
    </Layout>
  )
}
