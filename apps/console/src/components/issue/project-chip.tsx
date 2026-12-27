import { Link } from '@tanstack/react-router'

/** The project as a chip that opens its page. */
export function ProjectChip({ name }: { name: string }) {
  return (
    <Link
      to="/projects/$name"
      params={{ name }}
      className="inline-flex h-6 pointer-coarse:h-11 pointer-coarse:min-w-11 pointer-coarse:justify-center items-center rounded-md bg-muted px-1.5 text-xs font-medium text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {name}
    </Link>
  )
}
