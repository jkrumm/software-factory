import { Link } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import { type Room, ROOMS } from '@/lib/rooms'

/** The top edge of a room: the names of all rooms, this one marked, and its sentence under them. */
export function RoomsEdge({ here, at }: { here: Room; at?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <nav aria-label="Rooms" className="flex flex-wrap gap-1">
        {ROOMS.map((room) => (
          <Tooltip key={room.id} label={room.sentence}>
            <Link
              to={room.to}
              {...(at ? { search: { at } as never } : {})}
              aria-current={room.id === here.id ? 'page' : undefined}
              className={cn(
                'inline-flex min-h-6 items-center rounded-md px-2 text-sm focus-ring pointer-coarse:min-h-11',
                room.id === here.id ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:bg-muted',
              )}
            >
              {room.name}
            </Link>
          </Tooltip>
        ))}
      </nav>
      <p className="text-sm text-muted-foreground">{here.sentence}</p>
    </div>
  )
}
