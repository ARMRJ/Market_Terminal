import { registerScreen, type ScreenProps } from '../registry'

/** Placeholder until phase 2 (one series end to end) and phase 3 (full G). */
function GraphScreen({ args }: ScreenProps) {
  return (
    <div className="relative flex h-full flex-col p-3">
      <div className="flex gap-2">
        {(args.length > 0 ? args : ['No series']).map((s) => (
          <span
            key={s}
            className="num rounded-sm border border-border bg-surface-2 px-1.5 py-0.5 text-2xs text-fg-muted"
          >
            {s}
          </span>
        ))}
      </div>
      <div
        className="mt-3 flex-1 rounded-sm border border-border"
        style={{
          backgroundImage:
            'linear-gradient(var(--color-border) 1px, transparent 1px), linear-gradient(90deg, var(--color-border) 1px, transparent 1px)',
          backgroundSize: '48px 48px',
          opacity: 0.5,
        }}
      />
      <p className="absolute inset-0 m-auto h-fit w-fit text-fg-subtle">
        Charting arrives in phase 2.
      </p>
    </div>
  )
}

registerScreen({
  mnemonic: 'G',
  title: 'Graph',
  description: 'Plot time series against each other',
  component: GraphScreen,
})
