import { useCallback, useEffect, useRef, useState } from 'react'
export function useMissingLyrics(enabled: boolean) {
  const [ids, setIds] = useState<Set<string>>()
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState('')
  const generation = useRef(0)
  const clear = useCallback(() => {
    generation.current++
    setIds(undefined)
    setChecking(false)
    setError('')
  }, [])
  useEffect(() => {
    if (!enabled) clear()
    return () => {
      generation.current++
    }
  }, [enabled, clear])
  async function scan(keys: string[]) {
    const run = ++generation.current
    setChecking(true)
    setError('')
    const next = new Set<string>()
    try {
      for (let i = 0; i < keys.length; i += 128) {
        const subset = await window.music.missingLyrics(keys.slice(i, i + 128))
        if (run !== generation.current) return
        for (const id of subset) next.add(id)
      }
      if (run === generation.current) setIds(next)
    } catch {
      if (run === generation.current) setError('无法检查本地歌词，请重试')
    } finally {
      if (run === generation.current) setChecking(false)
    }
  }
  async function repair(keys: string[]) {
    const run = generation.current
    const reports: { id: string; status: string }[] = []
    for (let i = 0; i < keys.length; i += 32) {
      const slice = keys.slice(i, i + 32)
      const missing = await window.music.missingLyrics(slice)
      if (run !== generation.current) break
      const results = missing.length ? await window.music.repairLyrics(missing) : []
      reports.push(...results)
      for (const id of slice) if (!missing.includes(id)) reports.push({ id, status: '已跳过' })
      if (run !== generation.current) break
      const remaining = new Set(await window.music.missingLyrics(slice))
      if (run !== generation.current) break
      setIds((prev) => {
        if (!prev) return prev
        const next = new Set(prev)
        for (const id of slice) if (!remaining.has(id)) next.delete(id)
        return next
      })
    }
    return reports
  }
  return { ids: enabled ? ids : undefined, checking, error, clear, scan, repair }
}
