import { useCallback } from 'react';
import { usePrefs } from '../settings';
export function useObservation() {
  const { client } = usePrefs();
  return useCallback(
    async <T,>(
      tool: string,
      args: Record<string, unknown> = {}
    ): Promise<T> => {
      const rec = await client.invokeTool(tool, args);
      if (!rec.ok) throw Error(rec.summary);
      return rec.data as T;
    },
    [client]
  );
}
export { exportArtifact as download } from '../api/exportArtifact';
export function Records({ rows }: { rows: Record<string, unknown>[] }) {
  const keys = Object.keys(rows[0] || {});
  return (
    <div className="record-grid">
      <table>
        <thead>
          <tr>
            {keys.map((k) => (
              <th key={k}>{k}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {keys.map((k) => (
                <td key={k}>
                  {typeof r[k] === 'object'
                    ? JSON.stringify(r[k])
                    : String(r[k] ?? '')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
