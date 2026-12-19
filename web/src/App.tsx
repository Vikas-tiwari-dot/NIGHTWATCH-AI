import { useEffect, useState } from "react";
import "./App.css";

type Tab = "Overview" | "Agents" | "SonarCloud" | "Tirion Review" | "Run History";

function formatEvidenceDate(value: string | null, includeTime = false) {
  if (!value) return "Date unavailable";

  return new Date(value).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    ...(includeTime ? { hour: "2-digit", minute: "2-digit", hour12: true } : {}),
  });
}


const tabs: { name: Tab; icon: string }[] = [
  { name: "Overview", icon: "◫" },
  { name: "Agents", icon: "◈" },
  { name: "SonarCloud", icon: "⌁" },
  { name: "Tirion Review", icon: "⬡" },
  { name: "Run History", icon: "◷" },
];

function App() {
  const [activeTab, setActiveTab] = useState<Tab>("Overview");

    const [latestEvidenceAt, setLatestEvidenceAt] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    async function loadLatestEvidence() {
      try {
        const response = await fetch("/api/runs");
        if (!response.ok) throw new Error("Unable to load saved evidence");

        const data = await response.json() as { runs?: RunRecord[] };
        if (active) {
          setLatestEvidenceAt(
            data.runs?.[0]?.finishedAt ?? data.runs?.[0]?.startedAt ?? null
          );
        }
      } catch {
        if (active) setLatestEvidenceAt(null);
      }
    }

    void loadLatestEvidence();

    return () => {
      active = false;
    };
  }, []);

