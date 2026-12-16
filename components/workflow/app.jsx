import { useCallback, useState, useRef, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ReactFlow,
  Background,
  Handle,
  Position,
  applyNodeChanges,
  applyEdgeChanges,
} from '@xyflow/react'
import Undo from 'lucide-react/icons/undo-2'
import Redo from 'lucide-react/icons/redo-2'
import Search from 'lucide-react/icons/search'
import Panel from 'lucide-react/icons/panel-right'
import { createHistory } from './history.mjs'
import Workflow from 'lucide-react/icons/workflow'
import MousePointer2 from 'lucide-react/icons/mouse-pointer-2'
import CaseSensitive from 'lucide-react/icons/case-sensitive'
import Split from 'lucide-react/icons/split'
import Inbox from 'lucide-react/icons/inbox'
import Plus from 'lucide-react/icons/plus'
import Play from 'lucide-react/icons/play'
import Blocks from 'lucide-react/icons/blocks'
import Minus from 'lucide-react/icons/minus'
import Scan from 'lucide-react/icons/scan'
import Trash2 from 'lucide-react/icons/trash-2'
import Check from 'lucide-react/icons/check'
import HardDrive from 'lucide-react/icons/hard-drive'
import X from 'lucide-react/icons/x'
import {
  defaults,
  operations,
  operators,
  snapshot,
  example,
  restore,
  save,
  connectError,
} from './model.mjs'
import { runWorkflow } from './engine.mjs'
import '@xyflow/react/dist/style.css'
import '../../src/renderer/src/styles/tokens.css'
import '../../src/renderer/src/styles/editorWindow.css'
import './style.css'

const icons = { manual: MousePointer2, transform: CaseSensitive, condition: Split, output: Inbox }
const branch = { true: '是', false: '否' }
const title = (n) => n.data.label.trim() || defaults[n.type].label
const fit = { padding: 0.06, maxZoom: 1.15 }
function summary(type, d) {
  if (type === 'manual') return d.text || '空文本'
  if (type === 'output') return '输出文本'
  const action = operations[d.operation] || operators[d.operator]
  return (
    action +
    (['prefix', 'suffix', 'contains', 'equals'].includes(d.operation || d.operator)
      ? `「${d.value}」`
      : '')
  )
}
function portControls(label) {
  return {
    tabIndex: 0,
    role: 'button',
    'aria-label': label,
    onKeyDown(event) {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) event.currentTarget.click()
    },
  }
}

function Block({ type, data }) {
  const name = title({ type, data })
  const detail = summary(type, data)
  const Icon = icons[type]
  return (
    <>
      {type !== 'manual' && (
        <Handle
          {...portControls(`${name} · 输入`)}
          type="target"
          position={Position.Left}
          title="输入"
        />
      )}
      <strong>
        <Icon size={18} />
        <span title={name}>{name}</span>
      </strong>
      <small title={detail}>{detail}</small>
      {type === 'condition'
        ? ['true', 'false'].map((port, i) => (
            <Handle
              {...portControls(`${name} · ${branch[port]}出口`)}
              key={port}
              id={port}
              type="source"
              position={Position.Right}
              title={branch[port]}
              style={{ top: i ? '75%' : '25%' }}
            >
              <b>{branch[port]}</b>
            </Handle>
          ))
        : type !== 'output' && (
            <Handle
              {...portControls(`${name} · 输出`)}
              id="out"
              type="source"
              position={Position.Right}
              title="输出"
            />
          )}
    </>
  )
}
const nodeTypes = Object.fromEntries(Object.keys(defaults).map((k) => [k, Block]))
function Inspector({ node, change }) {
  const { type, data } = node
  const field = (key) => ({ value: data[key], onChange: (e) => change(key, e.target.value) })
  const choices = (key, legend, options) => (
    <fieldset className="choices">
      <legend>{legend}</legend>
      {Object.entries(options).map(([value, label]) => (
        <label key={value}>
          <input
            type="radio"
            name={key}
            value={value}
            checked={data[key] === value}
            onChange={() => change(key, value)}
          />
          {label}
        </label>
      ))}
    </fieldset>
  )
  return (
    <>
      <label>
        节点名称
        <input {...field('label')} placeholder={defaults[type].label} maxLength={64} />
      </label>
      {type === 'manual' && (
        <label>
          起始文本
          <textarea {...field('text')} />
        </label>
      )}
      {type === 'transform' && choices('operation', '处理方式', operations)}
      {type === 'condition' && choices('operator', '判断方式', operators)}
      {['prefix', 'suffix', 'contains', 'equals'].includes(data.operation || data.operator) && (
        <label>
          {type === 'condition' ? '比较文本' : '附加文本'}
          <textarea {...field('value')} />
        </label>
      )}
      {type === 'output' && <p>原样返回上一步的文本。</p>}
    </>
  )
}

