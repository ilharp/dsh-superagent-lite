/**
 * Test-only replacement for the shipped UI primitives client bundle, which
 * registers through the browser module loader and cannot be imported directly
 * by Vitest. The stub keeps the handful of components this package's page
 * renders.
 */
import type { ReactNode } from 'react'

interface ButtonProps {
  readonly children?: ReactNode
  readonly disabled?: boolean
  readonly onClick?: () => void
}

export function Button({ children, disabled, onClick }: ButtonProps) {
  return (
    <button type="button" disabled={disabled} onClick={onClick}>
      {children}
    </button>
  )
}

export function Tag({
  children,
  tone,
}: {
  readonly children?: ReactNode
  readonly tone?: string
}) {
  return <span data-tone={tone}>{children}</span>
}

export function IconRefreshOutlineRegular({
  size,
}: {
  readonly size?: number
}) {
  return <span data-icon="refresh" data-size={size} />
}

export function IconHubOutlineRegular({ size }: { readonly size?: number }) {
  return <span data-icon="hub" data-size={size} />
}
