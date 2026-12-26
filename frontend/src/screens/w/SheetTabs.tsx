import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import { restrictToHorizontalAxis, restrictToParentElement } from '@dnd-kit/modifiers'
import {
  arrayMove,
  horizontalListSortingStrategy,
  SortableContext,
  useSortable,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Plus, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'

const CONFIRM_MS = 3_000

interface SheetTabProps {
  name: string
  active: boolean
  onSelect(): void
  /** False if the name can't be used. */
  onRename(name: string): boolean
  onDelete(): void
}

function SheetTab({ name, active, onSelect, onRename, onDelete }: SheetTabProps) {
  const [editing, setEditing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id: name })

  // Deleting can't be undone, so it takes a second click soon after the first.
  useEffect(() => {
    if (!confirming) return
    const timer = setTimeout(() => setConfirming(false), CONFIRM_MS)
    return () => clearTimeout(timer)
  }, [confirming])

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        'group flex h-6 shrink-0 items-center gap-1 border-t px-2 text-2xs',
        active
          ? 'border-accent bg-surface-3 text-fg'
          : 'border-transparent text-fg-muted hover:bg-surface-2 hover:text-fg',
      )}
      {...attributes}
      {...listeners}
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target === e.currentTarget) onSelect()
      }}
      onDoubleClick={() => setEditing(true)}
    >
      {editing ? (
        <input
          // biome-ignore lint/a11y/noAutofocus: renaming starts on purpose by double-click
          autoFocus
          defaultValue={name}
          maxLength={60}
          aria-label="Sheet name"
          className="field h-5 w-28 px-1"
          onFocus={(e) => e.target.select()}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Escape') setEditing(false)
            else if (e.key === 'Enter' && onRename(e.currentTarget.value)) setEditing(false)
          }}
          onBlur={(e) => {
            onRename(e.target.value)
            setEditing(false)
          }}
        />
      ) : (
        <span className="max-w-40 truncate" title="Double-click to rename, drag to reorder">
          {name}
        </span>
      )}
      {active && !editing && (
        <button
          type="button"
          aria-label={confirming ? `Confirm deleting ${name}` : `Delete ${name}`}
          title={confirming ? 'Click again to delete this sheet for good' : 'Delete this sheet'}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            if (confirming) onDelete()
            else setConfirming(true)
          }}
          className={cn('rounded-sm', confirming ? 'text-down' : 'text-fg-subtle hover:text-fg')}
        >
          {confirming ? 'Delete?' : <X size={11} />}
        </button>
      )}
    </div>
  )
}

/** The sheets along the bottom, as in Excel. */
export function SheetTabs({
  names,
  current,
  onSelect,
  onAdd,
  onRename,
  onDelete,
  onReorder,
}: {
  names: string[]
  current: string | null
  onSelect(name: string): void
  onAdd(): void
  onRename(name: string, newName: string): boolean
  onDelete(name: string): void
  onReorder(names: string[]): void
}) {
  // A small movement threshold, so a click selects instead of starting a drag.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }))
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    onReorder(arrayMove(names, names.indexOf(String(active.id)), names.indexOf(String(over.id))))
  }

  return (
    <div className="flex shrink-0 items-center border-t border-border">
      <div role="tablist" aria-label="Sheets" className="flex min-w-0 overflow-x-auto">
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={[restrictToHorizontalAxis, restrictToParentElement]}
          onDragEnd={onDragEnd}
        >
          <SortableContext items={names} strategy={horizontalListSortingStrategy}>
            {names.map((name) => (
              <SheetTab
                key={name}
                name={name}
                active={name === current}
                onSelect={() => onSelect(name)}
                onRename={(next) => onRename(name, next)}
                onDelete={() => onDelete(name)}
              />
            ))}
          </SortableContext>
        </DndContext>
      </div>
      <button
        type="button"
        aria-label="New sheet"
        title="New sheet"
        onClick={onAdd}
        className="mx-1 grid size-5 shrink-0 place-items-center rounded-sm text-fg-muted hover:bg-surface-2 hover:text-fg"
      >
        <Plus size={12} />
      </button>
    </div>
  )
}