function select(g, id) {
  return {
    nodes: g.nodes.map((n) => ({ ...n, selected: n.id === id })),
    edges: g.edges.map((e) => ({ ...e, selected: false })),
  }
}

const tabs = ['节点设置', '运行结果', '查找节点']
function PanelTabs({ tab, open }) {
  function navigate(event, index) {
    const next = {
      ArrowRight: (index + 1) % tabs.length,
      ArrowLeft: (index + tabs.length - 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key]
    if (typeof next !== 'number') return
    event.preventDefault()
    open(next)
    event.currentTarget.parentElement.children[next].focus()
  }
  return (
    <div role="tablist" aria-label="工作流面板">
      {tabs.map((name, index) => (
        <button
          type="button"
          key={name}
          role="tab"
          id={`tab-${index}`}
          tabIndex={tab === index ? 0 : -1}
          aria-selected={tab === index}
          aria-controls="panel"
          onKeyDown={(event) => navigate(event, index)}
          onClick={() => open(index)}
        >
          {name}
        </button>
      ))}
    </div>
  )
}
function NodeSearch({ nodes, locate }) {
  const [query, setQuery] = useState('')
  const matches = nodes.filter((n) =>
    [title(n), defaults[n.type].label].some((label) =>
      label.toLowerCase().includes(query.trim().toLowerCase()),
    ),
  )
  return (
    <div className="finder">
      <label>
        <Search size={16} />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="查找节点"
          placeholder="搜索名称或类型"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && matches.length)
              locate(matches[0].id)
          }}
        />
      </label>
      <div className="matches">
        {matches.map((n) => {
          const Icon = icons[n.type]
          return (
            <button type="button" key={n.id} onClick={() => locate(n.id)}>
              <Icon />
              <span>{title(n)}</span>
            </button>
          )
        })}
        {!matches.length && (
          <p>{nodes.length ? '没有匹配的节点，请换个名称或类型。' : '画布中还没有节点。'}</p>
        )}
      </div>
    </div>
  )
}

function Results({ result, find, locate, start, change }) {
  const steps = result?.steps ?? []
  return (
    <div className="report">
      <div className="outcome" role="status">
        {result?.ok ? (
          <>
            <h2>
              <Check />
              最终输出
            </h2>
            <div className="final">{steps.at(-1).output || '空文本'}</div>
            {steps
              .filter((s) => s.branch)
              .map((s) => (
                <div className="branch" key={s.id}>
                  <Split size={15} />
                  {title(find(s.id))} · {branch[s.branch]}
                </div>
              ))}
          </>
        ) : result ? (
          <>
            <h2>试跑失败</h2>
            <p>{result.error}</p>
            {result.nodeId && (
              <button type="button" onClick={() => locate(result.nodeId)}>
                定位错误节点
              </button>
            )}
          </>
        ) : (
          <p>点击「试跑」查看最终输出和经过的节点。</p>
        )}
      </div>
      <div className="steps">
        {steps.map((s, i) => (
          <button type="button" key={s.id} onClick={() => locate(s.id)}>
            <strong>
              <small>{i + 1}</small>
              <span>{title(find(s.id))}</span>
              {s.branch && <b>{branch[s.branch]}</b>}
            </strong>
            <span>{s.output || '空文本'}</span>
          </button>
        ))}
      </div>
      <div className="retry">
        {start && (
          <label>
            起始文本
            <textarea
              value={start.data.text}
              onChange={(e) => change(start, 'text', e.target.value)}
            />
          </label>
        )}
        <p>仅处理本地文本，不会发布。</p>
      </div>
    </div>
  )
}

