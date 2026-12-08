import { type RouteConfig, index, route } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("admin", "routes/admin.tsx"),
  route("admin/login", "routes/admin-login.tsx"),
  route("admin/preview/:id", "routes/admin-preview.tsx"),
  route("writing/:slug", "routes/writing-post.tsx"),
  route("work", "routes/work.tsx"),
  route("work/lead-truth-engine", "routes/case-study-lead-truth-engine.ts"),
  route("work/:slug", "routes/case-study.tsx"),
  route("reading", "routes/reading.tsx"),
  route("blog", "routes/blog.tsx"), // redirects to /reading
  // route("photos", "routes/photos.tsx"),
  route("connect", "routes/connect.tsx"),
  route("now", "routes/now.tsx"),
  route("agent", "routes/agent.tsx"),
  route("resume", "routes/resume.tsx"),
  route("resume.pdf", "routes/resume-pdf.ts"),
  route("api/chat", "routes/api.chat.ts"),
  route("api/agent-event", "routes/api.agent-event.ts"),
  route("playground", "routes/playground.tsx"),
] satisfies RouteConfig;
