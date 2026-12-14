import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { apiClient } from "../lib/api";
import { useApp } from "../lib/app";
import { EmptyState, Panel, Pill, Spinner, StatusPill } from "../components/ui";
import type { Conversation, Project, ReferenceRecord, ResearchSource } from "../../shared/types";

export function ProjectsPage() {
  const { bootstrap, reload, toast } = useApp();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);

  async function create() {
    if (!name.trim()) return;
    setBusy(true);
    try {
      await apiClient.createProject({ name: name.trim(), description: description.trim() });
      setName("");
      setDescription("");
      await reload();
      toast("Project created", "ok");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not create project", "err");
    } finally {
      setBusy(false);
    }
  }

  async function createConversation(projectId: string) {
    try {
      const result = await apiClient.createConversation({ project_id: projectId, title: "New conversation" });
      await reload();
      window.location.href = "/c/" + result.conversation.id;
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not create conversation", "err");
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Projects</h1>
          <div className="page-sub">Each project keeps its own conversations, sources and reference library.</div>
        </div>
      </div>

      <Panel className="panel-pad">
        <div className="grid-2">
          <div>
            <label className="label">Project name</label>
            <input className="input" value={name} onChange={(event) => setName(event.target.value)} placeholder="Launch film direction" />
          </div>
          <div>
            <label className="label">Description</label>
            <input className="input" value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What this project is for" />
          </div>
        </div>
        <div style={{ marginTop: 12 }}>
          <button className="btn btn-primary" onClick={() => void create()} disabled={busy || !name.trim()}>
            {busy ? "Creating..." : "Create project"}
          </button>
        </div>
      </Panel>

      <div className="grid-2" style={{ marginTop: 16 }}>
        {(bootstrap?.projects ?? []).map((project: Project) => (
          <Panel key={project.id} className="panel-pad">
            <div className="between">
              <div>
                <div className="card-title">{project.name}</div>
                <div className="tiny muted">{project.description || "No description"}</div>
              </div>
              <Pill tone={project.status === "active" ? "ok" : "info"}>{project.status}</Pill>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <button className="btn btn-sm" onClick={() => void createConversation(project.id)}>
                New conversation
              </button>
              <a className="btn btn-sm btn-ghost" href={"/projects/" + project.id}>
                Open
              </a>
            </div>
          </Panel>
        ))}
      </div>
    </div>
  );
}

export function ProjectDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<{
    project: Project;
    conversations: Conversation[];
    references: ReferenceRecord[];
    sources: ResearchSource[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    apiClient
      .project(id)
      .then(setData)
      .catch((err: Error) => setError(err.message));
  }, [id]);

  if (error) return <div className="page"><EmptyState title="Project unavailable" body={error} /></div>;
  if (!data) return <div className="page"><Spinner label="Loading project" /></div>;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">{data.project.name}</h1>
          <div className="page-sub">{data.project.description || "No description"}</div>
        </div>
        <Pill tone={data.project.status === "active" ? "ok" : "info"}>{data.project.status}</Pill>
      </div>
      <div className="grid-2">
        <Panel className="panel-pad">
          <div className="card-title">Conversations</div>
          {data.conversations.length === 0 ? (
            <div className="small muted" style={{ marginTop: 8 }}>No conversations in this project yet.</div>
          ) : (
            <div className="stack small" style={{ marginTop: 8 }}>
              {data.conversations.map((conversation) => (
                <a key={conversation.id} className="between" href={"/c/" + conversation.id}>
                  <span>{conversation.title}</span>
                  <span className="tiny muted">{new Date(conversation.updated_at).toLocaleDateString()}</span>
                </a>
              ))}
            </div>
          )}
        </Panel>
        <Panel className="panel-pad">
          <div className="card-title">Research sources</div>
          {data.sources.length === 0 ? (
            <div className="small muted" style={{ marginTop: 8 }}>No sources captured yet.</div>
          ) : (
            <div className="stack small" style={{ marginTop: 8 }}>
              {data.sources.slice(0, 12).map((source) => (
                <div key={source.id} className="between">
                  <a href={source.url} target="_blank" rel="noreferrer">{source.title || source.domain}</a>
                  <StatusPill status={source.verification_status} />
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>
      <Panel className="panel-pad" style={{ marginTop: 16 }}>
        <div className="card-title">Visual references</div>
        {data.references.length === 0 ? (
          <div className="small muted" style={{ marginTop: 8 }}>No references saved yet.</div>
        ) : (
          <table className="table" style={{ marginTop: 10 }}>
            <thead><tr><th>Title</th><th>Domain</th><th>Category</th></tr></thead>
            <tbody>
              {data.references.map((reference) => (
                <tr key={reference.id}>
                  <td><a href={reference.source_url} target="_blank" rel="noreferrer">{reference.title}</a></td>
                  <td className="small muted">{reference.domain}</td>
                  <td className="small muted">{reference.category}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </div>
  );
}
