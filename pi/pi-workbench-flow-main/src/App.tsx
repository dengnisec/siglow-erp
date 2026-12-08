import { WorkbenchProvider } from './store/WorkbenchContext'
import { WorkbenchRoleProvider } from './context/WorkbenchRoleContext'
import { AppUpdateProvider } from './context/AppUpdateContext'
import { LoginGate } from './components/LoginGate'
import { PIWorkbench } from './pages/PIWorkbench'

function App() {
  return (
    <WorkbenchRoleProvider>
      <AppUpdateProvider>
        <LoginGate>
          <WorkbenchProvider>
            <PIWorkbench />
          </WorkbenchProvider>
        </LoginGate>
      </AppUpdateProvider>
    </WorkbenchRoleProvider>
  )
}

export default App
