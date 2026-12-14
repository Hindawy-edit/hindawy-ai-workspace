import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "./styles.css";
import { AppProvider, useApp } from "./lib/app";
import { LoginPage } from "./pages/Login";
import { Shell } from "./components/Shell";
import { WorkspacePage } from "./pages/Workspace";
import { ProjectsPage, ProjectDetailPage } from "./pages/Projects";
import { AgentsPage } from "./pages/Agents";
import { ModelsPage } from "./pages/Models";
import { ModelTeamPage } from "./pages/ModelTeam";
import { WorkflowsPage } from "./pages/Workflows";
import { ResearchPage, ReferencesPage, FilesPage, UsagePage, SettingsPage } from "./pages/Library";

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1, staleTime: 10000 } },
});

function Gate() {
  const { authRequired, loading } = useApp();
  if (authRequired) return <LoginPage />;
  if (loading) return <div className="login-wrap"><p className="muted">Loading workspace...</p></div>;
  return (
    <BrowserRouter>
      <Shell>
        <Routes>
          <Route path="/" element={<WorkspacePage />} />
          <Route path="/c/:conversationId" element={<WorkspacePage />} />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/projects/:id" element={<ProjectDetailPage />} />
          <Route path="/agents" element={<AgentsPage />} />
          <Route path="/models" element={<ModelsPage />} />
          <Route path="/model-team" element={<ModelTeamPage />} />
          <Route path="/workflows" element={<WorkflowsPage />} />
          <Route path="/research" element={<ResearchPage />} />
          <Route path="/references" element={<ReferencesPage />} />
          <Route path="/files" element={<FilesPage />} />
          <Route path="/usage" element={<UsagePage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<WorkspacePage />} />
        </Routes>
      </Shell>
    </BrowserRouter>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AppProvider>
        <Gate />
      </AppProvider>
    </QueryClientProvider>
  </StrictMode>,
);
