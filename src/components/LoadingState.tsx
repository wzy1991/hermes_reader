/** Shared, accessible feedback while local books or reader content are loading. */
export default function LoadingState({ label, error, onRetry, shelf = false }: {
  label: string
  error?: string | null
  onRetry?: () => void
  shelf?: boolean
}) {
  return (
    <div className="mx-auto w-full max-w-5xl p-8" aria-busy={!error}>
      <div role={error ? 'alert' : 'status'} className="mb-8 flex flex-wrap items-center justify-center gap-3 text-sm text-ink-2">
        {!error && <span aria-hidden="true" className="size-4 rounded-full border-2 border-line border-t-accent motion-safe:animate-spin" />}
        <span>{error || label}</span>
        {onRetry && <button onClick={onRetry} className="rounded-lg border border-line bg-surface px-4 py-2 text-accent hover:bg-muted">重试</button>}
      </div>
      {!error && <div aria-hidden="true" className={shelf ? 'grid grid-cols-2 gap-6 sm:grid-cols-3 lg:grid-cols-4' : 'mx-auto max-w-2xl space-y-5'}>
        {Array.from({ length: shelf ? 8 : 9 }, (_, i) => (
          <div key={i} className={`rounded-lg bg-ink/10 motion-safe:animate-pulse ${shelf ? 'aspect-[3/4]' : i % 3 === 2 ? 'h-3 w-2/3' : 'h-3 w-full'}`} />
        ))}
      </div>}
    </div>
  )
}
