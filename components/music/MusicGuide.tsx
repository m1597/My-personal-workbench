import { Button } from '@fluentui/react-components'
import { ArrowLeft, ChevronRight, CircleHelp, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import './guide.css'

const topics = [
  [
    '怎样让 AI 只参考我选的歌？',
    [
      '在「找歌 → AI 推荐」的「本次参考」中勾选文件夹、自建歌单或「我的收藏」。想只参考「日语歌」时，只勾这一项。',
      '查看「去重后」的曲数。同一首歌跨集合只计一次。允许使用参考后，歌曲首推、补推和公开歌单推荐都会沿用本次选择。',
    ],
  ],
  [
    '推荐权重怎样生效？',
    [
      '只填描述时，本次描述占 100%。只选有歌曲的参考时，所选参考占 100%，可以留空描述。',
      '两侧都有内容时，拖动权重条。例如本次描述 80%、所选参考 20%，表示优先考虑这次想听的内容。歌曲和公开歌单都沿用这个比例。',
    ],
  ],
  [
    '移动文件和加入歌单有什么区别？',
    [
      '要整理磁盘，在推荐、曲库文件夹或歌单中选中一首或多首本地歌曲，右键选「移动到文件夹」。音频和配套歌词会移到目标目录，原歌单仍可播放。',
      '要把同一首歌放进多个歌单，选「加入歌单」。歌单记录指向原文件，磁盘位置保持原样。',
    ],
  ],
  [
    '怎样按当前列表连续播放？',
    [
      '双击曲库或歌单中的歌曲即可按当前列表开始播放。单击选中歌曲，点击歌手或专辑名可查看详情。',
      '播放栏可切换顺序或随机播放，也可以回到上一首。播放后切换页面，队列继续播放。',
    ],
  ],
  [
    '推荐下载失败后怎么继续？',
    [
      '在「音乐设置 → 音乐源」从文件或链接导入可用来源，在下载设置中选择保存目录。',
      '生成后先试听和选择版本，点「下载所选」才会保存。打开下载任务可查看进度并仅重试失败项。换一批会保留已下载文件。',
    ],
  ],
] as const

export function MusicGuide({
  open,
  onOpen,
  onClose,
}: {
  open: boolean
  onOpen(): void
  onClose(): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const links = useRef<(HTMLElement | null)[]>([])
  const last = useRef(0)
  const [topic, setTopic] = useState<number | null>(null)
  useLayoutEffect(() => {
    if (!open) return
    if (!dialog.current?.open) dialog.current?.showModal()
    if (topic === null) links.current[last.current]?.focus()
    else heading.current?.focus()
  }, [open, topic])
  return (
    <span className="music-guide-trigger">
      <Button
        ref={trigger}
        appearance="subtle"
        size="small"
        aria-label="音乐帮助"
        title="音乐帮助"
        aria-haspopup="dialog"
        icon={<CircleHelp size={17} />}
        onClick={() => {
          last.current = 0
          setTopic(null)
          onOpen()
        }}
      />
      {open && (
        <dialog
          ref={dialog}
          className="music-help-dialog"
          aria-label="音乐帮助"
          onClose={() => {
            onClose()
            trigger.current?.focus()
          }}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <header>
            {topic !== null && (
              <Button
                appearance="subtle"
                aria-label="返回目录"
                title="返回目录"
                icon={<ArrowLeft size={17} />}
                onClick={() => setTopic(null)}
              />
            )}
            <h2 ref={heading} tabIndex={-1}>
              {topic === null ? '音乐帮助' : topics[topic][0]}
            </h2>
            <Button
              appearance="subtle"
              aria-label="关闭帮助"
              title="关闭帮助"
              icon={<X size={17} />}
              onClick={() => dialog.current?.close()}
            />
          </header>
          {topic === null ? (
            <div className="music-help-topics">
              {topics.map(([label], i) => (
                <Button
                  key={label}
                  ref={(el) => {
                    links.current[i] = el
                  }}
                  appearance="subtle"
                  icon={<ChevronRight size={15} />}
                  iconPosition="after"
                  onClick={() => {
                    last.current = i
                    setTopic(i)
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
          ) : (
            <ol>
              {topics[topic][1].map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ol>
          )}
        </dialog>
      )}
    </span>
  )
}
