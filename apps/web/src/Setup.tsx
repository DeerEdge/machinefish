import type { Accounts, MachineState } from '@machinefish/protocol'
import { AccountsList, type Run } from './Machines'
import m from './Machines.module.css'
import s from './Setup.module.css'

const INSTALL: Record<keyof Accounts, [name: string, url: string]> = {
  claude: ['Claude Code', 'https://code.claude.com/docs/en/setup'],
  codex: ['Codex', 'https://github.com/openai/codex'],
}

/** What an online machine lacks before tasks can run on it: Claude Code, which task chats run on by default,
 * installed and signed in; Codex, which runs OpenAI's and open models, is mentioned along with it. Nothing is
 * installed from here. */
export function Setup({ machines, onRun }: { machines: MachineState[]; onRun: Run }) {
  return machines
    .filter(x => x.online && x.accounts && (x.accounts.claude?.method ?? 'none') === 'none')
    .map(x => (
      <div key={x.id} className={s.setup}>
        <p className={s.title}>Set up {x.id} before tasks can run there</p>
        <AccountsList m={x} onRun={onRun} />
        {(Object.keys(INSTALL) as (keyof Accounts)[])
          .filter(cli => !x.accounts?.[cli])
          .map(cli => (
            <p key={cli} className={m.meta}>
              {INSTALL[cli][0]} isn&apos;t installed on {x.id}, or isn&apos;t on its agent&apos;s PATH.{' '}
              <a href={INSTALL[cli][1]} target="_blank" rel="noreferrer">
                How to install it
              </a>
            </p>
          ))}
      </div>
    ))
}
