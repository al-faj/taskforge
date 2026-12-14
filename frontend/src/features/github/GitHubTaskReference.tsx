import { useState } from 'react'

export default function GitHubTaskReference({
  taskId,
}: {
  taskId: string
}) {
  const [status, setStatus] = useState<
    'idle' | 'copied' | 'failed'
  >('idle')

  const reference = `[task:${taskId}]`

  async function copy() {
    try {
      await navigator.clipboard.writeText(reference)
      setStatus('copied')
    } catch {
      setStatus('failed')
    }
  }

  return (
    <section className="mt-4 rounded-xl border border-white/10 bg-white/[0.02] p-3">
      <p className="text-xs font-medium text-zinc-300">
        GitHub task reference
      </p>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input
          aria-label="GitHub task reference"
          readOnly
          value={reference}
          onFocus={(event) => event.currentTarget.select()}
          className="min-w-0 flex-1 rounded-lg border border-white/10 bg-transparent p-2 font-mono text-xs text-zinc-400"
        />

        <button
          type="button"
          onClick={() => void copy()}
          className="cursor-pointer rounded-lg border border-teal-500/20 bg-teal-500/10 px-3 py-2 text-xs text-teal-400 transition hover:bg-teal-500/20"
        >
          Copy reference
        </button>
      </div>

      <p className="mt-2 text-xs text-zinc-500">
        Include this reference in a commit message or pull request
        to associate development activity with this task.
      </p>

      {status === 'copied' && (
        <p role="status" className="mt-2 text-xs text-emerald-400">
          Reference copied.
        </p>
      )}

      {status === 'failed' && (
        <p role="alert" className="mt-2 text-xs text-amber-400">
          Clipboard unavailable. Select and copy the reference manually.
        </p>
      )}
    </section>
  )
}
