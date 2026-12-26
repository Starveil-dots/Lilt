import { useEffect, useMemo, useState } from 'react'
import { History, Search, Tag, Undo2, Link2, Clipboard, Lock, ChevronRight } from 'lucide-react'
import { actions } from '../../core/clips'
import { clipID } from '../../core/production/data'
import { listAssets, type CatalogItem } from '../../core/production/references'
import { assetsIndex, projectIndex, searchIndex, kinds, type Hit } from '../../core/production/find'
import { influence, readContext } from '../../core/production/scope'
import { useStudio, notify, problem, get } from '../../studio'
import { dispatch, revertSubmission } from '../../production'
import { switchClip } from '../../controls'
import { assetUse, dependencies, type Usage } from '../../library'
import { Btn, Num, Select } from '../parts'
import { useDesk, Layout, LayerChoice, Section } from './Workspace'

export function ImpactCard({ asset }: { asset: string }) {
  const { p } = useDesk()
  const [rows, store] = useState<Usage[]>()
  const [fail, error] = useState('')
  const current = dependencies(p).filter((a) => a.id === asset)
  useEffect(() => {
    if (!window.lilt) return
    let cancelled = false
    store(undefined)
    error('')
    assetUse(asset)
      .then((items) => {
        if (!cancelled) store(items)
      })
      .catch((e) => {
        if (!cancelled) error(e.message)
      })
    return () => {
      cancelled = true
    }
  }, [asset, p])
  if (!window.lilt) return null
  const show = (list: Usage['refs']) =>
    list.map((v) => (
      <div key={v.instance}>
        <span>
          {v.locked && <Lock />} {v.label} · v{v.version} {v.locked ? '已锁版' : '可同步'}
        </span>
        {!!v.shots.length && <small>镜头：{v.shots.join('、')}</small>}
        {!!v.actions.length && <small>动作：{v.actions.join('、')}</small>}
      </div>
    ))
  return (
    <details className="impactList" open={!!rows?.length || !!current.length}>
      <summary>
        引用影响 · {current.length} 项在用 · {rows?.length ?? '…'} 份已存工程
      </summary>
      {fail && <small>{fail}</small>}
      {!!current.length && (
        <>
          <strong>当前工程</strong>
          {show(current)}
        </>
      )}
      {rows?.map((row) => (
        <div key={row.key}>
          <strong title={row.key}>{row.name}</strong>
          {show(row.refs)}
        </div>
      ))}
      {rows?.length === 0 && !current.length && <small>本机还没有记录到引用此资产的工程。</small>}
    </details>
  )
}

