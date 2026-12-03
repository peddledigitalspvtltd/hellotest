import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { chromium } from "playwright";
import Fastify from "fastify";
import { registerRecorderRoutes } from "../../dist/lib/recorder.js";
import { resolveTestEngineSharedSecret } from "../../dist/lib/testEngineSecurity.js";
const require = createRequire(import.meta.url);
const integrations = require("../../../../services/integration/backend/services/integration.service.js");
const projects = require("../../../../services/platform/backend/services/project.service.js");
const inspectionRoutes = require("../../../../services/agentic/backend/routes/repositoryInspection.routes.js");

test("real remote Chromium inspection streams through app proxy and closes its isolated context", { timeout: 60000 }, async t => {
  const previous = process.env.RECORDER_ALLOWED_PRIVATE_HOSTS;
  process.env.RECORDER_ALLOWED_PRIVATE_HOSTS = "127.0.0.1";
  t.after(() => { if (previous === undefined) delete process.env.RECORDER_ALLOWED_PRIVATE_HOSTS; else process.env.RECORDER_ALLOWED_PRIVATE_HOSTS = previous; });
  const engine = Fastify();
  const api = Fastify();
  engine.get("/target", async (_req, reply) => reply.type("text/html").send('<!doctype html><title>Inspect fixture</title><button id="save">Save fixture</button>'));
  await registerRecorderRoutes(engine);
  const engineUrl = await engine.listen({ host: "127.0.0.1", port: 0 });
  const integration = { id: "engine-1", type: "testengine", is_active: true, base_url: engineUrl, config: {} };
  t.mock.method(integrations, "getActiveIntegrationByTypeForProject", async () => integration);
  t.mock.method(integrations, "getIntegration", async () => integration);
  t.mock.method(projects, "getProject", async (id, user) => { assert.equal(id, "project-1"); assert.equal(user, "user-1"); return { id }; });
  api.decorate("authenticate", async req => { assert.equal(req.headers.authorization, "Bearer user-1"); req.user = { id: "user-1" }; req.authMethod = "session"; });
  api.decorate("requirePermission", () => async req => { await api.authenticate(req); });
  api.get("/harness", async (_req, reply) => reply.type("text/html").send('<!doctype html><title>Inspection host</title>'));
  await api.register(inspectionRoutes, { prefix: "/api" });
  const apiUrl = await api.listen({ host: "127.0.0.1", port: 0 });
  const browser = await chromium.launch({ headless: true });
  t.after(async () => { await browser.close(); await api.close(); await engine.close(); });
  const created = await fetch(`${apiUrl}/api/repository-inspection/sessions`, {
    method: "POST", headers: { authorization: "Bearer user-1", origin: apiUrl, "content-type": "application/json" },
    body: JSON.stringify({ project_id: "project-1", start_url: `${engineUrl}/target` })
  });
  const session = await created.json();
  assert.equal(created.status, 200, JSON.stringify(session));
  const liveUrl = `${apiUrl}/api${session.live_view_url}`;
  const statusUrl = new URL(`${apiUrl}/api${session.status_url}`);
  const operation = async (suffix, body) => {
    const url = new URL(statusUrl); url.pathname += suffix ? `/${suffix}` : "";
    const response = await fetch(url, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
    return { status: response.status, body: await response.json() };
  };
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", err => errors.push(err.message));
  await page.goto(`${apiUrl}/harness`);
  await page.evaluate(src => { const frame = document.createElement("iframe"); frame.src = src; frame.width = "960"; frame.height = "680"; document.body.append(frame); }, liveUrl);
  const frame = page.frameLocator("iframe");
  await frame.locator("#screen").waitFor();
  await page.waitForFunction(() => document.querySelector("iframe")?.contentDocument?.querySelector("#screen")?.width === 1365, { timeout: 15000 });
  assert.deepEqual(errors, []);
  const tabs = await operation("tabs");
  assert.equal(tabs.status, 200);
  assert.ok(tabs.body.tabs.some(tab => tab.url.endsWith("/target")));
  const checked = await operation("inspect/validate", { fields: [{ locator: "#save", name: "Save fixture" }] });
  assert.equal(checked.status, 200, JSON.stringify(checked.body));
  const unauthorized = await fetch(`${engineUrl}/api/v1/recorder/sessions/${session.id}/tabs`);
  assert.equal(unauthorized.status, 401, "Direct engine access cannot enumerate a protected browser");
  const stopped = await operation("stop", {});
  assert.equal(stopped.status, 200);
  assert.equal(stopped.body.status, "stopped");
});

test("remote browser proxy blocks redirect and WebSocket access to non-allowlisted private addresses", { timeout: 30000 }, async t => {
  const { createInspectionProxy } = await import("../../dist/lib/inspectionProxy.js");
  const http = await import("node:http");
  const previous = process.env.RECORDER_ALLOWED_PRIVATE_HOSTS;
  process.env.RECORDER_ALLOWED_PRIVATE_HOSTS = "localhost";
  t.after(() => { if (previous === undefined) delete process.env.RECORDER_ALLOWED_PRIVATE_HOSTS; else process.env.RECORDER_ALLOWED_PRIVATE_HOSTS = previous; });
  let privateHits = 0;
  let upgrades = 0;
  const site = http.createServer((request, reply) => {
    if (request.url === "/redirect") { reply.writeHead(302, { location: `http://127.0.0.1:${site.address().port}/private` }); reply.end(); }
    else if (request.url === "/private") { privateHits++; reply.end("Private content must not be reached"); }
    else { reply.writeHead(200, { "content-type": "text/html" }); reply.end("<!doctype html><title>Public fixture</title>"); }
  });
  site.on("upgrade", (_req, socket) => { upgrades++; socket.destroy(); });
  await new Promise(resolve => site.listen(0, "::", resolve));
  const port = site.address().port;
  const proxy = await createInspectionProxy();
  const browser = await chromium.launch({ headless: true, args: ["--disable-quic"], proxy: { server: proxy.server, bypass: "<-loopback>" } });
  t.after(async () => { await browser.close(); await proxy.close(); await new Promise(resolve => site.close(resolve)); });
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const response = await page.goto(`http://localhost:${port}/redirect`);
  assert.equal(response.status(), 403);
  assert.equal(privateHits, 0, "A browser redirect must never connect to a private destination");
  await page.goto(`http://localhost:${port}/`);
  const socketResult = await page.evaluate(port => new Promise(resolve => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    socket.onerror = () => resolve("blocked");
    socket.onopen = () => { socket.close(); resolve("opened"); };
    setTimeout(() => resolve("timeout"), 5000);
  }), port);
  assert.equal(socketResult, "blocked");
  assert.equal(upgrades, 0, "Private WebSocket upgrade must not reach the destination");
  const proxyUrl = new URL(proxy.server);
  const connectStatus = await new Promise((resolve, reject) => {
    const request = http.request({ hostname: proxyUrl.hostname, port: proxyUrl.port, method: "CONNECT", path: `127.0.0.1:${port}` });
    request.on("connect", (response, socket) => { resolve(response.statusCode); socket.destroy(); });
    request.on("error", reject); request.end();
  });
  assert.equal(connectStatus, 403, "TLS/WebSocket CONNECT tunnels must also enforce private-network policy");
});