return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">N</div>
          <div>
            <h2>NIGHTWATCH<span>AI</span></h2>
            <small>ENGINEERING SECURITY</small>
          </div>
        </div>

        <div className="nav-label">WORKSPACE</div>
        <nav>
          {tabs.map((tab) => (
            <button
              key={tab.name}
              className={`nav-item ${activeTab === tab.name ? "active" : ""}`}
              onClick={() => setActiveTab(tab.name)}
            >
              <span className="nav-icon">{tab.icon}</span>
              {tab.name}
              {tab.name === "Tirion Review" && <span className="nav-dot" />}
            </button>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <div className="security-card">
            <div className="security-icon">⬡</div>
            <strong>Human-in-the-loop</strong>
            <p>Every proposed change requires explicit human approval.</p>
            <span className="safe-label">● PROTECTION ENABLED</span>
          </div>
          <div className="user-profile">
            <div className="avatar">TS</div>
            <div>
              <strong>Twin Sparks</strong>
              <small>Project workspace</small>
            </div>
            <span className="more">···</span>
          </div>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div className="breadcrumb">Workspace <span>/</span> {activeTab}</div>
          <div className="top-actions">
            <span className="environment"><i /> EVIDENCE MODE</span>
            <button className="icon-button" title="Notifications">♧</button>
            <div className="top-avatar">TS</div>
          </div>
        </header>

        <div className="page-content">
          <section className="welcome-row">
            <div>
              <div className="eyebrow"><span /> AUTONOMOUS ENGINEERING SECURITY</div>
              <h1>{activeTab === "Overview" ? "Security Command Center" : activeTab}</h1>
              <p>Monitor AI agents, code quality, independent reviews and approval safeguards.</p>
            </div>
            <div className="snapshot-tag">
              <span className="snapshot-dot" />
              SAVED EVIDENCE · {latestEvidenceAt ? formatEvidenceDate(latestEvidenceAt).toUpperCase() : 'NO SAVED EVIDENCE'}
            </div>
          </section>

          {activeTab === "Overview" && <Overview />}
          {activeTab === "Agents" && <Agents />}
          {activeTab === "SonarCloud" && <SonarCloud />}
          {activeTab === "Tirion Review" && <Tirion />}
          {activeTab === "Run History" && <RunHistory />}

          <footer>
            <span>◈ NIGHTWATCH AI <span className="muted">· Engineering Intelligence Platform</span></span>
            <span>READ-ONLY DASHBOARD <i /> HUMAN APPROVAL REQUIRED</span>
          </footer>
        </div>
      </main>
    </div>
  );
}

function Overview() {
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [apiError, setApiError] = useState("");

  useEffect(() => {
    let active = true;

    const loadRuns = async () => {
      try {
        const response = await fetch("/api/runs");
        if (!response.ok) throw new Error(`API returned ${response.status}`);

        const data = await response.json();

        if (active) {
          setRuns(Array.isArray(data.runs) ? data.runs : []);
          setApiError("");
        }
      } catch (error) {
        if (active) {
          setApiError(error instanceof Error ? error.message : "API unavailable");
        }
      }
    };

    loadRuns();
    const interval = window.setInterval(loadRuns, 10000);

    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, []);

  const latest = runs[0];
  const steps = latest?.steps ?? [];
  const verdict = latest?.tirionVerdict ?? "NOT RECORDED";
  const patchApplied = latest?.patchApplied ?? false;
  const issueCount = latest?.issueCount;

  const stepNames: Record<string, string> = {
    input: "Input",
    scanner: "Omega Scanner",
    fixer: "Omega Fixer",
    output: "Output",
  };

  const formatStepStatus = (status: string) =>
    status === "succeeded" ? "Completed" : "Rejected";

  return (
    <>
      <section className="metric-grid">
        <Metric
          icon="◈"
          label="OMEGA AGENTS"
          value={String(steps.filter(step => ["scanner", "fixer"].includes(step.nodeId)).length)}
          detail="Scanner + Fixer steps in latest run"
          color="purple"
        />
        <Metric
          icon="⌁"
          label="SONAR FINDINGS"
          value={issueCount == null ? "N/A" : String(issueCount)}
          detail={issueCount == null ? "Count unavailable in saved evidence" : "Latest recorded run"}
          color="orange"
        />
        <Metric
          icon="⬡"
          label="TIRION VERDICT"
          value={verdict}
          detail="Latest recorded independent review"
          color={verdict === "APPROVE" ? "green" : verdict === "REJECT" ? "red" : "orange"}
        />
        <Metric
          icon="⛨"
          label="PATCH STATUS"
          value={patchApplied ? "APPLIED" : "LOCKED"}
          detail={patchApplied ? "Evidence reports patch applied" : "No patch applied"}
          color="green"
        />
      </section>

      {apiError && (
        <div className="pipeline-note">
          <span>ⓘ</span> Dashboard API unavailable: {apiError}
        </div>
      )}

      <section className="section-grid">
        <div className="panel workflow-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">EXECUTION PIPELINE</span><h3>Agent workflow</h3></div>
            <span className="pill neutral">
              {latest ? latest.status.toUpperCase() : "NO DATA"}
            </span>
          </div>
          <div className="pipeline">
            {steps.length > 0 ? steps.map((step, index) => (
              <PipelineStep
                key={step.nodeId}
                number={String(index + 1).padStart(2, "0")}
                name={stepNames[step.nodeId] ?? step.nodeId}
                description={`Recorded status: ${step.status}`}
                status={formatStepStatus(step.status)}
              />
            )) : (
              <div className="pipeline-note">No workflow steps available.</div>
            )}
          </div>
          <div className="pipeline-note">
            <span>ⓘ</span>
            Automatically loaded from saved local evidence. This dashboard does not execute workflows.
          </div>
        </div>

        <div className="panel approval-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">SAFETY CONTROL</span><h3>Human approval gate</h3></div>
            <span className="shield">⬡</span>
          </div>
          <div className="lock-visual">⛨</div>
          <h2>Patch application locked</h2>
          <p>AI agents can analyze and propose changes. They cannot independently apply or merge patches.</p>
          <div className="safety-rows">
            <div><span>Human approval required</span><b className="green-text">YES</b></div>
            <div><span>Patch applied</span><b>{patchApplied ? "YES" : "NO"}</b></div>
            <div><span>Automatic merge</span><b>DISABLED</b></div>
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="panel-heading">
          <div>
            <span className="eyebrow">LATEST EXECUTION</span>
            <h3>Run evidence</h3>
          </div>
          <span className="pill neutral">
            {latest?.finishedAt ? formatEvidenceDate(latest.finishedAt) : "NO DATE"}
          </span>
        </div>
        <div className="run-info-grid">
          <Info label="Workflow status" value={latest?.status.toUpperCase() ?? "NO DATA"} />
          <Info label="Tirion verdict" value={verdict} red={verdict === "REJECT"} green={verdict === "APPROVE"} />
          <Info label="Run mode" value={latest?.mode.toUpperCase() ?? "N/A"} />
          <Info label="Patch applied" value={patchApplied ? "YES" : "NO"} />
        </div>
        <div className="run-id">
          {latest ? `runs/${latest.file}` : "No saved run evidence"}
        </div>
      </section>
    </>
  );
}

function Metric({ icon, label, value, detail, color }: {
  icon: string; label: string; value: string; detail: string; color: string;
}) {
  return (
    <div className="metric-card">
      <div className="metric-top"><span>{label}</span><span className={`metric-icon ${color}`}>{icon}</span></div>
      <div className={`metric-value ${color}`}>{value}</div>
      <div className="metric-detail">{detail}</div>
    </div>
  );
}

function PipelineStep({ number, name, description, status }: {
  number: string; name: string; description: string; status: string;
}) {
  return (
    <div className="pipeline-step">
      <div className="step-number">{number}</div>
      <div className="step-copy"><strong>{name}</strong><small>{description}</small></div>
      <span className={`pill ${status === "Rejected" ? "danger" : "success"}`}>{status}</span>
    </div>
  );
}

function Info({ label, value, green, red }: {
  label: string; value: string; green?: boolean; red?: boolean;
}) {
  return <div className="info-item"><small>{label}</small><strong className={green ? "green-text" : red ? "red-text" : ""}>{value}</strong></div>;
}


type EvidenceState<T> = {
  data: T | null;
  error: string;
};

function useEvidence<T>(endpoint: string) {
  const [state, setState] = useState<EvidenceState<T>>({
    data: null,
    error: ""
  });

  useEffect(() => {
    let active = true;

    const load = async () => {
      try {
        const response = await fetch(endpoint);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (active) setState({ data, error: "" });
      } catch (error) {
        if (active) {
          setState({
            data: null,
            error: error instanceof Error ? error.message : "Request failed"
          });
        }
      }
    };

    load();
    const timer = window.setInterval(load, 10000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [endpoint]);

  return state;
}

function EvidenceMessage({ loading, error }: {
  loading: boolean;
  error: string;
}) {
  if (loading) return <div className="pipeline-note">Loading saved evidence...</div>;
  if (error) return <div className="pipeline-note">Unable to load evidence: {error}</div>;
  return null;
}

function Agents() {
  const { data, error } = useEvidence<{
    runId: string;
    agents: { id: string; status: string; output: string | null }[];
  }>("/api/agents");

  return (
    <section className="section-grid">
      {["scanner", "fixer"].map((id) => {
        const agent = data?.agents?.find((item) => item.id === id);
        const isScanner = id === "scanner";

        return (
          <div className="panel" key={id}>
            <div className="panel-heading">
              <div>
                <span className="eyebrow">OMEGA AGENT {isScanner ? "01" : "02"}</span>
                <h3>{isScanner ? "Nightwatch Scanner" : "Nightwatch Fixer"}</h3>
              </div>
              <span className={`pill ${agent?.status === "succeeded" ? "success" : "warning"}`}>
                {(agent?.status ?? "NOT RECORDED").toUpperCase()}
              </span>
            </div>
            <div className={`agent-symbol ${isScanner ? "purple" : "orange"}`}>
              {isScanner ? "◈" : "⌘"}
            </div>
            <p className="description">
              {isScanner
                ? "Analyzes source code and correlates SonarQube findings."
                : "Proposes minimal code changes and unified diffs without applying them."}
            </p>
            <div className="safety-rows">
              <div><span>Agent ID</span><b>nightwatch-{id}</b></div>
              <div><span>Recorded status</span><b>{agent?.status?.toUpperCase() ?? "N/A"}</b></div>
              <div><span>Output available</span><b>{agent?.output ? "YES" : "NO"}</b></div>
            </div>
            <details>
              <summary>View actual agent output</summary>
              <pre className="evidence-output">{agent?.output ?? "No output recorded."}</pre>
            </details>
          </div>
        );
      })}
      <EvidenceMessage loading={!data && !error} error={error} />
    </section>
  );
}

function SonarCloud() {
  const { data, error } = useEvidence<{
    historical: boolean;
    issueCount: number | null;
    issues: {
      rule?: string;
      severity?: string;
      status?: string;
      message?: string;
      component?: string;
      line?: number;
      type?: string;
    }[];
  }>("/api/sonar");

  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">CODE QUALITY INTELLIGENCE</span>
          <h3>Recorded SonarCloud findings</h3>
        </div>
        <span className="pill warning">{data?.issueCount ?? "—"} ISSUES</span>
      </div>
      <EvidenceMessage loading={!data && !error} error={error} />
      {data?.issues.map((issue, index) => (
        <div className="issue-card" key={`${issue.rule}-${index}`}>
          <div className="issue-rule">{issue.rule ?? "Unknown rule"}</div>
          <h3>{issue.severity ?? "Unknown severity"} · {issue.status ?? "Unknown status"}</h3>
          <p>{issue.message ?? "No message recorded."}</p>
          <div className="issue-meta">
            <span>FILE</span><b>{issue.component ?? "N/A"}</b>
            <span>LINE</span><b>{issue.line ?? "N/A"}</b>
            <span>TYPE</span><b>{issue.type ?? "N/A"}</b>
          </div>
        </div>
      ))}
      {data?.historical && (
        <div className="pipeline-note">
          Historical saved evidence only. This is not a live SonarCloud scan.
        </div>
      )}
    </section>
  );
}

function Tirion() {
  const { data, error } = useEvidence<{
    verdict: string | null;
    findings: string[];
    falsePositives: string[];
    safetyConcerns: string[];
    recommendation: string | null;
    humanApprovalRequired: boolean;
    error: string | null;
    patchApplied: boolean;
  }>("/api/tirion");

  const rejected = data?.verdict === "REJECT";

  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">INDEPENDENT REVIEW AUDITOR</span>
          <h3>Tirion review record</h3>
        </div>
        <span className={`pill ${rejected ? "danger" : "warning"}`}>
          {data?.verdict ?? "LOADING"}
        </span>
      </div>
      <EvidenceMessage loading={!data && !error} error={error} />
      {data && (
        <>
          <div className="verdict-box">
            <div className="verdict-icon">!</div>
            <div>
              <h2>{data.verdict === "REJECT" ? "Proposal rejected" : `Review: ${data.verdict ?? "Unavailable"}`}</h2>
              <p>{data.recommendation ?? "No recommendation recorded."}</p>
            </div>
          </div>
          <div className="safety-rows">
            <div><span>Human approval required</span><b>{data.humanApprovalRequired ? "YES" : "NO"}</b></div>
            <div><span>Patch applied</span><b>{data.patchApplied ? "YES" : "NO"}</b></div>
            <div><span>False positives</span><b>{data.falsePositives.length}</b></div>
          </div>
          <h3>Findings</h3>
          <ul>{data.findings.map((item, i) => <li key={i}>{item}</li>)}</ul>
          <h3>Safety concerns</h3>
          <ul>{data.safetyConcerns.map((item, i) => <li key={i}>{item}</li>)}</ul>
          <h3>False positives</h3>
          <ul>{data.falsePositives.length
            ? data.falsePositives.map((item, i) => <li key={i}>{item}</li>)
            : <li>None recorded</li>}</ul>
          {data.error && <div className="pipeline-note">Review error: {data.error}</div>}
        </>
      )}
    </section>
  );
}

type RunRecord = {
  id: string;
  file: string;
  project: string;
  mode: string;
  startedAt: string | null;
  finishedAt: string | null;
  status: string;
  steps: { nodeId: string; status: string }[];
  tirionVerdict: string | null;
  approvalStatus: string | null;
  humanApprovalRequired: boolean;
  patchApplied: boolean;
  issueCount: number | null;
};

function RunHistory() {
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState("");

  useEffect(() => {
    let active = true;

    const loadRuns = async () => {
      try {
        const response = await fetch("/api/runs");
        if (!response.ok) {
          throw new Error(`API returned ${response.status}`);
        }

        const data = await response.json();

        if (active) {
          setRuns(Array.isArray(data.runs) ? data.runs : []);
          setApiError("");
          setLoading(false);
        }
      } catch (error) {
        if (active) {
          setApiError(error instanceof Error ? error.message : "Unable to load evidence");
          setLoading(false);
        }
      }
    };

    loadRuns();
    const interval = window.setInterval(loadRuns, 10000);

    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, []);

  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">EXECUTION ARCHIVE</span>
          <h3>Recorded runs</h3>
        </div>
        <span className="pill neutral">LOCAL EVIDENCE · READ ONLY</span>
      </div>

      {loading && <div className="pipeline-note">Loading saved run evidence...</div>}

      {apiError && (
        <div className="pipeline-note">
          <span>ⓘ</span> API unavailable: {apiError}. Check that the dashboard API is running.
        </div>
      )}

      {!loading && !apiError && runs.length === 0 && (
        <div className="pipeline-note">No saved workflow runs found.</div>
      )}

      {runs.map((run) => (
        <div className="history-row" key={run.id}>
          <div className="history-icon">◷</div>
          <div className="history-copy">
            <strong>Omega engineering workflow</strong>
            <small>
              {run.finishedAt
                ? formatEvidenceDate(run.finishedAt, true)
                : "Date unavailable"}
            </small>
            <code>{run.file}</code>
          </div>
          <div className="history-status">
            <span className={`pill ${run.status === "succeeded" ? "success" : "warning"}`}>
              {run.status.toUpperCase()}
            </span>
            {run.tirionVerdict && (
              <span className={`pill ${run.tirionVerdict === "APPROVE" ? "success" : "danger"}`}>
                TIRION {run.tirionVerdict}
              </span>
            )}
          </div>
        </div>
      ))}

      <div className="pipeline-note">
        <span>ⓘ</span> Automatically refreshed from local JSON evidence. Read-only; no workflow execution.
      </div>
    </section>
  );
}

export default App;