function LayerInfo({ item }: { item?: Hit }) {
  const { p, active, pick, time } = useDesk()
  const l = p.layers.find((l) => l.id === active) ?? p.layers[0]
  const [from, begin] = useState(Math.floor(time)),
    [to, end] = useState(Math.min(p.frames, Math.floor(time) + 12))
  const info = useMemo(
    () => influence(p, item && ['asset', 'drawing', 'module'].includes(item.kind) ? item.id : l.id),
    [p, item, l],
  )
  const usage = dependencies(p).some((v) => v.id === info.asset) || item?.kind === 'asset'
  const [tags, write] = useState(p.production?.tags?.[l.id]?.join('，') ?? '')
  useEffect(() => write(p.production?.tags?.[l.id]?.join('，') ?? ''), [p, l])
  const copy = async (data: unknown) => {
    await window.lilt!.copyText(typeof data === 'string' ? data : JSON.stringify(data))
    notify('已复制到剪贴板')
  }
  return (
    <>
      {item && (
        <Section title={item.name} actions={<small>{kinds[item.kind]}</small>}>
          {item.context && <small>{item.context}</small>}
          {!!item.tags?.length && <span>{item.tags.join(' · ')}</span>}
          <div className="row split">
            <small className="pEllipsis">{item.id}</small>
            {!!window.lilt && (
              <Btn icon title="复制检索结果 ID" onClick={() => copy(item.id).catch(problem)}>
                <Clipboard />
              </Btn>
            )}
          </div>
        </Section>
      )}
      <Section title="部件标签" actions={<Tag />}>
        <LayerChoice p={p} selected={l.id} label="标注部件" onChange={pick} />
        <input
          aria-label="部件标签"
          placeholder="例：近臂，右手，握拳"
          value={tags}
          onChange={(e) => write(e.target.value)}
        />
        <Btn
          className="secondary"
          onClick={() => {
            const res = dispatch({
              op: 'tags',
              layers: [l.id],
              values: tags
                .split(/[,，、]/)
                .map((v) => v.trim())
                .filter(Boolean),
            })
            if (res) notify('已更新「' + l.name + '」的标签')
          }}
        >
          保存标签
        </Btn>
      </Section>
      <Section title="影响范围" actions={<Link2 />}>
        {info.actions.map((a) => (
          <div key={a.id} className="pReview">
            <strong>
              {a.name} · {a.layers.length} 层{a.camera ? ' · 摄影机跟随' : ''}
            </strong>
            <small>{a.layers.map((l) => l.name).join('、')}</small>
            {!!a.bones?.length && <small>骨骼：{a.bones.join('、')}</small>}
            {!!a.shots.length && (
              <small>
                镜头：{a.shots.map((s) => s.name + (s.overrides.length ? '（有覆盖）' : '')).join('、')}
              </small>
            )}
            {!!a.expressions?.length && <small>表情：{a.expressions.join('、')}</small>}
          </div>
        ))}
        {usage && <ImpactCard asset={info.asset} />}
        {!info.actions.length && !usage && <small>没有其它引用。</small>}
      </Section>
      {!!window.lilt && (
        <Section title="精简读取">
          <div className="pair">
            <Num label="读取起帧" prefix="从" value={from} min={0} max={to - 1} onChange={begin} />
            <Num label="读取出帧" prefix="至" value={to} min={from + 1} max={p.frames} onChange={end} />
          </div>
          <Btn
            onClick={() =>
              readContext(p, { layers: [l.id], from, to })
                .then(copy)
                .catch(problem)
            }
          >
            <Clipboard />
            复制部件与所需依赖
          </Btn>
          <small>只含当前部件、父层、相关控制和区间内的运动数据，不复制原图。</small>
        </Section>
      )}
    </>
  )
}
function SearchView({ change }: { change: () => void }) {
  const { p, active, pick, show, seek } = useDesk()
  const [catalog, store] = useState<CatalogItem[]>([])
  const [query, search] = useState(''),
    [kind, filter] = useState<string>('')
  const [item, select] = useState<Hit>()
  useEffect(() => {
    if (window.lilt) listAssets().then(store).catch(problem)
  }, [])
  const index = useMemo(() => [...projectIndex(p), ...assetsIndex(catalog)], [p, catalog])
  const pool = kind ? index.filter((i) => i.kind === kind) : index
  const [limit, more] = useState(50)
  const found = searchIndex(pool, query, limit + 1)
  const visit = (hit: Hit) => {
    select(hit)
    if (hit.kind === 'asset') return
    if (hit.kind === 'shot') {
      show({ shot: hit.id })
      return
    }
    const time = hit.time ?? 0
    if (hit.action && hit.action !== clipID(p)) {
      if (!actions(p).some((a) => a.action.id === hit.action)) return
      switchClip(hit.action, time)
    }
    if (hit.layer && get().p.layers.some((l) => l.id === hit.layer)) pick(hit.layer)
    show({}, time)
    if (!hit.action || hit.action === clipID(p)) seek(time)
  }
  return (
    <Layout
      tools={<LayerInfo key={clipID(p) + active} item={item} />}
      header={
        <>
          <Btn active>
            <Search />
            工程检索
          </Btn>
          <Btn onClick={change}>
            <History />
            提交历史
          </Btn>
          <span className="grow" />
          <small>{p.layers.find((l) => l.id === active)?.name}</small>
        </>
      }
    >
      <div className="shotDock">
        <div className="pLine">
          <Search />
          <input
            type="search"
            aria-label="检索工程和资产"
            className="pSearch"
            value={query}
            onChange={(e) => {
              search(e.target.value)
              more(50)
            }}
            placeholder="找部件、表情、动作，例如「闭眼笑」"
          />
          <Select
            label="检索类型"
            value={kind}
            onChange={(v) => {
              filter(v)
              more(50)
            }}
            options={
              [['', '全部类型'], ...Object.entries(kinds).filter(([k]) => index.some((i) => i.kind === k))] as [
                string,
                string,
              ][]
            }
          />
          <span className="grow" />
          <small>
            {Math.min(limit, found.length)}
            {found.length > limit ? '+' : ''} 个结果
          </small>
        </div>
        <div className="pResults">
          {found.slice(0, limit).map((hit) => (
            <button
              className="pResult"
              key={[hit.kind, hit.id, hit.action, hit.layer].join('/')}
              aria-pressed={
                !!item &&
                item.id === hit.id &&
                item.kind === hit.kind &&
                item.action === hit.action &&
                item.layer === hit.layer
              }
              onClick={() => visit(hit)}
            >
              <span>{kinds[hit.kind]}</span>
              <strong>{hit.name}</strong>
              <small>{hit.context ?? (hit.version ? 'v' + hit.version : '')}</small>
              <small>{hit.matches?.join(' · ')}</small>
              <ChevronRight />
            </button>
          ))}
          {found.length > limit && <Btn onClick={() => more(limit + 50)}>更多结果</Btn>}
          {!found.length && <p className="muted">没有匹配项。可以在右侧给部件补充别名。</p>}
        </div>
      </div>
    </Layout>
  )
}

