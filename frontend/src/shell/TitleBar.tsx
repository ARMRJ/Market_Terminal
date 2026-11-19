import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import { restrictToHorizontalAxis, restrictToParentElement } from '@dnd-kit/modifiers'
import { horizontalListSortingStrategy, SortableContext, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Copy, Minus, Plus, Square, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { type NativeApi, nativeApi } from './bridge'
import { type Tab, tabLabel, useTabs } from './tabsStore'

/** pywebview turns elements with this class into window-drag handles in a frameless window. */
const DRAG_REGION = 'pywebview-drag-region'

function TabItem({ tab, active }: { tab: Tab; active: boolean }) {
  const { activate, closeTab, rename } = useTabs()
  const [editing, setEditing] = useState(false)
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tab.id,
  })
  const label = tabLabel(tab)

  return (
    <div
      ref={setNodeRef}
      title={label}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        'group relative flex h-[30px] min-w-[72px] max-w-[220px] flex-[0_1_220px] items-center gap-1 self-end rounded-t-md pr-1 pl-3',
        active ? 'bg-surface text-fg' : 'text-fg-muted hover:bg-surface/50 hover:text-fg',
        isDragging && 'z-10 opacity-90',
      )}
      onMouseDown={(e) => {
        if (e.button === 0) activate(tab.id)
      }}
      onAuxClick={(e) => {
        if (e.button === 1) closeTab(tab.id) // middle click, like Chrome
      }}
      onDoubleClick={() => setEditing(true)}
      {...attributes}
      {...listeners}
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
    >
      {active && <span className="absolute inset-x-3 top-0 h-px bg-accent" />}
      {editing ? (
        <input
          // biome-ignore lint/a11y/noAutofocus: renaming starts on purpose by double-click
          autoFocus
          defaultValue={label}
          className="min-w-0 flex-1 rounded-sm bg-surface-3 px-1 text-fg outline-none"
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') setEditing(false)
          }}
          onBlur={(e) => {
            if (editing) rename(tab.id, e.currentTarget.value)
            setEditing(false)
          }}
        />
      ) : (
        <span className="min-w-0 flex-1 truncate">{label}</span>
      )}
      <button
        type="button"
        aria-label={`Close ${label}`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          closeTab(tab.id)
        }}
        className={cn(
          'grid size-5 shrink-0 place-items-center rounded-sm text-fg-subtle hover:bg-surface-3 hover:text-fg',
          !active && 'opacity-0 group-hover:opacity-100',
        )}
      >
        <X size={12} />
      </button>
    </div>
  )
}

interface WindowControlsProps {
  api: NativeApi
  maximized: boolean
  onToggleMaximize(): void
}

function WindowControls({ api, maximized, onToggleMaximize }: WindowControlsProps) {
  const button =
    'grid h-full w-11 place-items-center text-fg-muted hover:bg-surface-3 hover:text-fg'
  return (
    <div className="flex h-full">
      <button type="button" aria-label="Minimize" className={button} onClick={() => api.minimize()}>
        <Minus size={14} />
      </button>
      <button
        type="button"
        aria-label={maximized ? 'Restore' : 'Maximize'}
        className={button}
        onClick={onToggleMaximize}
      >
        {maximized ? <Copy size={12} /> : <Square size={12} />}
      </button>
      <button
        type="button"
        aria-label="Close window"
        className={cn(button, 'hover:bg-down hover:text-white')}
        onClick={() => api.close()}
      >
        <X size={14} />
      </button>
    </div>
  )
}

export function TitleBar() {
  const { tabs, activeId, newTab, move } = useTabs()
  const [api, setApi] = useState<NativeApi | null>(null)
  const [maximized, setMaximized] = useState(false)
  // A small movement threshold so clicks still select tabs instead of starting a drag.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }))

  useEffect(() => {
    nativeApi().then(setApi)
  }, [])

  // The launcher returns the window's real state, so the icon stays right.
  const toggleMaximize = () => {
    api?.toggle_maximize().then(setMaximized)
  }

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (over && active.id !== over.id) move(String(active.id), String(over.id))
  }

  return (
    <header className="flex h-9 shrink-0 items-stretch border-b border-border bg-bg">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: mouse shortcut; the maximize button covers keyboard use */}
      <div
        className={cn(DRAG_REGION, 'flex w-14 shrink-0 items-center justify-center')}
        onDoubleClick={toggleMaximize}
      >
        <span className="num text-2xs font-semibold tracking-widest text-accent">MT</span>
      </div>
      <div role="tablist" className="flex min-w-0 items-end gap-px">
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={[restrictToHorizontalAxis, restrictToParentElement]}
          onDragEnd={onDragEnd}
        >
          <SortableContext items={tabs.map((t) => t.id)} strategy={horizontalListSortingStrategy}>
            {tabs.map((tab) => (
              <TabItem key={tab.id} tab={tab} active={tab.id === activeId} />
            ))}
          </SortableContext>
        </DndContext>
      </div>
      <button
        type="button"
        aria-label="New tab"
        title="New tab (Alt+T, or Ctrl+T in the desktop app)"
        onClick={newTab}
        className="mx-1 grid size-7 shrink-0 place-items-center self-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg"
      >
        <Plus size={15} />
      </button>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: mouse shortcut; the maximize button covers keyboard use */}
      <div className={cn(DRAG_REGION, 'flex-1')} onDoubleClick={toggleMaximize} />
      {api && <WindowControls api={api} maximized={maximized} onToggleMaximize={toggleMaximize} />}
    </header>
  )
}