for (const mode of ["remote", "local"]) test(`${mode} inspector keeps frame scope and the browser viewport while validating captures`, { timeout: 30_000 }, async t => {
  const previous = process.env.RECORDER_ALLOWED_PRIVATE_HOSTS;
  const previousAgent = process.env.HELLOTEST_INSPECTOR_TOKEN;
  const agentToken = "repository-test-paired-local-token";
  process.env.RECORDER_ALLOWED_PRIVATE_HOSTS = "127.0.0.1";
  if (mode === "local") process.env.HELLOTEST_INSPECTOR_TOKEN = agentToken;
  else delete process.env.HELLOTEST_INSPECTOR_TOKEN;
  t.after(() => {
    if (previous === undefined) delete process.env.RECORDER_ALLOWED_PRIVATE_HOSTS; else process.env.RECORDER_ALLOWED_PRIVATE_HOSTS = previous;
    if (previousAgent === undefined) delete process.env.HELLOTEST_INSPECTOR_TOKEN; else process.env.HELLOTEST_INSPECTOR_TOKEN = previousAgent;
  });
  const engine = Fastify();
  let ready;
  let replaced;
  let reportPosition;
  let popupReady;
  const fixtureReady = new Promise(resolve => { ready = resolve; });
  const topTargetReplaced = new Promise(resolve => { replaced = resolve; });
  const popupOpened = new Promise(resolve => { popupReady = resolve; });
  engine.get("/fixture", async (_req, reply) => reply.type("text/html").send(`<!doctype html>
    <button data-testid="approve">Approve</button>
    <button id="below" style="position:absolute;left:20px;top:1800px">Far below</button>
    <a href="/review?view=draft#receipt" target="_blank" rel="noopener" style="position:absolute;left:180px;top:1800px">Open review</a>
    <script>
    window.reportPosition = () => {
      const below = document.querySelector('#below').getBoundingClientRect();
      fetch('/position', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({top:scrollY,child:document.querySelector('iframe').contentWindow.scrollY,below:below.top+below.height/2})});
    };
    document.addEventListener('keydown', event => {
      if (event.key === 'F2') return reportPosition();
      if (event.key !== 'Escape') return;
      const target = document.querySelector('[data-testid=approve]');
      target.replaceWith(target.cloneNode(true));
      fetch('/replaced', {method:'POST'});
    });</script>
    <iframe id="workspace" src="/widget" style="position:absolute;left:80px;top:70px;width:250px;height:180px;border:0"></iframe>`));
  engine.get("/widget", async (_req, reply) => reply.type("text/html").send(`<!doctype html>
    <div id="target" role="button" style="position:absolute;left:0;top:0"></div>
    <button id="framed-below" style="position:absolute;top:560px">Below inside frame</button>
    <script>const shadow = document.querySelector('#target').attachShadow({mode:'open'});
    shadow.innerHTML='<button data-testid="approve">Approve</button>';
    document.addEventListener('keydown', event => { if (event.key === 'F2') window.top.reportPosition(); });
    fetch('/ready',{method:'POST'});</script>`));
  engine.post("/ready", async () => { ready(); return { ready: true }; });
  engine.post("/replaced", async () => { replaced(); return { ready: true }; });
  engine.post("/position", async request => { reportPosition(request.body); return { ready: true }; });
  engine.get("/review", async (_req, reply) => reply.type("text/html").send(`<!doctype html><title>Review popup</title>
    <button data-testid="approve-popup">Approve review</button><script>fetch('/popup-ready',{method:'POST'});</script>`));
  engine.post("/popup-ready", async () => { popupReady(); return { ready: true }; });
  await registerRecorderRoutes(engine);
  const origin = await engine.listen({ host: "127.0.0.1", port: 0 });
  const fixtureUrl = origin + "/fixture";
  t.after(() => engine.close());
  const created = await engine.inject({ method: "POST", url: "/api/v1/recorder/sessions", headers: mode === "local"
    ? { "x-hellotest-agent-token": agentToken } : { "x-hellotest-testengine-secret": resolveTestEngineSharedSecret().secret },
  payload: {
    start_url: fixtureUrl, purpose: "repository-inspect", recorder_mode: mode
  } });
  assert.equal(created.statusCode, 202, created.body);
  const session = created.json();
  const route = "/api/v1/recorder/sessions/" + session.id;
  const headers = { "x-hellotest-recorder-token": new URL(session.live_view_path, origin).searchParams.get("token") };
  const operation = (path, payload) => engine.inject({
    method: payload ? "POST" : "GET",
    url: route + path + (path === "/input" && payload?.page_id ? `?page_id=${encodeURIComponent(payload.page_id)}` : ""),
    headers,
    payload
  });
  await fixtureReady;
  const started = await operation("/inspect/start", {});
  assert.equal(started.statusCode, 200, started.body);
  const pageId = started.json().page.id;
  const position = async () => {
    const observed = new Promise(resolve => { reportPosition = resolve; });
    await operation("/input", { type: "press", key: "F2", page_id: pageId });
    return observed;
  };
  const clicked = await operation("/input", { type: "click", x: 100, y: 80, page_id: pageId });
  assert.equal(clicked.statusCode, 200, clicked.body);
  const inspected = await operation("/inspect/result?page_id=" + encodeURIComponent(pageId));
  assert.equal(inspected.statusCode, 200, inspected.body);
  const result = inspected.json();
  assert.equal(result.element.locator, 'frameLocator("#workspace").getByTestId("approve")');
  assert.equal(result.element.locator_kind, 'Playwright Codegen');
  assert.match(result.element_screenshot_url, /^data:image\/jpeg;base64,/);
  assert.ok(result.element.locator_candidates.every(candidate => candidate.locator.startsWith('frameLocator("#workspace").')));
  const framedBelow = 'frameLocator("#workspace").locator("#framed-below")';
  const validated = await operation("/inspect/validate", { page_id: pageId, expected_page_url: fixtureUrl,
    fields: [{ locator: result.element.locator }, { locator: "#below" }, { locator: framedBelow }] });
  assert.equal(validated.statusCode, 200, validated.body);
  assert.equal(validated.json().all_unique, true);
  assert.match(validated.json().fields[0].element_screenshot_url, /^data:image\/jpeg;base64,/);
  assert.ok(validated.json().fields.slice(1).every(field => field.element_screenshot_url === null));
  const afterValidation = await position();
  assert.equal(afterValidation.top, 0);
  assert.equal(afterValidation.child, 0);
  const highlighted = await operation("/highlight", { page_id: pageId, expected_page_url: fixtureUrl, locator: result.element.locator });
  assert.equal(highlighted.statusCode, 200, highlighted.body);
  assert.equal(highlighted.json().found, true);
  await operation("/highlight", { page_id: pageId, locator: "#below", retain_existing: true });
  await operation("/highlight", { page_id: pageId, locator: framedBelow, scroll_into_view: false });
  const afterPassiveHighlight = await position();
  assert.equal(afterPassiveHighlight.top, 0);
  assert.equal(afterPassiveHighlight.child, 0);
  const stale = await operation("/inspect/validate", { page_id: pageId, expected_page_url: fixtureUrl + "?old", fields: [{ locator: result.element.locator }] });
  assert.equal(stale.statusCode, 409);
  assert.match(stale.json().message, /has navigated/);
  const selectingTop = await operation("/input", { type: "click", x: 35, y: 18, page_id: pageId });
  assert.equal(selectingTop.statusCode, 200, selectingTop.body);
  const replacingTop = await operation("/input", { type: "press", key: "Escape", page_id: pageId });
  assert.equal(replacingTop.statusCode, 200, replacingTop.body);
  await topTargetReplaced;
  const disconnected = await operation("/inspect/result?page_id=" + encodeURIComponent(pageId));
  assert.equal(disconnected.statusCode, 409, disconnected.body);
  assert.match(disconnected.json().message, /captured field could not be verified/);
  const explicit = await operation("/highlight", { page_id: pageId, locator: "#below", retain_existing: true, scroll_into_view: true });
  assert.equal(explicit.statusCode, 200, explicit.body);
  const afterReveal = await position();
  assert.ok(afterReveal.top > 0, JSON.stringify(afterReveal));
  const scrolled = await operation("/input", { type: "click", x: 45, y: afterReveal.below, page_id: pageId });
  assert.equal(scrolled.statusCode, 200, scrolled.body);
  const scrolledCapture = await operation("/inspect/result?page_id=" + encodeURIComponent(pageId));
  assert.equal(scrolledCapture.statusCode, 200, scrolledCapture.body);
  assert.match(scrolledCapture.json().element_screenshot_url, /^data:image\/jpeg;base64,/);
  assert.equal((await position()).top, afterReveal.top);
  const leaveInspect = await operation("/inspect/stop", { page_id: pageId });
  assert.equal(leaveInspect.statusCode, 200, leaveInspect.body);
  const openReview = await operation("/input", { type: "click", x: 210, y: afterReveal.below, page_id: pageId });
  assert.equal(openReview.statusCode, 200, openReview.body);
  await popupOpened;
  const popupUrl = origin + "/review?view=draft#receipt";
  const tabs = await operation("/tabs");
  const popup = tabs.json().tabs.find(tab => tab.url === popupUrl);
  assert.ok(popup, tabs.body);
  const popupInspect = await operation("/inspect/start", { page_id: popup.id });
  assert.equal(popupInspect.statusCode, 200, popupInspect.body);
  const popupClick = await operation("/input", { type: "click", x: 45, y: 18, page_id: popup.id });
  assert.equal(popupClick.statusCode, 200, popupClick.body);
  const popupCapture = await operation("/inspect/result?page_id=" + encodeURIComponent(popup.id));
  assert.equal(popupCapture.statusCode, 200, popupCapture.body);
  const popupField = popupCapture.json();
  assert.equal(popupField.repository_page_scope, "popup");
  assert.equal(popupField.repository_page_url, origin + "/review");
  assert.equal(popupField.observed_route_sha256, createHash("sha256").update(popupUrl).digest("hex"));
  assert.equal(popupField.element.locator, 'getByTestId("approve-popup")');
  await operation("/stop", {});
});
