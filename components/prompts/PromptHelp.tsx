import { Button } from '@fluentui/react-components'
import { ArrowLeft, ChevronRight, CircleHelp, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'

const topics = [
  {
    question: '怎样让提示词库跟随磁盘目录？',
    steps: [
      '在齿轮设置的「目录」中点「设置默认目录」，选择存放提示词的文件夹。下次打开时仍会使用它。',
      '在「全部文件」下拉框选择真实子文件夹。点旁边的「＋」创建文件夹，资源管理器中也会出现。',
      '打开提示词，在「更多」中选择目标文件夹。原文和配套 HTML 会一起移动。在资源管理器里新建、改名或移动文件，库中的列表也会更新。',
    ],
  },
  {
    question: '第一次生成的可视化存在哪里？',
    steps: [
      '打开提示词，点「可视化」。首次生成会使用组件设置中选定的模型；如提示配置连接，可从提示进入「API 与模型」。',
      '生成完成后，系统浏览器会打开 Archify 阅读页。HTML 保存在原文所在文件夹；已有同名文件时会另取文件名。只读 Skill 的阅读页保存在组件缓存中。',
    ],
  },
  {
    question: '怎样重看旧图，或按新原文更新？',
    steps: [
      '再次点「可视化」会直接打开已生成的 HTML，不消耗模型额度。',
      '保存原文改动后，详情会显示「原文已更新」。点「可视化」仍能看旧图，点「更新可视化」才会按新原文生成。更新失败时旧图仍可打开。',
    ],
  },
]

export function PromptHelp() {
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const questions = useRef<(HTMLElement | null)[]>([])
  const back = useRef<HTMLButtonElement>(null)
  const lastTopic = useRef(0)
  const [topic, select] = useState<number | null>(null)
  useLayoutEffect(() => {
    if (!dialog.current?.open) return
    if (topic === null) questions.current[lastTopic.current]?.focus()
    else back.current?.focus()
  }, [topic])
  const current = topic === null ? null : topics[topic]
  return (
    <>
      <Button
        ref={trigger}
        type="button"
        size="small"
        appearance="subtle"
        icon={<CircleHelp size={17} />}
        aria-label="提示词库帮助"
        title="提示词库帮助"
        aria-haspopup="dialog"
        onClick={() => {
          dialog.current?.showModal()
          questions.current[0]?.focus()
        }}
      />
      <dialog
        ref={dialog}
        className="prompt-help"
        aria-label="提示词库帮助"
        onClose={() => {
          lastTopic.current = 0
          select(null)
          trigger.current?.focus({ preventScroll: true })
        }}
      >
        <div className="prompt-help-heading">
          {current && (
            <Button
              ref={back}
              appearance="subtle"
              title="返回帮助目录"
              aria-label="返回帮助目录"
              icon={<ArrowLeft size={17} />}
              onClick={() => select(null)}
            />
          )}
          <h2>{current ? current.question : '提示词库帮助'}</h2>
          <Button
            appearance="subtle"
            icon={<X size={17} />}
            title="关闭帮助"
            aria-label="关闭帮助"
            onClick={() => dialog.current?.close()}
          />
        </div>
        {current ? (
          <ol>
            {current.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        ) : (
          <div className="prompt-help-topics">
            {topics.map(({ question }, index) => (
              <Button
                key={question}
                appearance="subtle"
                ref={(el) => {
                  questions.current[index] = el
                }}
                icon={<ChevronRight size={15} />}
                iconPosition="after"
                onClick={() => {
                  lastTopic.current = index
                  select(index)
                }}
              >
                {question}
              </Button>
            ))}
          </div>
        )}
      </dialog>
    </>
  )
}
