import { type AccountCommand, DEFAULT_FOLDER, type MachineState } from '@machinefish/protocol'
import { SquareTerminal } from 'lucide-react'
import { usePeers } from './AddMachine'
import d from './Dialog.module.css'
import { hub, network } from './hub'
import s from './MachinePanel.module.css'
import { AccountsList, MachineCard } from './Machines'
import { NewTask, type Props as StartProps } from './NewTask'

const cx = (...names: (string | false)[]) => names.filter(Boolean).join(' ')

/** A machine's block: a terminal or chat to start there, how it's connected, its default folder and accounts, and its
 * live stats. Another hub's view shows only the stats, since that hub takes no changes from it. `onRun`: opens a
 * terminal on it, running `command` instead of a shell. */
export function MachinePanel({
  m,
  start,
  onRun,
}: {
  m: MachineState
  start: StartProps
  onRun: (command?: AccountCommand) => void
}) {
  const { peers } = usePeers()
  if (network) return <MachineCard m={m} />
  const peer = peers.find(p => p.key === m.peer)
  const { settings } = start
  // As Settings saves it; the other machines keep theirs.
  function saveFolder(form: FormData) {
    const folder = String(form.get('folder')).trim()
    const folders = { ...settings.folders }
    if (folder) folders[m.id] = folder
    else delete folders[m.id]
    hub.send({ t: 'settings', settings: { ...settings, folders } })
  }
  return (
    <div className={s.panel}>
      {/* Disables both buttons while the machine is offline; New chat's dialog lives under the body. */}
      <fieldset className={s.actions} disabled={!m.online}>
        <button type="button" onClick={() => onRun()}>
          <SquareTerminal /> Open terminal
        </button>
        <NewTask machine={m.id} {...start}>
          New chat
        </NewTask>
      </fieldset>
      <p className={s.connection}>
        {m.peer ? (
          <>
            Shared by {peer?.name ?? 'a paired computer'}
            {peer && (
              <button type="button" onClick={() => hub.send({ t: 'peer', key: peer.key })}>
                Revoke
              </button>
            )}
          </>
        ) : m.remote ? (
          "Joined from another computer with this hub's token"
        ) : (
          "This computer's own agent"
        )}
      </p>
      {/* Keyed by the saved folder so the field resets to it when it changes. */}
      <form key={settings.folders?.[m.id]} action={saveFolder} className={cx(d.form, s.folder)}>
        <label>
          Default folder
          <input name="folder" defaultValue={settings.folders?.[m.id]} placeholder={DEFAULT_FOLDER} />
        </label>
        <button type="submit">Save</button>
      </form>
      <AccountsList m={m} onRun={(_, command) => onRun(command)} />
      <MachineCard m={m} />
    </div>
  )
}
