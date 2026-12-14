import type { ReactNode } from 'react'
import './card.generated.css'

/**
 * Renders the shadcn/ui Card and CardContent slots used by the page.
 * @param props - Content inside the card.
 * @returns The card and its padded content.
 */
export function Card({ children }: { readonly children: ReactNode }) {
  return (
    <div
      data-slot="card"
      className="dshassets:flex dshassets:flex-col dshassets:gap-6 dshassets:rounded-xl dshassets:[border:0.5px_solid_var(--dsw-alias-border-l3)] dshassets:bg-card dshassets:py-6 dshassets:text-card-foreground"
    >
      <div data-slot="card-content" className="dshassets:px-6">{children}</div>
    </div>
  )
}
