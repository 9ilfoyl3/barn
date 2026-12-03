import type { SVGProps } from 'react'

/**
 * The Barn eave-A mark from brand/source/barn-mark.svg. The crop keeps the
 * mark legible at avatar sizes while preserving the source geometry.
 */
export function BarnMark({
  className,
  size = 16,
  ...props
}: Omit<SVGProps<SVGSVGElement>, 'height' | 'width'> & { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      data-barn-mark="true"
      fill="none"
      height={size}
      viewBox="10 28 140 104"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      <path
        d="M18 119 33 105 80 29l47 76 15 14h-30L80 66l-32 53H18Z"
        fill="currentColor"
        transform="translate(0 6)"
      />
    </svg>
  )
}
