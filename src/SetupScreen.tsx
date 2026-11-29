import { useState } from 'react'
import schema from '../supabase/schema.sql?raw'

export function SetupScreen({ update = false, onRetry }: { update?: boolean; onRetry: () => void }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="center">
      <div className="panel">
        <h1>{update ? 'Database update needed' : 'One-time database setup'}</h1>
        <p>
          {update ? (
            <>The app has new features (weeklies, archive, air dates) that need a few new columns. Your saved anime are kept. </>
          ) : (
            <>Connected to Supabase, but the <code>anime_watchlist</code> table doesn't exist yet. </>
          )}
          Open your project's <strong>SQL Editor</strong>, paste this, and click <strong>Run</strong>:
        </p>
        <pre className="sql">{schema}</pre>
        <div className="form-actions">
          <button
            className="btn ghost"
            onClick={async () => {
              await navigator.clipboard.writeText(schema)
              setCopied(true)
            }}
          >
            {copied ? 'Copied ✓' : 'Copy SQL'}
          </button>
          <button className="btn primary" onClick={onRetry}>
            I ran it — continue
          </button>
        </div>
      </div>
    </div>
  )
}
