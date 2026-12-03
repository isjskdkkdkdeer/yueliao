// AI Canvas icon runtime (aicanvas.me). Free under the AI Canvas Premium License; keep this notice.
import { Children, createElement, forwardRef, Fragment, isValidElement, type CSSProperties, type ReactNode, type SVGProps } from 'react'

export type IconNode = ReadonlyArray<readonly ['path' | 'circle', Readonly<Record<string, string>>]>

export type IconStyle = 'line' | 'duotone' | 'solid' | 'solid-duotone'

export type IconWeight = 'thin' | 'light' | 'regular' | 'bold' | 'extrabold'

// x1.01: Chrome draws a stroke of exactly one device pixel as broken dots.
const STROKE: Record<IconWeight, number> = { thin: 0.7575, light: 1.13625, regular: 1.515, bold: 1.89375, extrabold: 2.2725 }

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'ref' | 'strokeWidth'> {
  size?: number | string
  color?: string
  weight?: IconWeight
}

export interface IconProviderProps {
  weight?: IconWeight
  color?: string
  children: ReactNode
}

type ProviderStyle = CSSProperties & { '--aic-icon-stroke'?: number }

// Sets --aic-icon-stroke; icons read it, so no context is needed.
export function IconProvider({ weight, color, children }: IconProviderProps) {
  const style: ProviderStyle = { display: 'contents' }
  if (weight !== undefined) style['--aic-icon-stroke'] = STROKE[weight]
  if (color !== undefined) style.color = color
  return createElement('span', { style }, children)
}

const pascal = (name: string) => name.split('-').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join('').replace(/^(\d)/, 'Icon$1')

const hasTitle = (nodes: ReactNode): boolean => Children.toArray(nodes).some((child) =>
  isValidElement<{ children?: ReactNode }>(child) && (child.type === 'title' || (child.type === Fragment && hasTitle(child.props.children))))

export function createIcon(name: string, iconStyle: IconStyle, node: IconNode) {
  const stroked = iconStyle === 'line' || iconStyle === 'duotone'
  const Icon = forwardRef<SVGSVGElement, IconProps>(function Icon(props, ref) {
    const {
      size = 24,
      color = 'currentColor',
      weight,
      className,
      children,
      style,
      ...rest
    } = props
    const titled = hasTitle(children)
    const labelled = titled || rest['aria-label'] != null || rest['aria-labelledby'] != null || rest.role != null
    return createElement(
      'svg',
      {
        ref,
        xmlns: 'http://www.w3.org/2000/svg',
        // Attributes, not style, so a sizing class like size-4 still wins.
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        color,
        stroke: 'currentColor',
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        className: ['aic-icon', 'aic-icon-' + name, iconStyle !== 'line' && 'aic-icon-' + iconStyle, className].filter(Boolean).join(' '),
        style: stroked ? { ...style, strokeWidth: (weight && STROKE[weight]) || 'var(--aic-icon-stroke, 1.515)' } : style,
        ...(labelled ? (titled && rest.role == null ? { role: 'img' } : {}) : { 'aria-hidden': true }),
        ...rest,
      },
      ...node.map(([tag, attrs], index) => createElement(tag, { key: index, ...attrs })),
      children,
    )
  })
  Icon.displayName = pascal(name) + (iconStyle === 'line' ? '' : pascal(iconStyle))
  return Icon
}