function HistoryView({ change }: { change: () => void }) {
  const records = useStudio((s) => s.records)
  const [who, filter] = useState(''),
    [id, choose] = useState('')
  const options = [...new Set(records.map((r) => r.agent))]
  const list = records
    .filter((r) => !who || r.agent === who)
    .slice()
    .reverse()
  const item = list.find((r) => r.id === id) ?? list[0]
  const group = records.filter((r) => !r.reverted && r.agent === item?.agent)
  const [confirm, ask] = useState('')
  const revert = (all = false) => {
    try {
      const q = revertSubmission(all ? { agent: item.agent } : { id: item.id })
      notify('只撤回了「' + q.agent + '」的 ' + q.ids.length + ' 次提交')
      ask('')
    } catch (e) {
      problem(e)
    }
  }
  return (
    <Layout
      header={
        <>
          <Btn onClick={change}>
            <Search />
            工程检索
          </Btn>
          <Btn active>
            <History />
            提交历史
          </Btn>
          <span className="grow" />
          <small>仅本次打开工程</small>
        </>
      }
      tools={
        <>
          <Section title="单独撤回" actions={<Undo2 />}>
            {item ? (
              <>
                <div className="pReview">
                  <strong>
                    {item.agent} · 第 {item.revision} 版
                  </strong>
                  <span>{item.title}</span>
                  <small>
                    {[...new Set(item.layers.map((l) => l.name))].join('、') || '制作台编辑'} · {item.id}
                  </small>
                </div>
                <Btn disabled={!!item.reverted} className="secondary" onClick={() => revert()}>
                  {item.reverted ? '已在第 ' + item.reverted + ' 版撤回' : '只撤回这次提交'}
                </Btn>
                {group.length > 1 &&
                  (confirm === item.id ? (
                    <div className="pair">
                      <Btn className="trash" onClick={() => revert(true)}>
                        确定撤回 {group.length} 次
                      </Btn>
                      <Btn onClick={() => ask('')}>取消</Btn>
                    </div>
                  ) : (
                    <Btn onClick={() => ask(item.id)}>撤回该成员的 {group.length} 次提交</Btn>
                  ))}
                <small>其它提交会保留。若同一项后来又被改过，整次操作会停止。撤回后可用 Ctrl Z 还原。</small>
              </>
            ) : (
              <small>AI 提交画稿或制作操作后，会列在这里。</small>
            )}
          </Section>
        </>
      }
    >
      <div className="shotDock">
        <div className="pLine">
          <h2>提交记录</h2>
          <span className="grow" />
          <Select
            label="按成员筛选"
            options={[['', '全部成员'], ...options.map((o) => [o, o] as const)]}
            value={who}
            onChange={filter}
          />
        </div>
        <div className="pResults">
          {list.map((r) => (
            <button
              className="pResult log"
              key={r.id}
              aria-pressed={item === r}
              onClick={() => {
                choose(r.id)
                ask('')
              }}
            >
              <span>#{r.revision}</span>
              <strong>{r.agent}</strong>
              <small>{r.title}</small>
              <small>{r.reverted ? '已撤回' : '已提交'}</small>
              <ChevronRight />
            </button>
          ))}
          {!list.length && <p className="muted">本次还没有提交记录。</p>}
        </div>
      </div>
    </Layout>
  )
}

export function Find() {
  const [history, page] = useState(() => get().deskPage === 'history')
  return history ? <HistoryView change={() => page(false)} /> : <SearchView change={() => page(true)} />
}
