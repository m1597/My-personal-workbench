import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import * as jsx from 'react/jsx-runtime'
import { pane, find, nodes } from './check-music-pane-fixture.mjs'
// Render queue rows with React. Only replace the portal, Fluent controls and nested actions.
const children = ({ children }) => children
const ui = await pane(
  'PlaybackQueue',
  {},
  {
    modules: {
      'react/jsx-runtime': jsx,
      '@fluentui/react-components': {
        Button: ({ children }) => jsx.jsx('button', { children }),
        Popover: children,
        PopoverSurface: children,
        PopoverTrigger: children,
      },
      './OnlineSongRow': {
        OnlineSongRow: ({ children }) => jsx.jsx('li', { children }),
        RowPlay: () => null,
      },
      './SongCredits': { SongCredits: () => null },
      'lucide-react': { ListMusic: () => null },
    },
  },
)
const tracks = Array.from({ length: 2500 }, (_, i) => ({
  id: 'local-' + i,
  title: '样本' + i,
  artist: '测试',
  origin: 'local',
}))
const order = tracks.map((t) => t.id)
order.splice(102, 0, order[0])
const navigable = new Set(order)
navigable.delete(order[1])
const played = []
const render = () =>
  ui.render(ui.exports.PlaybackQueue, {
    active: tracks[0],
    order,
    index: 0,
    tracks: new Map(tracks.map((t) => [t.id, t])),
    navigable,
    play: (...args) => played.push(args),
  })
const toggle = (open) =>
  nodes(render())
    .find((n) => n.props.onOpenChange)
    .props.onOpenChange(null, { open })
toggle(true)
const first = render()
const count = (tree) => nodes(find(tree, 'ol')?.children).filter((n) => n.props.song).length
assert.equal(count(first), 100, '长队列首屏不应挂载全部待播项')
const html = renderToStaticMarkup(first)
assert.equal((html.match(/<li>/g) ?? []).length, 101)
assert.ok(html.includes('<strong>样本101</strong>') && !html.includes('<strong>样本1</strong>'))
const more = nodes(first).find((n) => n.props.children === '显示更多')
more.props.onClick()
const page = render()
assert.equal(count(page), 200)
const repeated = nodes(find(page, 'ol').children)[100]
repeated.props.play()
assert.deepEqual(played, [[order[0], 1]])
nodes(page)
  .find((n) => n.props.onScroll)
  .props.onScroll({ currentTarget: { scrollHeight: 5000, scrollTop: 4500, clientHeight: 400 } })
assert.equal(count(render()), 300)
repeated.props.close()
toggle(true)
assert.equal(count(render()), 100, '从歌曲信息入口关闭后重新打开应重置分页')
toggle(false)
toggle(true)
assert.equal(count(render()), 100)
ui.close()
console.log('PASS React 渲染 2500 首队列，首批 100、追加到 200、跳过不可用、重复项位置与重开复位')
