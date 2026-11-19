import { CommandBar } from './shell/CommandBar'
import { StatusBar } from './shell/StatusBar'
import { TitleBar } from './shell/TitleBar'
import { useShortcuts } from './shell/useShortcuts'
import { Workspace } from './shell/Workspace'

export function App() {
  useShortcuts()
  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      <Workspace />
      <StatusBar />
      <CommandBar />
    </div>
  )
}
