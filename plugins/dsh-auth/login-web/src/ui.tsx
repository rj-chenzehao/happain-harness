import type { ComponentProps } from 'react'

// Local shadcn-style primitives use CSS variables for their semantic tokens.
export function Card(props: ComponentProps<'section'>) {
  return <section className="card" {...props} />
}

export function Input(props: ComponentProps<'input'>) {
  return <input className="input" {...props} />
}

export function Button(props: ComponentProps<'button'>) {
  return <button className="button" {...props} />
}