function App() {
  const [initial] = useState(() => restore())
  const [graph, setGraph] = useState(() =>
    select(initial.graph, initial.graph.nodes.find((n) => n.type === 'manual')?.id),
  )
  const { nodes, edges } = graph
  const [status, setStatus] = useState(initial.blocked ? 'blocked' : 'saved')
  const [result, setResult] = useState(null)
  const [warning, warn] = useState('')
  const [zoom, setZoom] = useState(1)
  const [pending, setPending] = useState('')
  const dialog = useRef()
  const canvas = useRef()
  const flow = useRef()
  const node = nodes.find((n) => n.selected)
  const edge = edges.find((e) => e.selected)
  const find = (id) => nodes.find((n) => n.id === id)
  const [history] = useState(() => createHistory())
  const [tab, setTab] = useState(0)
  const [collapsed, setCollapsed] = useState(false)
  const autoFit = useRef(true)
  const drag = useRef(null)
  const start = nodes.find((n) => n.type === 'manual')
  function open(index) {
    setTab(index)
    setCollapsed(false)
  }
  const refresh = useCallback(() => {
    autoFit.current = true
    requestAnimationFrame(() => {
      if (autoFit.current) flow.current?.fitView(fit)
    })
  }, [])
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      if (autoFit.current) refresh()
    })
    observer.observe(canvas.current)
    return () => observer.disconnect()
  }, [refresh])
  function persist(g) {
    setStatus(save(null, g) ? 'saved' : 'failed')
  }
  function apply(g) {
    setGraph(g)
    setResult(null)
    warn('')
    if (status !== 'blocked') persist(g)
  }
  function edit(g, group) {
    history.record(graph, group)
    apply(g)
  }
  function travel(redo) {
    if (drag.current) return
    const next = redo ? history.redo(graph) : history.undo(graph)
    if (!next) return
    apply(next)
    open(0)
    if (autoFit.current) refresh()
  }
  function change(target, key, value) {
    edit(
      {
        nodes: nodes.map((n) => (n === target ? { ...n, data: { ...n.data, [key]: value } } : n)),
        edges,
      },
      ['text', 'label', 'value'].includes(key) ? `${target.id}:${key}` : undefined,
    )
  }
  function move(changes) {
    const movement = changes.find((c) => c.type === 'position')
    if (!movement) {
      setGraph((g) => ({ ...g, nodes: applyNodeChanges(changes, g.nodes) }))
      return
    }
    const next = { ...graph, nodes: applyNodeChanges(changes, nodes) }
    if (movement.dragging) {
      drag.current ??= graph
    } else {
      const before = drag.current ?? graph
      const prior = before.nodes.find((n) => n.id === movement.id)?.position
      if (prior && (prior.x !== movement.position.x || prior.y !== movement.position.y)) {
        history.record(before, drag.current ? undefined : `move:${movement.id}`)
        if (status !== 'blocked') persist(next)
      }
      drag.current = null
    }
    setGraph(next)
  }
  function locate(id) {
    const target = find(id)
    if (!target) return
    open(0)
    setGraph(select(graph, id))
    requestAnimationFrame(() => {
      const api = flow.current
      if (!api) return
      const { x, y } = target.position
      const z = api.getZoom()
      const rect = canvas.current.getBoundingClientRect()
      const point = api.flowToScreenPosition({ x, y })
      if (
        point.x < rect.left ||
        point.y < rect.top ||
        point.x + 158 * z > rect.right ||
        point.y + 82 * z > rect.bottom ||
        z < 0.8
      ) {
        autoFit.current = false
        api.setCenter(x + 79, y + 41, { zoom: Math.max(z, 0.9) })
      }
    })
  }
  function add(type) {
    const bounds = canvas.current.getBoundingClientRect()
    const center = flow.current.screenToFlowPosition({
      x: bounds.left + bounds.width / 2,
      y: bounds.top + bounds.height / 2,
    })
    const position = { x: Math.round(center.x - 80), y: Math.round(center.y - 40) }
    const collision = () =>
      nodes.some(
        (n) =>
          Math.abs(n.position.x - position.x) < 190 && Math.abs(n.position.y - position.y) < 105,
      )
    while (collision()) {
      position.x += 220
      if (position.x > center.x + 350) {
        position.x = Math.round(center.x - 300)
        position.y += 130
      }
    }
    const id = crypto.randomUUID()
    const item = { id, type, position, data: { ...defaults[type] } }
    edit(select({ nodes: [...nodes, item], edges }, id))
    open(0)
    if (autoFit.current) refresh()
    else
      requestAnimationFrame(() =>
        flow.current.setCenter(position.x + 79, position.y + 41, { zoom: flow.current.getZoom() }),
      )
  }
  function remove() {
    if (!node && !edge) return
    open(0)
    edit({
      nodes: nodes.filter((n) => !n.selected),
      edges: edges.filter(
        (e) => !e.selected && !find(e.source)?.selected && !find(e.target)?.selected,
      ),
    })
  }
  function connect(link) {
    const message = connectError(graph, link)
    if (message) return warn(message)
    edit({ nodes, edges: [...edges, { ...link, id: crypto.randomUUID() }] })
  }
  function run() {
    warn('')
    history.separate()
    const report = runWorkflow(snapshot(graph))
    setResult(report)
    if (report.nodeId) locate(report.nodeId)
    else open(1)
  }
  function handleKey(e) {
    if (
      e.defaultPrevented ||
      dialog.current.open ||
      e.isComposing ||
      drag.current ||
      e.target.closest('input,textarea,select,[contenteditable]')
    )
      return
    if (['Enter', ' '].includes(e.key) && e.target.matches('.react-flow__node,.react-flow__edge'))
      open(0)
    if (e.ctrlKey || e.metaKey) {
      const key = e.key.toLowerCase()
      if (key === 'z' || key === 'y') {
        e.preventDefault()
        travel(key === 'y' || e.shiftKey)
      } else if (key === 'enter') {
        e.preventDefault()
        run()
      } else if (key === 'f') {
        e.preventDefault()
        open(2)
        requestAnimationFrame(() => document.querySelector('.finder input')?.focus())
      }
    } else if (e.key === 'Delete' && !e.repeat && (node || edge)) {
      e.preventDefault()
      remove()
    }
  }
  useEffect(() => {
    document.addEventListener('focusout', history.separate)
    return () => document.removeEventListener('focusout', history.separate)
  }, [history])
  useEffect(() => {
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  })
  function request(action) {
    setPending(action)
    dialog.current.showModal()
  }
  function replace() {
    dialog.current.close()
    if (pending === '保存') return persist(graph)
    const next = pending === '新建' ? { nodes: [], edges: [] } : select(example(), 'start')
    edit(next)
    open(0)
    autoFit.current = true
    if (!next.nodes.length) flow.current.setViewport({ x: 0, y: 0, zoom: 1 })
    else refresh()
  }
  const steps = result?.steps || []
  const path = new Map(steps.map((s) => [s.id, s.branch || 'out']))
  const activeStep = node && steps.find((s) => s.id === node.id)
  const invalid = result?.nodeId && find(result.nodeId)
  const error = warning || result?.error
  return (
    <>
      <header className="editor-caption">
        <h1>
          <Workflow size={18} />
          工作流
        </h1>
        <span className="count">
          {nodes.length} 个节点 · {edges.length} 条连线
        </span>
        <span className="save" role="status">
          <HardDrive size={15} />
          {status === 'blocked'
            ? '草稿读取失败，已暂停保存'
            : status === 'failed'
              ? '保存失败，仅本次有效'
              : '本地草稿'}
        </span>
        {status !== 'saved' && (
          <button
            type="button"
            onClick={() => (status === 'blocked' ? request('保存') : persist(graph))}
          >
            {status === 'blocked' ? '覆盖保存' : '重试'}
          </button>
        )}
      </header>
      <div className={`editor-surface ${collapsed ? 'collapsed' : ''}`}>
        <header className="bar">
          <button type="button" onClick={() => request('新建')}>
            <Plus />
            新建
          </button>
          <button type="button" onClick={() => request('示例')}>
            <Blocks />
            示例
          </button>
          <button
            type="button"
            aria-label="撤销"
            title="撤销 (Ctrl+Z)"
            disabled={!history.canUndo}
            onClick={() => travel(false)}
          >
            <Undo />
          </button>
          <button
            type="button"
            aria-label="重做"
            title="重做 (Ctrl+Y)"
            disabled={!history.canRedo}
            onClick={() => travel(true)}
          >
            <Redo />
          </button>
          <div className="tools">
            <span>添加节点</span>
            {Object.entries(icons).map(([type, Icon]) => (
              <button
                type="button"
                key={type}
                aria-label={`添加${defaults[type].label}`}
                disabled={nodes.length >= 256 || (type === 'manual' && !!start)}
                title={
                  type === 'manual' && start
                    ? '每个流程只需一个起点'
                    : `添加${defaults[type].label}`
                }
                onClick={() => add(type)}
              >
                <Icon />
                {defaults[type].label}
              </button>
            ))}
          </div>
          <button type="button" className="primary" onClick={run} title="试跑 (Ctrl+Enter)">
            <Play />
            试跑
          </button>
          <button
            type="button"
            aria-label={collapsed ? '展开面板' : '收起面板'}
            title={collapsed ? '展开面板' : '收起面板'}
            aria-expanded={!collapsed}
            onClick={() => setCollapsed(!collapsed)}
          >
            <Panel />
          </button>
        </header>
        <main ref={canvas}>
          <ReactFlow
            colorMode="dark"
            nodeTypes={nodeTypes}
            fitView
            fitViewOptions={fit}
            minZoom={0.1}
            proOptions={{ hideAttribution: true }}
            multiSelectionKeyCode={null}
            selectionKeyCode={null}
            deleteKeyCode={null}
            edgesReconnectable={false}
            onInit={(api) => (flow.current = api)}
            onMove={(_, v) => setZoom(v.zoom)}
            nodes={nodes.map((n) => ({
              ...n,
              ariaLabel: title(n),
              className: result?.nodeId === n.id ? 'invalid' : path.has(n.id) ? 'visited' : '',
            }))}
            edges={edges.map((e) => ({
              ...e,
              ariaLabel: `${title(find(e.source))} ${branch[e.sourceHandle] ?? ''} 到 ${title(find(e.target))}`,
              interactionWidth: 22,
              className: path.get(e.source) === e.sourceHandle ? 'visited' : '',
            }))}
            onMoveStart={(event) => {
              if (event) autoFit.current = false
            }}
            onNodeClick={() => open(0)}
            onEdgeClick={() => open(0)}
            onNodesChange={move}
            onEdgesChange={(changes) =>
              setGraph((g) => ({ ...g, edges: applyEdgeChanges(changes, g.edges) }))
            }
            onConnect={connect}
          >
            <Background gap={20} size={1.25} color="var(--preview-muted)" />
          </ReactFlow>
          {!nodes.length && (
            <div className="empty">
              <button type="button" className="primary" onClick={() => add('manual')}>
                <Plus />
                添加起点
              </button>
            </div>
          )}
          <nav>
            <button
              type="button"
              aria-label="缩小"
              onClick={() => {
                autoFit.current = false
                flow.current.zoomOut()
              }}
            >
              <Minus />
            </button>
            <span>{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              aria-label="放大"
              onClick={() => {
                autoFit.current = false
                flow.current.zoomIn()
              }}
            >
              <Plus />
            </button>
            <button type="button" aria-label="适应画布" title="适应画布" onClick={refresh}>
              <Scan />
            </button>
          </nav>
          {error && (
            <div role="alert">
              <span>
                {!warning && invalid && <b>{title(invalid)} · </b>}
                {error}
              </span>
              <button
                type="button"
                aria-label="关闭提示"
                onClick={() => {
                  warn('')
                  setResult(null)
                }}
              >
                <X />
              </button>
            </div>
          )}
        </main>
        <aside className="details" hidden={collapsed}>
          <PanelTabs tab={tab} open={open} />
          <section key={tab} id="panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
            {tab === 0 && (
              <>
                <div className="settings">
                  {node ? (
                    <Inspector
                      key={node.id}
                      node={node}
                      change={(key, value) => change(node, key, value)}
                    />
                  ) : edge ? (
                    <p>
                      {title(find(edge.source))} {branch[edge.sourceHandle]} →{' '}
                      {title(find(edge.target))}
                    </p>
                  ) : (
                    <p>
                      {nodes.length
                        ? '选择节点编辑参数，或选择连线进行删除。'
                        : '添加起点后，填写要处理的文本。'}
                    </p>
                  )}
                  {(node || edge) && (
                    <button type="button" onClick={remove} title="删除 (Delete)">
                      <Trash2 />
                      {edge ? '删除连线' : '删除节点'}
                    </button>
                  )}
                  <p className="hint">
                    拖动或依次点击两个端口连线。每个出口可连一条线，输入端可接多条线。
                  </p>
                </div>
                {activeStep && (
                  <dl className="step-data">
                    {node.type !== 'manual' && (
                      <>
                        <dt>本次输入</dt>
                        <dd>{activeStep.input || '空文本'}</dd>
                      </>
                    )}
                    <dt>本次输出{activeStep.branch && ` · ${branch[activeStep.branch]}`}</dt>
                    <dd>{activeStep.output || '空文本'}</dd>
                  </dl>
                )}
              </>
            )}
            {tab === 1 && (
              <Results result={result} start={start} change={change} locate={locate} find={find} />
            )}
            {tab === 2 && <NodeSearch nodes={nodes} locate={locate} />}
          </section>
        </aside>
      </div>
      <dialog ref={dialog}>
        <h2>
          {pending === '保存'
            ? '覆盖无法读取的草稿？'
            : pending === '新建'
              ? '新建空白工作流？'
              : '载入分支示例？'}
        </h2>
        <p>
          {pending === '保存'
            ? '现有草稿将被永久覆盖，无法撤销。'
            : '将替换当前画布和本地草稿。关闭窗口后无法撤销。'}
        </p>
        <div>
          <button type="button" onClick={() => dialog.current.close()}>
            取消
          </button>
          <button type="button" className="primary" onClick={replace}>
            确认替换
          </button>
        </div>
      </dialog>
    </>
  )
}
const root = document.getElementById('root')
root.className = 'editor-window'
createRoot(root).render(<App />)
