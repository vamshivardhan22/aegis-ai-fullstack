import { ArrowRight, Bot, GitBranch, Lock, Shield, ShieldCheck, Sparkles, Upload } from "lucide-react";
import { Link } from "react-router-dom";

const stages = [
  { icon: Upload, title: "1. Bronze Upload & Profile", desc: "Upload any UTF-8 CSV (or 1-click sample) for instant schema inference, quality scoring, and SHA-256 verification." },
  { icon: Lock, title: "2. PII Shield & Masking", desc: "Full-dataset heuristic + regex scanning detects emails, phones, cards, and names and masks them before staging." },
  { icon: ShieldCheck, title: "3. LangGraph Approval Gate", desc: "Sensitive workflows pause at DB-persisted checkpoints until an authorized Data Engineer or Admin approves." },
  { icon: GitBranch, title: "4. Silver/Gold & Lineage", desc: "Approved outputs publish immutably with recursive upstream/downstream dataset-to-model impact tracking." },
  { icon: Sparkles, title: "5. Zero-Cost ML & SHAP", desc: "Train Random Forest baselines, inspect SHAP feature attributions, promote models, and export FastAPI + Docker ZIPs." },
  { icon: Bot, title: "6. 13 Governed Agents", desc: "Run Ingestion, Schema, Quality, PII, Cleaning, Features, Transform, ML, Explain, Deploy, Monitor, Drift, and Analytics." }
];

export default function Landing() {
  return (
    <div className="min-h-screen bg-aegis-bg text-aegis-text">
      <header className="border-b border-aegis-border bg-aegis-bg/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="rounded-card border border-aegis-border bg-gradient-to-br from-aegis-blue to-aegis-purple p-2">
              <Shield className="h-6 w-6 text-white" />
            </div>
            <div>
              <span className="bg-gradient-to-r from-aegis-blue to-aegis-purple bg-clip-text text-xl font-extrabold text-transparent">Aegis DataOps</span>
              <span className="ml-2 hidden rounded-full border border-aegis-green/30 bg-aegis-green/10 px-2.5 py-0.5 text-[11px] font-semibold text-aegis-green sm:inline-block">Zero-Cost v2.0</span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Link to="/login" className="ghost-button px-4 py-2 text-sm">Sign In</Link>
            <Link to="/signup" className="gradient-button px-4 py-2 text-sm">Get Started Free <ArrowRight className="h-4 w-4" /></Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-5 py-16">
        <section className="mx-auto max-w-3xl text-center">
          <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-aegis-blue/30 bg-aegis-blue/10 px-4 py-1.5 text-xs font-semibold text-aegis-blue">
            <Sparkles className="h-3.5 w-3.5" /> AI-Governed Autonomous Data Engineering Platform
          </div>
          <h1 className="text-4xl font-extrabold tracking-tight text-white sm:text-5xl">
            Automate Data Engineering &amp; MLOps{" "}
            <span className="bg-gradient-to-r from-aegis-blue to-aegis-purple bg-clip-text text-transparent">With Human Governance</span>
          </h1>
          <p className="mt-5 text-base leading-relaxed text-aegis-muted sm:text-lg">
            Upload raw CSVs, detect and mask PII automatically, pause at LangGraph approval gates, trace Bronze-to-Model lineage, and train/explain/package models — running at $0 cost with zero mandatory paid API keys.
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
            <Link to="/signup" className="gradient-button px-6 py-3 text-base">
              Launch Free Console <ArrowRight className="h-4 w-4" />
            </Link>
            <Link to="/login" className="ghost-button px-6 py-3 text-base">
              Sign In to Workspace
            </Link>
          </div>
        </section>

        <section className="mt-16 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          {stages.map((stage) => (
            <article key={stage.title} className="panel space-y-3 p-6">
              <div className="inline-flex rounded-card border border-aegis-border bg-aegis-bg p-3">
                <stage.icon className="h-5 w-5 text-aegis-blue" />
              </div>
              <h2 className="text-lg font-bold text-white">{stage.title}</h2>
              <p className="text-sm leading-relaxed text-aegis-muted">{stage.desc}</p>
            </article>
          ))}
        </section>
      </main>
    </div>
  );
}
