"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import { Check, Clock3, Copy, Globe2, HeartPulse, KeyRound, RefreshCw, Rocket, Server, Timer, Webhook, Zap } from "lucide-react";

type Beat = { startedAt: string; lastTickAt: string; ticks: number; lastClaimed: number; totalClaimed: number; lastError: string | null };
type DriverState = "live" | "stale" | "never" | "off";
export type SchedulerInfo = {
  headline: "always-on" | "on-open" | "degraded";
  now: string;
  intervalSeconds: number;
  worker: { enabled: boolean; state: DriverState; beat: Beat | null };
  cron: { configured: boolean; state: DriverState; beat: Beat | null };
};

const ago = (iso: string, now: number) => {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ago`;
  return `${Math.floor(s / 86400)}d ago`;
};
const upFor = (iso: string, now: number) => {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  return `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h`;
};

function Snippet({ title, hint, code }: { title: string; hint?: string; code: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 1600); return () => clearTimeout(t); }, [done]);
  return <div className="ao-snippet">
    <div className="ao-snippet-head"><b>{title}</b>{hint && <span>{hint}</span>}
      <button type="button" className="ghost" onClick={async () => { try { await navigator.clipboard?.writeText(code); setDone(true); } catch { setDone(false); } }}>{done ? <><Check size={13} />Copied</> : <><Copy size={13} />Copy</>}</button>
    </div>
    <pre><code>{code}</code></pre>
  </div>;
}

const STATE_COPY: Record<DriverState, { label: string; tone: string }> = {
  live: { label: "live", tone: "ran" }, stale: { label: "stopped ticking", tone: "fault" }, never: { label: "waiting for first tick", tone: "waiting" }, off: { label: "not in use", tone: "idle" },
};

const PRESETS: { label: string; hint: string; schedule: string }[] = [
  { label: "Morning briefing", hint: "Every day at 8:00 AM", schedule: "Every day at 8:00 AM" },
  { label: "Weekday stand-up", hint: "Weekdays at 9:30 AM", schedule: "Weekdays at 9:30 AM" },
  { label: "Monday planning", hint: "Every Monday at 9:00 AM", schedule: "Every Monday at 9:00 AM" },
  { label: "End-of-week recap", hint: "Every Friday at 4:00 PM", schedule: "Every Friday at 4:00 PM" },
  { label: "Every 6 hours", hint: "Four times a day, around the clock", schedule: "Every 6 hours" },
  { label: "Every 30 minutes", hint: "A frequent check (watch the budget)", schedule: "Every 30 minutes" },
];

type Guide = "vps" | "vercel" | "github" | "cron";

export function AlwaysOn({ info, origin, routineCount, enabledCount, canCreateRoutine, onPreset, onRefresh }: { info: SchedulerInfo; origin: string; routineCount: number; enabledCount: number; canCreateRoutine: boolean; onPreset: (schedule: string) => void; onRefresh: () => void }) {
  const [now, setNow] = useState(() => new Date(info.now).getTime());
  const [guide, setGuide] = useState<Guide>("vps");
  // The initial render already has the server timestamp; subsequent ticks come from the client clock.
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const host = origin || "https://your-app.example.com";
  const head = {
    "always-on": { title: "Always on", body: "A scheduler clock is ticking and can claim due routines while the app is closed. Check the queue and run history for execution results.", tone: "ran" },
    degraded: { title: "Was running, now silent", body: "A scheduler ticked before but has stopped. The server may have been restarted, put to sleep, or stopped.", tone: "fault" },
    "on-open": { title: "Runs only when opened", body: "No scheduler has ticked yet. Routines will only fire when you open the app until a worker or an outside clock is running.", tone: "waiting" },
  }[info.headline];
  const w = info.worker, c = info.cron;

  const guides: { id: Guide; label: string; icon: typeof Server }[] = [
    { id: "vps", label: "Server or Docker", icon: Server }, { id: "vercel", label: "Vercel", icon: Rocket },
    { id: "github", label: "GitHub Actions", icon: Webhook }, { id: "cron", label: "Any cron", icon: Timer },
  ];

  function moveGuide(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = guides.length - 1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? last
      : event.key === "ArrowRight" ? (index + 1) % guides.length
      : event.key === "ArrowLeft" ? (index + last) % guides.length : null;
    if (next === null) return;
    event.preventDefault();
    setGuide(guides[next].id);
    document.getElementById(`automation-guide-${guides[next].id}`)?.focus();
  }

  return <div className="ao">
    <section className={`ao-hero ${head.tone}`} aria-live="polite">
      <div className="ao-beacon" aria-hidden><i /><i /><i /><HeartPulse size={26} /></div>
      <div className="ao-hero-main">
        <h2>{head.title}</h2>
        <p>{head.body}</p>
        <div className="ao-hero-meta">
          <span><b>{enabledCount}</b> of {routineCount} routine{routineCount === 1 ? "" : "s"} armed</span>
          <span>checks every <b>{info.intervalSeconds}s</b></span>
        </div>
      </div>
      <button type="button" className="ghost" onClick={onRefresh}><RefreshCw size={14} />Refresh</button>
    </section>

    <div className="ao-grid">
      <section className="ao-card">
        <header><span className="ao-ico"><Zap size={16} /></span><div><h3>Built-in worker</h3><p>Loop inside the server process</p></div><span className={`chip ${STATE_COPY[w.state].tone}`}><i />{STATE_COPY[w.state].label}</span></header>
        {w.enabled && w.beat ? <dl>
          <div><dt>Last tick</dt><dd className="mono">{ago(w.beat.lastTickAt, now)}</dd></div>
          <div><dt>Up for</dt><dd className="mono">{upFor(w.beat.startedAt, now)}</dd></div>
          <div><dt>Ticks</dt><dd className="mono">{w.beat.ticks.toLocaleString()}</dd></div>
          <div><dt>Runs started</dt><dd className="mono">{w.beat.totalClaimed.toLocaleString()}</dd></div>
        </dl> : <p className="ao-note">{w.enabled ? "Starts with the server. No tick recorded yet — if this stays empty, the host is not keeping the process alive." : "Switched off with SCHEDULER_WORKER=off. Remove it to turn the loop back on."}</p>}
        {w.beat?.lastError && <p className="ao-error">Last error: {w.beat.lastError}</p>}
        <footer>Lives exactly as long as the server process. Free hosts that sleep stop it — pair it with an outside clock.</footer>
      </section>

      <section className="ao-card">
        <header><span className="ao-ico"><Globe2 size={16} /></span><div><h3>Outside clock</h3><p>Anything that can call <span className="mono">/api/cron</span></p></div><span className={`chip ${STATE_COPY[c.state].tone}`}><i />{c.configured ? STATE_COPY[c.state].label : "closed · no secret"}</span></header>
        {c.configured && c.beat ? <dl>
          <div><dt>Last call</dt><dd className="mono">{ago(c.beat.lastTickAt, now)}</dd></div>
          <div><dt>Calls</dt><dd className="mono">{c.beat.ticks.toLocaleString()}</dd></div>
          <div><dt>Runs started</dt><dd className="mono">{c.beat.totalClaimed.toLocaleString()}</dd></div>
        </dl> : <p className="ao-note">{c.configured ? "The endpoint is open to callers with the secret. Nothing has called it yet." : <>Closed until <span className="mono">CRON_SECRET</span> is set on the server. Generate one with <span className="mono">openssl rand -hex 32</span>.</>}</p>}
        <footer><KeyRound size={12} /> Needs the header <span className="mono">Authorization: Bearer $CRON_SECRET</span>. The secret never reaches this page.</footer>
      </section>
    </div>

    <section className="ao-section">
      <div className="ao-section-head"><Clock3 size={16} /><div><h3>Time triggers</h3><p>Pick a rhythm, then tell an agent what to do on it. Times use your workspace time zone.</p></div></div>
      <div className="ao-presets">{PRESETS.map(p => <button type="button" key={p.schedule} className="ao-preset" disabled={!canCreateRoutine} onClick={() => onPreset(p.schedule)}><b>{p.label}</b><span>{p.hint}</span></button>)}</div>
    </section>

    <section className="ao-section">
      <div className="ao-section-head"><Rocket size={16} /><div><h3>Keep it running 24/7</h3><p>The bot can only fire while something is awake. Choose where it lives.</p></div></div>
      <div className="ao-guide-tabs" role="tablist" aria-label="Deployment guide">{guides.map((g, index) => <button type="button" key={g.id} id={`automation-guide-${g.id}`} role="tab" aria-controls="automation-guide-content" aria-selected={guide === g.id} tabIndex={guide === g.id ? 0 : -1} className={guide === g.id ? "on" : ""} onClick={() => setGuide(g.id)} onKeyDown={e => moveGuide(e, index)}><g.icon size={14} />{g.label}</button>)}</div>
      <div id="automation-guide-content" role="tabpanel" aria-labelledby={`automation-guide-${guide}`} tabIndex={0}>

      {guide === "vps" && <div className="ao-guide">
        <p><b>Recommended for 24/7 work.</b> Run Botcrew on a private, always-on host. The built-in clock claims due routines; the separate durable queue worker is opt-in. Review pending jobs and retention before enabling it.</p>
        <p><b>New Docker installation.</b> Get the current <a href="https://github.com/AnshRoshan/Botcrew" target="_blank" rel="noreferrer">Botcrew repository</a> and follow the <a href="https://github.com/AnshRoshan/Botcrew/blob/main/docs/ALWAYS-ON.md" target="_blank" rel="noreferrer">24/7 deployment guide</a>. Use a dedicated Botcrew-owned PostgreSQL database, a unique database password, a private configuration and <a href="https://github.com/AnshRoshan/Botcrew/blob/main/docs/ATTACHMENT-STORAGE.md" target="_blank" rel="noreferrer">persistent attachment storage</a>. For a first local trial, use the <a href="https://github.com/AnshRoshan/Botcrew/blob/main/README.md#first-try-local-docker-demo" target="_blank" rel="noreferrer">loopback-only Docker demo</a> instead; it leaves the clock and queue worker off.</p>
        <p><b>Existing installation, PM2 or systemd.</b> Preserve the existing configuration; do not overwrite it. Follow the <a href="https://github.com/AnshRoshan/Botcrew/blob/main/docs/ALWAYS-ON.md" target="_blank" rel="noreferrer">backup-first schema and upgrade instructions</a> for your host. Stop app, clock and queue writers, back up the database and attachments, and keep the encryption key protected separately. Provision or review the actual schema and apply only the required, unapplied SQL after rehearsing on an isolated clone. Never push schema changes into an existing database or overwrite its live volume to recover.</p>
        <p className="ao-fine">Before public access, configure HTTPS and required sign-in (<code>REQUIRE_SIGNIN=1</code>) with your intended identity provider. Verify the release, recovery and staged access checks in the <a href="https://github.com/AnshRoshan/Botcrew/blob/main/docs/RELEASE-CHECKLIST.md" target="_blank" rel="noreferrer">release candidate checklist</a>. Do not expose an anonymous local demo to a network.</p>
      </div>}

      {guide === "vercel" && <div className="ao-guide">
        <p>Serverless hosts freeze between requests, so the built-in worker cannot run there. Use Vercel Cron to call <span className="mono">/api/cron</span> instead. Set <span className="mono">CRON_SECRET</span> in the project environment and Vercel sends it automatically.</p>
        <Snippet title="vercel.json" hint="every minute needs Pro; Hobby allows once a day" code={`{\n  "crons": [{ "path": "/api/cron", "schedule": "* * * * *" }]\n}`} />
        <p className="ao-fine">On Hobby, combine with the GitHub Actions clock for free sub-daily runs.</p>
      </div>}

      {guide === "github" && <div className="ao-guide">
        <p>Free, and works with any host. GitHub calls your server every five minutes (its minimum). Add repository secrets <span className="mono">ARO_URL</span> (<span className="mono">{host}</span>) and <span className="mono">CRON_SECRET</span>.</p>
        <Snippet title=".github/workflows/arova-cron.yml" hint="already in the repo" code={`name: arova-cron\non:\n  schedule: [{ cron: "*/5 * * * *" }]\n  workflow_dispatch:\njobs:\n  tick:\n    runs-on: ubuntu-latest\n    steps:\n      - run: curl -fsS -X POST "\${{ secrets.ARO_URL }}/api/cron" -H "Authorization: Bearer \${{ secrets.CRON_SECRET }}"`} />
      </div>}

      {guide === "cron" && <div className="ao-guide">
        <p>cron-job.org, UptimeRobot, a Cloudflare Worker, or your own crontab: anything that can make a request on a timetable.</p>
        <Snippet title="Try it from a terminal" hint="replace the secret" code={`curl -X POST ${host}/api/cron \\\n  -H "Authorization: Bearer $CRON_SECRET"`} />
        <Snippet title="crontab -e" hint="every minute" code={`* * * * * curl -fsS -X POST ${host}/api/cron -H "Authorization: Bearer $CRON_SECRET" >/dev/null`} />
        <p className="ao-fine">A successful call returns <span className="mono">{`{"ok":true,"claimed":N}`}</span> and this page flips to <b>Always on</b> within a minute.</p>
      </div>}
      </div>
    </section>
  </div>;
}
