import { cn } from '@/lib/utils'

/** A row of toggle buttons for one choice (date range, mode, refresh interval...). */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly { value: T; label: string; title?: string; disabled?: boolean }[]
  value: T
  onChange(v: T): void
  label: string
}) {
  return (
    <fieldset aria-label={label} className="flex rounded-sm border border-border">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          disabled={o.disabled}
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            'num px-1.5 py-0.5 text-2xs text-fg-muted hover:text-fg disabled:opacity-40',
            o.value === value && 'bg-surface-3 text-fg',
          )}
        >
          {o.label}
        </button>
      ))}
    </fieldset>
  )
}
