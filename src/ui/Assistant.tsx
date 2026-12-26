import { useState } from 'react'
import {
  Sparkles,
  Settings2,
  ArrowUp,
  Square,
  Braces,
  Link2,
  Image,
  Check,
  Copy,
  PlugZap,
  ChevronDown,
  ClipboardCopy,
  Network,
  ChevronRight,
  X,
  Eye,
  EyeOff,
  MonitorDown,
  SquareCode,
} from 'lucide-react'
import { useStudio, modal, problem, update, confirmPlan, notify, watchDrawing } from '../studio'
import { useAI, ai, setAI, requestAI, remember, prompt, toggleBridge, previewJSON } from '../assistant'
import { working } from '../core/swarm'
import { explain } from '../core/plan'
import { Btn, Dialog, Select } from './parts'

async function copy(text: string) {
  try {
    if (window.lilt) await window.lilt.copyText(text)
    else await navigator.clipboard.writeText(text)
    notify('已复制')
    return true
  } catch {
    notify('无法访问剪贴板，请手动复制', true)
    return false
  }
}
export function Assistant() {
  const a = useAI(),
    linked = useStudio((s) => s.linked),
    watching = useStudio((s) => s.watching),
    liveDraw = useStudio((s) => s.drawing?.live),
    running = useStudio((s) => s.aiRunning),
    preview = useStudio((s) => s.preview)
  const count = useStudio((s) => s.team.filter(working).length)
  const open = a.expanded || running || !!a.noteId || !!a.error
  return (
    <section className="assistant">
      <div className="heading">
        <h2>
          <Sparkles className="aiIcon" />
          AI 协作
        </h2>
        <span className="grow" />
        {linked && (
          <span className="live" role="status" title="本机 AI 已连接，可直接读取批注和修改工程">
            <Link2 size={13} />
            <span>已连接</span>
          </span>
        )}
        <Btn
          active={watching}
          className={'watchButton' + (liveDraw || count > 0 ? ' receiving' : '')}
          onClick={() => watchDrawing(!watching)}
        >
          <SquareCode />
          作画过程
        </Btn>
        <Btn icon title="AI 连接设置" onClick={() => modal('ai')}>
          <Settings2 />
        </Btn>
      </div>
      {preview ? (
        <div className="previewPlan">
          <span>预览画稿</span>
          <strong>{preview.title}</strong>
          <div className="row split">
            <Btn onClick={() => confirmPlan(false)}>
              <X />
              放弃
            </Btn>
            <Btn className="primary" onClick={() => confirmPlan(true)}>
              <Check />
              {preview.noteId ? '应用并标已改' : '应用画稿'}
            </Btn>
          </div>
        </div>
      ) : (
        <>
          <div className="teamActions">
            <Btn className="teamEntry" aria-label="蜂群总览" onClick={() => watchDrawing(true, '*')}>
              <Network /> 蜂群总览{count > 0 && <b>{count}</b>}
            </Btn>
            <Btn icon title="查看或粘贴 AI 画稿" onClick={() => modal('plan')}>
              <Braces />
            </Btn>
            <Btn
              className="modelToggle"
              disabled={running || !!a.noteId}
              aria-expanded={open}
              onClick={() => setAI({ expanded: !open, error: '' })}
            >
              内置画师{open ? <ChevronDown /> : <ChevronRight />}
            </Btn>
          </div>
          {open && (
            <>
              {a.noteId && (
                <button
                  className="noteTarget"
                  title="取消批注关联"
                  onClick={() => setAI({ noteId: undefined, error: '', request: '' })}
                >
                  正在处理批注 · 取消关联
                  <X />
                </button>
              )}
              {a.error && (
                <div role="alert" className="aiError">
                  {a.error}
                  <button onClick={() => setAI({ error: '' })} aria-label="关闭错误">
                    <X size={12} />
                  </button>
                </div>
              )}
              <div className="composer">
                <textarea
                  aria-label="给 AI 的绘画或动画指令"
                  placeholder="输入绘画或动作要求"
                  value={a.request}
                  disabled={running}
                  onChange={(e) => setAI({ request: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      void requestAI()
                    }
                  }}
                />
                <div className="row">
                  {running ? (
                    <span className="working">{liveDraw ? '正在绘制…' : '正在构思画稿…'}</span>
                  ) : (
                    <>
                      <Btn className="provider" title="选择 AI 连接" onClick={() => modal('ai')}>
                        <span>{a.provider === 'codex' ? 'Codex' : a.model || '兼容模型'}</span>
                        <ChevronDown />
                      </Btn>
                      <span className="grow" />
                      <Btn
                        icon
                        title="发送时附上当前帧和批注局部图"
                        active={a.image}
                        onClick={() => {
                          setAI({ image: !a.image })
                          remember()
                        }}
                      >
                        <Image />
                      </Btn>
                    </>
                  )}
                  <Btn
                    className="send"
                    icon
                    title={running ? '停止请求' : '发送给 AI'}
                    disabled={!running && !a.request.trim()}
                    onClick={() => {
                      if (running) void window.lilt?.stopAI()
                      else void requestAI()
                    }}
                  >
                    {running ? <Square size={13} fill="currentColor" /> : <ArrowUp />}
                  </Btn>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </section>
  )
}

export function AIDialog() {
  const s = useAI(),
    info = useStudio((s) => s.info),
    linked = useStudio((s) => s.linked)
  const [showKey, setShowKey] = useState(false)
  const [state, set] = useState(s)
  const [err, error] = useState('')
  const save = () => {
    if (state.provider === 'api') {
      try {
        const u = new URL(state.url)
        if (u.username || u.password || u.search || u.hash) throw Error('请勿在地址中填入密钥或参数')
        if (
          u.protocol !== 'https:' &&
          !(u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname))
        )
          throw Error('远程地址请使用 HTTPS')
      } catch {
        error('请输入正确的服务地址（本机 HTTP 或远程 HTTPS，不含参数）')
        return
      }
    }
    setAI({
      provider: state.provider,
      url: state.url,
      model: state.model,
      key: state.key,
      image: state.image,
      previewFirst: state.previewFirst,
      expanded: s.expanded || state.provider !== s.provider || state.model !== s.model,
      error: '',
    })
    remember()
    modal()
  }
  return (
    <Dialog title="AI 连接" cls="aiSettings">
      <div className="dialogBody">
        <details className="modelPreferences" open={s.expanded}>
          <summary>内置画师设置</summary>
          <div className="modelFields">
            <div className="fieldRow">
              <span>模型来源</span>
              <Select
                label="模型来源"
                value={state.provider}
                onChange={(provider) => set({ ...state, provider })}
                options={[
                  ['codex', 'Codex CLI'],
                  ['api', 'OpenAI 兼容服务'],
                ]}
              />
            </div>
            {state.provider === 'codex' ? (
              <p className="muted">
                {info?.codex
                  ? '已检测到 Codex CLI。发送时使用本机 CLI 的登录状态，每次请求可能消耗账号额度。'
                  : '尚未检测到 Codex CLI。可安装并登录后重启绘动，或选择兼容服务。'}
              </p>
            ) : (
              <>
                <label className="form">
                  服务地址
                  <input
                    value={state.url}
                    onChange={(e) => set({ ...state, url: e.target.value, key: '' })}
                    placeholder="http://127.0.0.1:11434/v1"
                  />
                </label>
                <label className="form">
                  模型名
                  <input
                    value={state.model}
                    onChange={(e) => set({ ...state, model: e.target.value })}
                    placeholder="按服务端提供的名称填写"
                  />
                </label>
                <label className="form">
                  API Key · 可选，仅本次运行有效
                  <div className="row">
                    <input
                      type={showKey ? 'text' : 'password'}
                      autoComplete="off"
                      value={state.key}
                      onChange={(e) => set({ ...state, key: e.target.value })}
                    />
                    <Btn
                      icon
                      title="显示或隐藏密钥"
                      onClick={(e) => {
                        e.preventDefault()
                        setShowKey(!showKey)
                      }}
                    >
                      {showKey ? <EyeOff /> : <Eye />}
                    </Btn>
                  </div>
                </label>
              </>
            )}
            <label className="check">
              <input
                type="checkbox"
                checked={state.image}
                onChange={(e) => set({ ...state, image: e.target.checked })}
              />
              发送时附上当前帧和批注局部图
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={state.previewFirst}
                onChange={(e) => set({ ...state, previewFirst: e.target.checked })}
              />
              先预览模型画稿，再由我应用
            </label>
            <p className="muted">
              点发送后，模型会收到指令、画面结构和当前动作的待改批注。画稿默认直接应用，Ctrl + Z 可整批撤销。
            </p>
          </div>
        </details>
        <hr />
        <div className="row split">
          <h2>本机 AI 协作 · {linked ? '已连接' : '已断开'}</h2>
          <Btn
            className={linked ? 'accentGhost' : 'secondary'}
            onClick={() => toggleBridge().catch((e) => error(explain(e)))}
          >
            <PlugZap />
            {linked ? '断开连接' : '开启连接'}
          </Btn>
        </div>
        <p className="muted">
          默认开启。同一用户的本机工具能直接读取工程、批注、原画和音轨，并修改画布。断开后会记住你的选择。
        </p>
        {info && (
          <div className="backgroundOptions">
            <Btn
              className="secondary"
              onClick={() => {
                modal()
                void window.lilt!.windowMode('hide').catch(problem)
              }}
            >
              <MonitorDown /> 转到后台
            </Btn>
            <span>再次打开「绘动.exe」可回到这里</span>
          </div>
        )}
        {info && (
          <div className="cliLine">
            <code>node "{info.cli}" state</code>
            <Btn icon title="复制本机命令" onClick={() => copy('node "' + info.cli + '" state')}>
              <Copy />
            </Btn>
          </div>
        )}
        {info && (
          <div className="row wrap">
            <Btn
              className="secondary"
              disabled={!linked}
              title={linked ? '复制指令，返回画布' : '本机 AI 已暂停'}
              onClick={async () => {
                const copied = await copy(
                  `用 lilt_notes 读待改批注，不查草稿。先读 lilt_state；蜂群成员用不同 agent 名和各自的 layers，带 documentId、revision 分段 lilt_draw 或一次 lilt_apply，冲突时重读。程序图层、画稿、接点与对拍用 lilt_query 查参数，再用 lilt_edit 提交。用 lilt_frame 核对，批注提交后等我确认。命令行入口：node "${info.cli}"。我的要求：${s.request}`,
                )
                if (copied) {
                  modal()
                  notify('已复制，粘贴给能在本机执行命令的 AI')
                }
              }}
            >
              <ClipboardCopy />
              复制给 AI
            </Btn>
            <Btn
              onClick={() =>
                copy(JSON.stringify({ mcpServers: { lilt: { command: 'node', args: [info.mcp] } } }, null, 2))
              }
            >
              复制 MCP 配置
            </Btn>
          </div>
        )}
        {err && <div className="error">{err}</div>}
      </div>
      <div className="dialogFoot">
        <Btn onClick={() => modal()}>取消</Btn>
        <Btn className="primary" onClick={save}>
          保存设置
        </Btn>
      </div>
    </Dialog>
  )
}
export function PlanDialog() {
  const [text, setText] = useState(ai().result ?? '')
  const [error, setError] = useState('')
  const run = async () => {
    try {
      await previewJSON(text)
      setAI({ result: text, error: '' })
      update({ modal: undefined })
    } catch (e) {
      setError(explain(e))
    }
  }
  return (
    <Dialog title="AI 画稿" cls="planDialog">
      <div className="dialogBody">
        <p>复制当前工程的绘画说明给 AI，可粘贴 operations 画稿或 commands 制作指令。</p>
        <div className="row">
          <Btn className="secondary" onClick={() => copy(prompt())}>
            <Copy />
            复制说明和场景数据
          </Btn>
        </div>
        <textarea
          className="code"
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          aria-label="AI 画稿 JSON"
          placeholder='{"title":"我的动画","operations":[…]}'
        />
        {error && <div className="error">{error}</div>}
      </div>
      <div className="dialogFoot">
        <Btn onClick={() => modal()}>取消</Btn>
        <Btn className="primary" disabled={!text.trim()} onClick={run}>
          预览画稿
        </Btn>
      </div>
    </Dialog>
  )
}
