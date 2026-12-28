/** Small pieces shared by PORT's Performance and Risk pages. */
import type { ReactNode } from 'react'
import { type Benchmark, NO_BENCHMARK } from './performance'

export const tone = (v: number | null | undefined) =>
  v && v > 0 ? 'text-up' : v && v < 0 ? 'text-down' : 'text-fg'

export const th = 'px-2 py-1 text-right font-normal text-fg-subtle'
export const td = 'num px-2 py-0.5 text-right'
export const rowHead = 'px-3 py-0.5 text-left font-normal text-fg-muted whitespace-nowrap'

export function Section({
  title,
  note,
  children,
}: {
  title: string
  note?: string
  children: ReactNode
}) {
  return (
    <section className="min-w-0 shrink-0 border-b border-border py-1.5">
      <h3 className="px-3 pb-1 text-2xs text-fg">
        {title}
        {note && <span className="ml-2 text-fg-subtle">{note}</span>}
      </h3>
      <div className="overflow-x-auto">{children}</div>
    </section>
  )
}

export function BenchmarkSelect({
  list,
  value,
  onPick,
}: {
  list: Benchmark[]
  value: string | null
  onPick(name: string): void
}) {
  return (
    <label className="flex items-center gap-1 text-2xs text-fg-subtle">
      Benchmark
      <select
        value={value ?? NO_BENCHMARK}
        onChange={(e) => onPick(e.target.value)}
        onKeyDown={(e) => e.stopPropagation()}
        className="h-6 rounded-sm border border-border bg-surface-2 px-1 text-2xs text-fg"
      >
        <option value={NO_BENCHMARK}>None</option>
        {list.map((b) => (
          <option key={b.name} value={b.name}>
            {b.name}
          </option>
        ))}
      </select>
    </label>
  )
}
