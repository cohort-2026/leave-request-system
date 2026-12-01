import { CalendarDays } from 'lucide-react'

type BrandPreviewProps = {
  companyName: string
  slogan: string
  primary: string
  logoUrl?: string | null
}

export function BrandPreview({
  companyName,
  slogan,
  primary,
  logoUrl,
}: BrandPreviewProps) {
  const name = companyName.trim() || 'Your company'

  return (
    <div
      className="overflow-hidden rounded-xl border border-border bg-card text-foreground shadow-sm"
      style={{ ['--preview-primary' as string]: primary }}
    >
      <div
        className="flex items-center gap-2 border-b border-border px-3 py-2.5"
        style={{ borderColor: 'color-mix(in srgb, var(--preview-primary) 18%, var(--border))' }}
      >
        {logoUrl ? (
          <img
            src={logoUrl}
            alt=""
            className="size-8 rounded-lg bg-card object-contain"
          />
        ) : (
          <span
            className="flex size-8 items-center justify-center rounded-lg text-primary-foreground"
            style={{ background: primary }}
          >
            <CalendarDays aria-hidden="true" className="size-4" />
          </span>
        )}
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-foreground">{name}</p>
          <p className="truncate text-xs text-muted-foreground">
            {slogan.trim() || 'Leave that is easy to follow'}
          </p>
        </div>
      </div>
      <div className="grid gap-3 p-3">
        <div className="rounded-lg bg-background p-3 text-foreground">
          <p className="text-xs text-muted-foreground">Home preview</p>
          <p className="mt-1 font-medium text-foreground">Welcome back</p>
          <button
            type="button"
            data-slot="button"
            className="mt-3 rounded-lg border-transparent px-3 py-1.5 text-xs font-medium text-primary-foreground"
            style={{ background: primary, color: 'var(--primary-foreground)' }}
          >
            Request leave
          </button>
        </div>
      </div>
    </div>
  )
}
