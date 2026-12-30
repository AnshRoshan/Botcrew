"use client";

import { useId, useState } from "react";
import styles from "./ModelProviderSetup.module.css";

type PublicProfile = { name: string; label: string; model: string; configured: boolean; builtIn: boolean };

export function ModelProviderSetup({ profiles, workspaceId }: { profiles: PublicProfile[]; workspaceId: string }) {
  const id = useId();
  const [host, setHost] = useState("compose");
  const [choice, setChoice] = useState("openai");
  const custom = profiles.filter(p => !p.builtIn);
  const selected = custom.find(p => choice === `profile:${p.name}`);
  const example = choice === "example" || (choice.startsWith("profile:") && !selected);
  const name = selected?.name ?? (example ? "my-endpoint" : choice);
  const prefix = name.toUpperCase().replace(/[^A-Z0-9]/g, "_");

  const configuredCount = profiles.filter(p => p.configured).length;
  return <section className={styles.setup} aria-labelledby={id + "-title"}>
    <div className={styles.heading}>
      <h2 id={id + "-title"}>Model providers</h2>
      {profiles.length > 0 && <span className={styles.count}>{configuredCount} of {profiles.length} configured</span>}
    </div>
    <p>{configuredCount > 0
      ? "Configured means the server has the required settings. It does not confirm a working connection."
      : "No model provider is configured. You can explore the workspace without one; connect a provider for model replies."}</p>
    {profiles.length > 0 && <ul className={styles.profiles} aria-label="Server model configuration">
      {profiles.map(p => <li key={p.name}>
        <span className={styles.identity}><strong>{p.label}</strong><span className={styles.model}>{p.model || "Model not set"}</span></span>
        <span className={styles.state}>{p.configured ? "Configured" : "Not configured"}</span>
      </li>)}
    </ul>}
    <details className={styles.guide}>
      <summary>How to connect a model provider</summary>
      <p>Choose a provider and installation to see instructions for your server. These choices do not change its configuration. Keep API keys on the host, never in chat.</p>
      <div className={styles.choices}>
        <div className="field"><label htmlFor={`${id}-provider`}>Provider</label>
          <select id={`${id}-provider`} value={example ? "example" : choice} onChange={e => setChoice(e.target.value)}>
            <option value="openai">OpenAI</option><option value="xai">Grok · xAI</option>
            {custom.map(p => <option key={p.name} value={`profile:${p.name}`}>{p.label}</option>)}
            <option value="example">Other compatible endpoint</option>
          </select>
        </div>
        <div className="field"><label htmlFor={`${id}-host`}>Installation</label>
          <select id={`${id}-host`} value={host} onChange={e => setHost(e.target.value)}>
            <option value="compose">Docker Compose quickstart</option><option value="node">Node.js server</option>
          </select>
        </div>
      </div>
      <ol className={styles.steps}>
        <li>{host === "compose" ? <>Edit the quickstart’s <code>.env</code> in the repository root.</> : <>Edit the server’s environment variables, or <code>.env.local</code> for local development.</>}{" "}
          {selected || example ? <>Include <code>{name}</code> in <code>PROVIDERS</code>{example ? " (an example profile name)" : ""} and set <code>{prefix}_BASE_URL</code>, <code>{prefix}_MODEL</code>, and <code>{prefix}_API_KEY</code>.</> : <>Set <code>{prefix}_API_KEY</code> to your provider key.</>}
        </li>
        <li>{host === "compose" ? "Recreate the app and any enabled worker with the same Compose project and files so they load the new values." : "Restart the app and any running worker so they load the new values."} Refresh this page.</li>
        <li>To check a real reply, choose the provider in an agent’s Settings under Chat model and send a short prompt. Your provider may charge for that call.</li>
      </ol>
    </details>
    <div className={styles.report}>
      <a href={`/api/usage/history?workspace=${encodeURIComponent(workspaceId)}`}>Download model usage (last 30 UTC days)</a>
      <p>JSON report of retained calls and token counts by provider, not billed cost.</p>
    </div>
  </section>;
}
